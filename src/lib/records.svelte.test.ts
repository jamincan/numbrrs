import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RECORDS_KEY, type Records } from './records.ts';

// RecordBook reads and writes storage only in a browser. These tests stand in
// for one: a storage shared by every "tab" (every RecordBook), and a window
// that delivers storage events the way a browser does, to the other tabs only.
vi.mock('$app/env', () => ({ browser: true, building: false, dev: false }));

const { RecordBook } = await import('./records.svelte.ts');

const TOR = 'nhl:TOR';
const BOS = 'nhl:BOS';
const perfectEasy = { level: 'easy', found: 25, total: 25 } as const;

let store: Map<string, string>;
let listeners: Set<(event: StorageEvent) => void>;

/** What another tab's write looks like to this one. */
function storageEvent(key: string | null): void {
	for (const listener of listeners) listener({ key } as StorageEvent);
}

beforeEach(() => {
	store = new Map();
	listeners = new Set();
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => void store.set(key, value),
		removeItem: (key: string) => void store.delete(key)
	});
	vi.stubGlobal('window', {
		addEventListener: (_: string, listener: (event: StorageEvent) => void) =>
			listeners.add(listener),
		removeEventListener: (_: string, listener: (event: StorageEvent) => void) =>
			listeners.delete(listener)
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('RecordBook across tabs', () => {
	it("does not write a tab's old copy over a medal won in another tab", async () => {
		const home = new RecordBook();
		const game = new RecordBook();
		home.load();
		game.load();

		game.runFinished(TOR, perfectEasy);
		// The home tab still holds what it read on opening. Before, its next write
		// replaced storage with that copy and the medal was gone.
		home.learned(BOS, 1, 91);

		const reread = new RecordBook();
		reread.load();
		expect(reread.medal(TOR)).toBe('bronze');
		expect(reread.newCount(BOS, '')).toBe(0);
		const saved = JSON.parse(store.get(RECORDS_KEY) ?? '{}') as Records;
		expect(saved.teams[BOS]?.known).toHaveLength(1);
	});

	it('shows what another tab wrote, once told it changed', () => {
		const home = new RecordBook();
		const game = new RecordBook();
		home.load();
		game.load();

		game.runFinished(TOR, perfectEasy);
		expect(home.medal(TOR)).toBeNull();

		storageEvent(RECORDS_KEY);
		expect(home.medal(TOR)).toBe('bronze');
	});

	it('follows storage being cleared as a whole', () => {
		const book = new RecordBook();
		book.load();
		book.runFinished(TOR, perfectEasy);

		store.clear();
		storageEvent(null);

		expect(book.medal(TOR)).toBeNull();
	});

	it('ignores changes to other keys', () => {
		const book = new RecordBook();
		book.load();
		book.runFinished(TOR, perfectEasy);
		store.delete(RECORDS_KEY);

		storageEvent('numbrrs_difficulty');

		expect(book.medal(TOR)).toBe('bronze');
	});

	it('stops following when the page that loaded it goes', () => {
		const book = new RecordBook();
		const stop = book.load();
		expect(listeners.size).toBe(1);

		stop();

		expect(listeners.size).toBe(0);
	});

	it('leaves records from a newer build alone, keeping changes in memory', () => {
		const newer = JSON.stringify({ v: 99, teams: { [TOR]: 'something new' } });
		store.set(RECORDS_KEY, newer);
		const book = new RecordBook();
		book.load();

		book.runFinished(BOS, perfectEasy);

		expect(store.get(RECORDS_KEY)).toBe(newer);
		expect(book.medal(BOS)).toBe('bronze');
	});

	it('becomes read-only if a newer build writes while it is open', () => {
		const book = new RecordBook();
		book.load();
		const newer = JSON.stringify({ v: 99, teams: {} });
		store.set(RECORDS_KEY, newer);

		book.runFinished(TOR, perfectEasy);

		expect(store.get(RECORDS_KEY)).toBe(newer);
	});
});
