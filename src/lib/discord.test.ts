import { describe, expect, it, vi } from 'vitest';
import { BACKTICK_LOOKALIKE, discordBody, neutralizeBackticks, postToDiscord } from './discord.ts';

const WEBHOOK = 'https://discord.com/api/webhooks/1/secret-token';

describe('discordBody', () => {
	it('never lets a message ping anyone', () => {
		expect(JSON.parse(discordBody('@everyone look'))).toEqual({
			content: '@everyone look',
			allowed_mentions: { parse: [] }
		});
	});
});

describe('neutralizeBackticks', () => {
	it('leaves nothing that could close a code span', () => {
		expect(neutralizeBackticks('a ```b``` `c`')).toBe(
			`a ${BACKTICK_LOOKALIKE.repeat(3)}b${BACKTICK_LOOKALIKE.repeat(3)} ${BACKTICK_LOOKALIKE}c${BACKTICK_LOOKALIKE}`
		);
	});
});

describe('postToDiscord', () => {
	it('posts the safe body and says what Discord answered', async () => {
		const fetcher = vi.fn(async () => new Response(null, { status: 204 }));

		expect(await postToDiscord(fetcher, WEBHOOK, 'hello', 5000)).toEqual({
			ok: true,
			detail: 'HTTP 204'
		});
		const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(WEBHOOK);
		expect(init.body).toBe(discordBody('hello'));
	});

	it('reports a refusal as not ok', async () => {
		const fetcher = async () => new Response('bad', { status: 401 });

		expect(await postToDiscord(fetcher, WEBHOOK, 'hello', 5000)).toEqual({
			ok: false,
			detail: 'HTTP 401'
		});
	});

	it('never throws, and never lets the webhook into the detail', async () => {
		const fetcher = async () => {
			throw new TypeError(`fetch failed for ${WEBHOOK}`, {
				cause: Object.assign(new Error(''), { code: 'ECONNREFUSED' })
			});
		};

		const result = await postToDiscord(fetcher, WEBHOOK, 'hello', 5000);

		expect(result.ok).toBe(false);
		expect(result.detail).toBe('fetch failed for <webhook> — caused by: ECONNREFUSED');
		expect(result.detail).not.toContain('secret-token');
	});
});
