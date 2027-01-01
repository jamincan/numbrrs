import { describe, expect, it } from 'vitest';
import { isBot } from './bots.ts';

describe('isBot', () => {
	it('lets real browsers through', () => {
		const chrome =
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';
		const iphone =
			'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
		expect(isBot(chrome)).toBe(false);
		expect(isBot(iphone)).toBe(false);
	});

	it('catches crawlers, previewers and scripts', () => {
		for (const ua of [
			'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
			'Mozilla/5.0 (compatible; bingbot/2.0)',
			'facebookexternalhit/1.1',
			'curl/8.4.0',
			'python-requests/2.31.0',
			'Mozilla/5.0 (compatible; AhrefsBot/7.0)'
		]) {
			expect(isBot(ua), ua).toBe(true);
		}
	});

	it('treats a missing user agent as a bot', () => {
		expect(isBot('')).toBe(true);
		expect(isBot('   ')).toBe(true);
	});
});
