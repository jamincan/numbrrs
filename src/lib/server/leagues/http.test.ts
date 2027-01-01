import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	checkStatus,
	FeedHttpError,
	fetchWithTimeout,
	MAX_FEED_BYTES,
	readJson,
	retryAfterMs,
	USER_AGENT
} from './http.ts';

/** A body sent in pieces, counting how many were asked for. */
function streamed(pieces: number, pieceBytes: number) {
	let pulled = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (pulled >= pieces) return controller.close();
			pulled += 1;
			controller.enqueue(new Uint8Array(pieceBytes).fill(0x20));
		}
	});
	return { response: new Response(body), pulled: () => pulled };
}

describe('readJson', () => {
	it('parses an ordinary response', async () => {
		expect(await readJson(new Response(JSON.stringify({ roster: [1, 2] })))).toEqual({
			roster: [1, 2]
		});
	});

	it('decodes text split across pieces, however the bytes fall', async () => {
		const bytes = new TextEncoder().encode(JSON.stringify({ name: 'Slafkovský' }));
		const split = bytes.indexOf(0xc3) + 1; // inside the two bytes of "ý"
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes.slice(0, split));
				controller.enqueue(bytes.slice(split));
				controller.close();
			}
		});

		expect(await readJson(new Response(body))).toEqual({ name: 'Slafkovský' });
	});

	it('stops reading once a body passes the limit', async () => {
		const piece = 64 * 1024;
		const { response, pulled } = streamed(1000, piece);

		await expect(readJson(response)).rejects.toThrow(/limit/);
		// Only as far as the limit, not the 64 MB on offer.
		expect(pulled()).toBeLessThanOrEqual(MAX_FEED_BYTES / piece + 2);
	});

	it('refuses a declared length over the limit without reading', async () => {
		const { response, pulled } = streamed(10, 1024);
		const declaring = new Response(response.body, {
			headers: { 'content-length': String(MAX_FEED_BYTES + 1) }
		});

		await expect(readJson(declaring)).rejects.toThrow(/declares/);
		expect(pulled()).toBeLessThanOrEqual(1);
	});

	it('throws on a body that is not JSON', async () => {
		await expect(readJson(new Response('<html>down</html>'))).rejects.toThrow();
	});
});

describe('fetchWithTimeout', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('names the site to the league, with a way back to it', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('{}'));
		vi.stubGlobal('fetch', fetch);

		await fetchWithTimeout('https://example.com/feed');

		expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({ 'user-agent': USER_AGENT });
		expect(USER_AGENT).toContain('https://numbrrs.app');
	});
});

describe('retryAfterMs', () => {
	const NOW = Date.UTC(2026, 10, 21, 12, 0, 0);

	it('reads a number of seconds', () => {
		expect(retryAfterMs('120', NOW)).toBe(120_000);
		expect(retryAfterMs(' 0 ', NOW)).toBe(0);
	});

	it('reads an HTTP date as the time left until it', () => {
		expect(retryAfterMs('Sat, 21 Nov 2026 12:00:30 GMT', NOW)).toBe(30_000);
		// Already past: retry now, not a negative wait.
		expect(retryAfterMs('Sat, 21 Nov 2026 11:59:00 GMT', NOW)).toBe(0);
	});

	it('falls back to a minute for a missing or unreadable value', () => {
		expect(retryAfterMs(null, NOW)).toBe(60_000);
		expect(retryAfterMs('', NOW)).toBe(60_000);
		expect(retryAfterMs('soon', NOW)).toBe(60_000);
		expect(retryAfterMs('-5', NOW)).toBe(60_000);
	});
});

describe('checkStatus', () => {
	it('lets a success through', () => {
		expect(() => checkStatus(new Response('{}'), 'feed')).not.toThrow();
	});

	it('throws the status, named, for anything else', () => {
		const err = (() => {
			try {
				checkStatus(new Response('', { status: 503 }), 'NHL standings');
			} catch (caught) {
				return caught;
			}
		})();
		expect(err).toBeInstanceOf(FeedHttpError);
		expect(err).toMatchObject({ status: 503, retryAfter: undefined });
		expect((err as Error).message).toBe('NHL standings returned 503');
	});

	it('carries how long a 429 asked to be left alone', () => {
		expect(() =>
			checkStatus(new Response('', { status: 429, headers: { 'retry-after': '7' } }), 'feed')
		).toThrow(expect.objectContaining({ status: 429, retryAfter: 7000 }) as Error);
	});
});
