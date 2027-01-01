import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ErrorReport } from './alerts.ts';

/**
 * The purge module keeps its queue in module scope, so each test imports it
 * afresh, with a database of its own, and drives its timer with fake time.
 */
const env = vi.hoisted(() => ({
	dev: false,
	version: 'build-2',
	token: 'purge-token' as string | undefined,
	zone: 'zone-1' as string | undefined,
	app: 'numbrrs' as string | undefined
}));

vi.mock('$app/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('$app/env')>()),
	get dev() {
		return env.dev;
	},
	get version() {
		return env.version;
	}
}));
vi.mock('$app/env/private', async () => ({
	...(await import('#lib/server/test-env.ts')).UNSET_ENV,
	get CLOUDFLARE_PURGE_TOKEN() {
		return env.token;
	},
	get CLOUDFLARE_ZONE_ID() {
		return env.zone;
	},
	get FLY_APP_NAME() {
		return env.app;
	}
}));

const reportError = vi.hoisted(() => vi.fn<(report: ErrorReport) => string>());
vi.mock('#lib/server/alerts.ts', () => ({ reportError }));

type Purge = typeof import('./edge-purge.ts');
type Db = typeof import('#lib/server/db/index.ts');

let purge: Purge;
let db: Db;
let fetchMock: Mock<(url: string, init: RequestInit) => Promise<Response>>;

/** Cloudflare's answer to a purge. */
function answer(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

const ACCEPTED = () =>
	answer(200, { success: true, errors: [], messages: [], result: { id: 'x' } });

/** The tags each request sent, in order. */
function sentTags(): string[][] {
	return fetchMock.mock.calls.map(
		([, init]) => (JSON.parse(String(init.body)) as { tags: string[] }).tags
	);
}

/** A fresh process: the module's queue and timer start empty, the database stays. */
async function restart(): Promise<void> {
	const client = db.getDb().$client;
	vi.resetModules();
	db = await import('#lib/server/db/index.ts');
	db.initDb(client);
	purge = await import('./edge-purge.ts');
}

function purgedBuilds(): string[] {
	return db
		.getDb()
		.$client.prepare("select key from sync_state where key like 'edge:purged:%'")
		.all()
		.map((row) => (row as { key: string }).key);
}

beforeEach(async () => {
	vi.useFakeTimers();
	Object.assign(env, {
		dev: false,
		version: 'build-2',
		token: 'purge-token',
		zone: 'zone-1',
		app: 'numbrrs'
	});
	reportError.mockClear();
	fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => ACCEPTED());
	vi.stubGlobal('fetch', fetchMock);

	vi.resetModules();
	db = await import('#lib/server/db/index.ts');
	db.initDb(new Database(':memory:'));
	purge = await import('./edge-purge.ts');
});

afterEach(() => {
	vi.useRealTimers();
});

describe('queuePurge', () => {
	it('waits, then sends everything gathered in one request', async () => {
		purge.queuePurge(['home', 'team-nhl-tor']);
		purge.queuePurge(['home', 'team-nhl-mtl']);

		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS - 1);
		expect(fetchMock).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] ?? [];
		expect(url).toBe('https://api.cloudflare.com/client/v4/zones/zone-1/purge_cache');
		expect(init?.method).toBe('POST');
		expect((init?.headers as Record<string, string>).authorization).toBe('Bearer purge-token');
		expect(sentTags()).toEqual([['home', 'team-nhl-tor', 'team-nhl-mtl']]);
	});

	it('does not restart the wait for tags that arrive during it', async () => {
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS - 1000);
		purge.queuePurge(['team-nhl-tor']);
		await vi.advanceTimersByTimeAsync(1000);

		expect(sentTags()).toEqual([['home', 'team-nhl-tor']]);
	});

	it('sends only the page tag when it is asked for, since it covers every other', async () => {
		purge.queuePurge(['home', 'team-nhl-tor']);
		purge.queuePurge(['page']);
		await purge.flushPurges();

		expect(sentTags()).toEqual([['page']]);
	});

	it('splits more than a hundred tags across requests', async () => {
		purge.queuePurge(Array.from({ length: 150 }, (_, i) => `team-nhl-t${i}`));
		await purge.flushPurges();

		expect(sentTags().map((tags) => tags.length)).toEqual([100, 50]);
	});

	it.each([
		['token', { token: undefined }],
		['zone', { zone: undefined }],
		['token, blank,', { token: '' }]
	])('sends nothing without a %s', async (_, missing) => {
		Object.assign(env, missing);
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(purge.purgeConfigured()).toBe(false);
	});

	it.each([
		['a local build', undefined],
		['another Fly app', 'numbrrs-staging']
	])('sends nothing from %s, even holding both secrets', async (_, app) => {
		env.app = app;
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(purge.purgeConfigured()).toBe(false);
	});

	it('names the production app that fly.toml deploys', () => {
		const flyToml = readFileSync(
			fileURLToPath(new URL('../../../fly.toml', import.meta.url)),
			'utf8'
		);
		expect(flyToml).toMatch(new RegExp(`^app = '${purge.PRODUCTION_FLY_APP}'$`, 'm'));
	});

	it('sends nothing from a dev server, whose syncs are not the real site’s', async () => {
		env.dev = true;
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('a purge that fails', () => {
	it('is reported and not retried when Cloudflare refuses it', async () => {
		fetchMock.mockResolvedValue(
			answer(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] })
		);
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);

		expect(reportError).toHaveBeenCalledTimes(1);
		// One call, checked above.
		const report = reportError.mock.calls[0]![0];
		expect(report).toMatchObject({ source: 'server', route: 'edge:purge' });
		expect(report.message).toContain('refused');
		expect(report.stack).toContain('status: 403');
		expect(report.stack).toContain('10000: Authentication error');
		// The token is a secret and has no business in an alert.
		expect(JSON.stringify(report)).not.toContain('purge-token');

		await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('counts as refused when Cloudflare answers 200 without success', async () => {
		fetchMock.mockResolvedValue(answer(200, { success: false, errors: [] }));
		purge.queuePurge(['home']);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);
		await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(reportError).toHaveBeenCalledTimes(1);
	});

	it.each([
		['rate-limited', () => answer(429, { success: false, errors: [] })],
		['failing on Cloudflare’s side', () => answer(502, 'bad gateway')]
	])('keeps its tags and retries, waiting longer each time, when %s', async (_, failure) => {
		fetchMock
			.mockImplementationOnce(async () => failure())
			.mockImplementationOnce(async () => failure())
			.mockImplementation(async () => ACCEPTED());
		purge.queuePurge(['home', 'team-nhl-tor']);

		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// Twice the wait after one failure, four times after two.
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 2);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 4 - 1);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetchMock).toHaveBeenCalledTimes(3);

		expect(sentTags()[2]).toEqual(['home', 'team-nhl-tor']);
		expect(reportError).toHaveBeenCalledTimes(2);
		expect(reportError.mock.calls[0]?.[0].message).toContain('will retry');
	});

	it('retries when Cloudflare cannot be reached', async () => {
		fetchMock
			.mockRejectedValueOnce(new TypeError('fetch failed'))
			.mockImplementation(async () => ACCEPTED());
		purge.queuePurge(['home']);

		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 2);

		expect(sentTags()).toEqual([['home'], ['home']]);
		expect(reportError.mock.calls[0]?.[0].message).toContain('could not reach Cloudflare');
	});

	it('retries the batches that had not gone yet, and not the ones that had', async () => {
		fetchMock
			.mockImplementationOnce(async () => ACCEPTED())
			.mockImplementationOnce(async () => answer(503, {}))
			.mockImplementation(async () => ACCEPTED());
		purge.queuePurge(Array.from({ length: 150 }, (_, i) => `team-nhl-t${i}`));

		await purge.flushPurges();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 2);

		expect(sentTags().map((tags) => tags.length)).toEqual([100, 50, 50]);
	});
});

describe('purgeAfterDeploy', () => {
	it('purges every page as a new build boots, records it, and purges once more later', async () => {
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(0);

		expect(sentTags()).toEqual([['page']]);
		expect(purgedBuilds()).toEqual(['edge:purged:build-2']);

		// The second is for a machine still on the old build putting a page back.
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);
		expect(sentTags()).toEqual([['page'], ['page']]);
	});

	it('does not purge again when the same build restarts', async () => {
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);

		await restart();
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		// Both of the first boot's purges, and none from the restart.
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('purges for the next build, and keeps only its record', async () => {
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);

		env.version = 'build-3';
		await restart();
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);

		expect(fetchMock).toHaveBeenCalledTimes(4);
		expect(purgedBuilds()).toEqual(['edge:purged:build-3']);
	});

	it('records nothing when the purge is refused, so the next boot tries again', async () => {
		fetchMock.mockResolvedValue(answer(403, { success: false, errors: [] }));
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);

		expect(purgedBuilds()).toEqual([]);
	});

	it('records the build once a later purge goes through, when the first is turned away', async () => {
		fetchMock
			.mockImplementationOnce(async () => answer(429, {}))
			.mockImplementation(async () => ACCEPTED());
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(0);
		expect(purgedBuilds()).toEqual([]);

		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS);
		expect(purgedBuilds()).toEqual(['edge:purged:build-2']);
	});

	it('says in the boot output that purging is off, and sends nothing', async () => {
		env.token = undefined;
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledWith(expect.stringContaining('CLOUDFLARE_PURGE_TOKEN'));
		log.mockRestore();
	});

	it('says in the boot output that a server off production purges nothing', async () => {
		env.app = undefined;
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(purgedBuilds()).toEqual([]);
		expect(log).toHaveBeenCalledWith(expect.stringContaining('not running as the Fly app numbrrs'));
		log.mockRestore();
	});

	it('does nothing on a dev server', async () => {
		env.dev = true;
		purge.purgeAfterDeploy();
		await vi.advanceTimersByTimeAsync(purge.PURGE_DELAY_MS * 10);

		expect(fetchMock).not.toHaveBeenCalled();
		expect(purgedBuilds()).toEqual([]);
	});
});
