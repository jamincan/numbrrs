import { beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { MAX_EDGE_ERROR_BODY } from '#lib/edge-errors.ts';
import { getDb, initDb } from '#lib/server/db/index.ts';
import { errors } from '#lib/server/db/schema.ts';

const TOKEN = 'unit-test-edge-token-0123456789abcdef-not-a-real-secret';

const env = vi.hoisted(() => ({ edgeToken: undefined as string | undefined }));

// A blank webhook, set here rather than trusted from the environment: the real
// reportError runs below, and with a URL it would post.
vi.mock('$app/env/private', async () => ({
	...(await import('#lib/server/test-env.ts')).UNSET_ENV,
	get EDGE_TOKEN() {
		return env.edgeToken;
	}
}));

const { POST } = await import('./+server.ts');

async function send(
	body: unknown,
	authorization: string | null = `Bearer ${TOKEN}`
): Promise<Response> {
	const request = new Request('https://numbrrs.app/api/edge-error', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			...(authorization === null ? {} : { authorization })
		},
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});
	return POST({ request } as unknown as Parameters<typeof POST>[0]);
}

const recorded = () => getDb().select().from(errors).all();

beforeEach(() => {
	env.edgeToken = TOKEN;
	initDb(new Database(':memory:'));
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/edge-error', () => {
	it('records a report as an edge error and answers 204', async () => {
		const response = await send({
			message: 'TypeError: x is undefined',
			stack: 'TypeError: x is undefined\n    at handle (worker.js:1:1)',
			path: '/game/nhl/TOR'
		});

		expect(response.status).toBe(204);
		expect(recorded()).toEqual([
			expect.objectContaining({
				source: 'edge',
				message: 'TypeError: x is undefined',
				route: 'edge:/game/nhl/TOR'
			})
		]);
	});

	it('keeps a report whose stack or path is missing or the wrong type', async () => {
		const response = await send({ message: 'Error: boom', stack: 42, path: null });

		expect(response.status).toBe(204);
		expect(recorded()).toEqual([
			expect.objectContaining({ source: 'edge', stack: null, route: 'edge' })
		]);
	});

	it.each([
		['no token', null],
		['a wrong token', 'Bearer not-the-token'],
		['another scheme', `Basic ${TOKEN}`]
	])('refuses a report with %s, and records nothing', async (_label, authorization) => {
		const response = await send({ message: 'Error: boom' }, authorization);

		expect(response.status).toBe(401);
		expect(recorded()).toEqual([]);
	});

	it('refuses every report when no token is configured here', async () => {
		env.edgeToken = undefined;
		const response = await send({ message: 'Error: boom' });

		expect(response.status).toBe(401);
		expect(recorded()).toEqual([]);
	});

	it.each([
		['not JSON', '{'],
		['null', 'null'],
		['no message', { stack: 'at x' }],
		['a blank message', { message: '   ' }]
	])('refuses a report that is %s', async (_label, body) => {
		const response = await send(body);

		expect(response.status).toBe(400);
		expect(recorded()).toEqual([]);
	});

	it('refuses a body past the cap', async () => {
		const response = await send({ message: 'x'.repeat(MAX_EDGE_ERROR_BODY) });

		expect(response.status).toBe(413);
		expect(recorded()).toEqual([]);
	});
});
