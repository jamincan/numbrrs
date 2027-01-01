import { describe, expect, it } from 'vitest';
import { MIN_TOKEN_LENGTH, tokenMatches, weakTokenWarning } from './tokens.ts';

const SECRET = 'a-long-random-admin-token';

describe('tokenMatches', () => {
	it('accepts an exact match', () => {
		expect(tokenMatches(SECRET, SECRET)).toBe(true);
	});

	it('rejects a wrong token', () => {
		expect(tokenMatches('nope', SECRET)).toBe(false);
	});

	it('rejects a correct prefix of the right length-mismatch', () => {
		expect(tokenMatches(SECRET.slice(0, 10), SECRET)).toBe(false);
		expect(tokenMatches(`${SECRET}extra`, SECRET)).toBe(false);
	});
});

describe('weakTokenWarning', () => {
	it('says nothing about a token of the documented length, or a missing one', () => {
		expect(weakTokenWarning('a'.repeat(64))).toBeNull();
		expect(weakTokenWarning('a'.repeat(MIN_TOKEN_LENGTH))).toBeNull();
		// Unset is its own supported state: /admin reports itself unconfigured.
		expect(weakTokenWarning(undefined)).toBeNull();
		expect(weakTokenWarning('')).toBeNull();
	});

	it('warns about a short token without repeating it', () => {
		const warning = weakTokenWarning('hunter2');
		expect(warning).toContain('7 characters');
		expect(warning).not.toContain('hunter2');
	});
});
