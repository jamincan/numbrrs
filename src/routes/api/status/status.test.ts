import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, initDb } from '#lib/server/db/index.ts';
import { GET } from './+server.ts';

// What goes into the report is tested beside it, in #lib/server/status.test.ts.
// This is the endpoint: the status code, the headers, and that it always answers.

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
	initDb(new Database(':memory:'));
	// The failing report logs why.
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('GET /api/status', () => {
	it('answers 200 with the report and forbids storing it', async () => {
		const response = GET({} as Parameters<typeof GET>[0]) as Response;

		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toContain('no-store');
		expect(response.headers.get('content-type')).toContain('application/json');
		const body = (await response.json()) as { ok: boolean; checks: Record<string, unknown> };
		expect(Object.keys(body.checks)).toEqual(['database', 'write', 'disk', 'rosters', 'alerts']);
	});

	it('answers 200 with a failing report when the database is gone', async () => {
		// Far enough on that the report the test above left behind has expired.
		vi.spyOn(Date, 'now').mockReturnValue(Date.now() + HOUR);
		closeDb();

		const response = GET({} as Parameters<typeof GET>[0]) as Response;

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: false,
			checks: { database: { ok: false }, write: { ok: false } }
		});
	});
});
