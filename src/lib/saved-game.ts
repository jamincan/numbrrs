/**
 * A game in progress, as it is kept in the tab's session storage so a reload
 * picks it back up: the stored format, and the checks that decide whether what
 * was read back is a game this roster could really have reached.
 * `GameState.save` and `GameState.restore` write and read it.
 */

import { browser } from '$app/env';
import {
	isLevelKey,
	levelFor,
	lowerLevel,
	MAX_CONFUSIONS,
	preIdentifiedIds,
	type LevelKey,
	type Phase
} from '#lib/game.ts';
import type { Player } from '#lib/types.ts';

/** The part of the Web Storage API a saved game needs. `sessionStorage` in the
 *  browser; anything with these three methods in a test. */
export type GameStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Where a game in progress is kept: the tab's session storage, so a refresh,
 * back/forward or the language toggle (a full page load) picks the game back
 * up, and closing the tab forgets it. Null on the server and wherever storage
 * is blocked — even reading the `sessionStorage` property throws there — and
 * the game then simply isn't kept.
 */
export function sessionGameStorage(): GameStorage | null {
	if (!browser) return null;
	try {
		return sessionStorage;
	} catch {
		return null;
	}
}

const SAVE_KEY_PREFIX = 'numbrrs_game:';
// Bumped whenever the saved shape changes: a game written by an older build is
// dropped rather than read as something it isn't.
export const SAVE_VERSION = 3;

/**
 * One entry per team. The id carries no locale, so /game/… and /fr/game/… share
 * a saved game — switching language keeps it.
 */
export function saveKey(teamId: string): string {
	return SAVE_KEY_PREFIX + teamId;
}

/** A card in the pile as it is stored: `i`ntroduction or `q`uestion, whose,
 *  and whether it is the question that follows a miss in the final lap. */
export type SavedStep = { k: 'i' | 'q'; id: number; a?: true };

/** A game as it is written to storage: player ids only, in pile order. The
 *  guessed pile is left out on purpose — see `GameState.restore`. */
export type SavedGame = {
	v: typeof SAVE_VERSION;
	roster: string;
	/** The level the card that's up was dealt at. */
	level: LevelKey;
	/** The level the run counts as: the easiest one used during it. */
	countsAs: LevelKey;
	phase: Phase;
	/** Learn about part of the roster: the players it is for. See `GameState.focus`. */
	focus: number[] | null;
	identified: number[];
	/** Players whose card has been answered wrongly at least once. */
	missed: number[];
	guesses: number;
	deck: SavedStep[];
	/** Learn: players not yet dealt into a batch. */
	waiting: number[];
	/** Learn: players whose introduction has been looked at. */
	introduced: number[];
	/** Pairs of players one of whom was picked for the other's card. */
	confusions: [number, number][];
	current: (SavedStep & { options: number[] }) | null;
};

/**
 * Who is on the roster and what they wear, as one comparable string. A saved
 * game only makes sense against the roster it was dealt from: after a trade or
 * a number change its piles would hold a player who has left, or miss one who
 * has arrived.
 */
export function rosterSignature(roster: readonly Player[]): string {
	return roster
		.map((p) => `${p.id}:${p.sweaterNumber ?? ''}`)
		.sort()
		.join(',');
}

function isId(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value);
}

function isIdList(value: unknown): value is number[] {
	return Array.isArray(value) && value.every(isId);
}

const unique = (ids: readonly number[]) => new Set(ids).size === ids.length;

function parseStep(value: unknown): SavedStep | null {
	if (typeof value !== 'object' || value === null) return null;
	const { k, id, a } = value as Record<string, unknown>;
	if ((k !== 'i' && k !== 'q') || !isId(id)) return null;
	if (a !== undefined && a !== true) return null;
	return a ? { k, id, a } : { k, id };
}

/**
 * Storage is outside the app's control — an older build, another tab, a
 * hand-edited value, a roster that has since changed — so nothing read from it
 * is trusted. Returns the saved game only if it is one this roster could
 * actually have reached; a game restored from anything less could deal a card
 * for a player who isn't there, or never end.
 */
export function parseSavedGame(raw: string, roster: readonly Player[]): SavedGame | null {
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof data !== 'object' || data === null) return null;
	const stored = data as Record<string, unknown>;
	const { level, countsAs, phase, identified, missed, guesses, waiting, introduced } = stored;

	const signature = rosterSignature(roster);
	if (stored.v !== SAVE_VERSION || stored.roster !== signature) return null;
	if (!isIdList(identified) || !isIdList(missed)) return null;
	if (!isIdList(waiting) || !isIdList(introduced)) return null;
	if (typeof guesses !== 'number' || !Number.isSafeInteger(guesses) || guesses < 0) return null;

	// A run counts as the easiest level it used, so never as a harder one than
	// the one in play — and Learn and the quiz levels are never mixed in a run.
	if (!isLevelKey(level) || !isLevelKey(countsAs)) return null;
	if (lowerLevel(countsAs, level) !== countsAs) return null;
	const learning = !levelFor(level).closedBook;
	if (levelFor(countsAs).closedBook === learning) return null;
	// Learn is always in one of its two phases; a quiz level has none.
	const lap = phase === 'lap';
	if (learning ? phase !== 'learn' && !lap : phase !== null) return null;
	const savedPhase: Phase = learning ? (lap ? 'lap' : 'learn') : null;

	if (!Array.isArray(stored.deck)) return null;
	const deck: SavedStep[] = [];
	for (const item of stored.deck) {
		const step = parseStep(item);
		if (!step) return null;
		deck.push(step);
	}
	// Far more cards than any game holds: a pile this long is not one the game
	// built, and is not worth dealing.
	if (deck.length > roster.length * 4 + 8) return null;

	let current: SavedGame['current'] = null;
	if (stored.current !== null) {
		const step = parseStep(stored.current);
		const options = (stored.current as Record<string, unknown> | undefined)?.options;
		if (!step || !isIdList(options)) return null;
		current = { ...step, options };
	}

	const preIdentified = preIdentifiedIds(roster);
	const numbered = new Set(roster.filter((p) => p.sweaterNumber != null).map((p) => p.id));
	const onRoster = new Set(roster.map((p) => p.id));
	const cards = current ? [current, ...deck] : deck;

	// A game about part of the roster is a round of Learn. Everyone it is not
	// about counts as found, and as introduced, from its first card.
	let focus: number[] | null = null;
	if (stored.focus !== null) {
		if (!learning || !isIdList(stored.focus) || stored.focus.length === 0) return null;
		if (!unique(stored.focus) || !stored.focus.every((id) => numbered.has(id))) return null;
		focus = stored.focus;
	}
	const outside = focus ? [...numbered].filter((id) => !focus.includes(id)) : [];
	if (!outside.every((id) => identified.includes(id))) return null;
	if (missed.some((id) => outside.includes(id))) return null;

	// Players with no number are found from the start and never dealt; nobody
	// is found twice; only a player with a number has a card, or can be missed.
	if (!unique(identified) || !identified.every((id) => onRoster.has(id))) return null;
	if (!preIdentified.every((id) => identified.includes(id))) return null;
	if (!unique(missed) || !missed.every((id) => numbered.has(id))) return null;
	if (!cards.every((card) => numbered.has(card.id))) return null;
	if (!unique(waiting) || !unique(introduced)) return null;
	const found = identified.length - preIdentified.length - outside.length;

	if (current) {
		const { options } = current;
		if (!unique(options) || !options.every((id) => numbered.has(id))) return null;
		// A question's own player is among its answers; an introduction has none.
		if (current.k === 'q' ? !options.includes(current.id) : options.length > 0) return null;
	} else if (deck.length > 0 || waiting.length > 0 || phase === 'learn') {
		// No card up with cards still to come is not a state the game passes through.
		return null;
	}

	const questions = cards.filter((card) => card.k === 'q').map((card) => card.id);
	const unfound = [...numbered].filter((id) => !identified.includes(id));

	if (phase === 'learn') {
		// Every player with a number is in exactly one place: waiting for a batch,
		// dealt but not yet looked at, or introduced.
		const pending = cards.filter((card) => card.k === 'i').map((card) => card.id);
		const placed = [...waiting, ...pending, ...introduced];
		if (placed.length !== numbered.size || !unique(placed)) return null;
		if (!placed.every((id) => numbered.has(id))) return null;
		// Only someone introduced is asked about, offered as an answer, or
		// learned; and everyone introduced but not yet learned has a question
		// coming, or they never would be.
		if (!questions.every((id) => introduced.includes(id))) return null;
		if (!identified.every((id) => preIdentified.includes(id) || introduced.includes(id))) {
			return null;
		}
		if (current && !current.options.every((id) => introduced.includes(id))) return null;
		if (!introduced.every((id) => identified.includes(id) || questions.includes(id))) return null;
		if (!outside.every((id) => introduced.includes(id))) return null;
		// Misses are only scored in the final lap.
		if (missed.length > 0 || cards.some((card) => card.a)) return null;
	} else {
		// One closed-book run, at a quiz level or as Learn's final lap: nothing
		// but questions, one for each player still to be found and none for
		// anyone who has been.
		if (waiting.length > 0 || cards.some((card) => card.k === 'i')) return null;
		if (!unique(questions)) return null;
		if (questions.length !== unfound.length) return null;
		if (!questions.every((id) => unfound.includes(id))) return null;
		if (phase === null && cards.some((card) => card.a)) return null;
		// Each right guess finds exactly one player and each player missed took
		// at least one wrong one — so there can't be more of either than there
		// were guesses to produce them.
		if (guesses < found + missed.length) return null;
	}

	// Mix-ups only steer which wrong answers are offered, so one that makes no
	// sense is left out rather than costing the game.
	const confusions: [number, number][] = [];
	if (Array.isArray(stored.confusions)) {
		for (const pair of stored.confusions.slice(-MAX_CONFUSIONS)) {
			if (isIdList(pair) && pair.length === 2 && pair.every((id) => numbered.has(id))) {
				confusions.push([pair[0]!, pair[1]!]);
			}
		}
	}

	return {
		v: SAVE_VERSION,
		roster: signature,
		level,
		countsAs,
		phase: savedPhase,
		focus,
		identified,
		missed,
		guesses,
		deck,
		waiting,
		introduced,
		confusions,
		current
	};
}
