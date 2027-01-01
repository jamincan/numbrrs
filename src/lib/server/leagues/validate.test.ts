import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { FeedHttpError } from './http.ts';
import { FeedSchemaError, parseFeed, rosterFailure } from './validate.ts';
import { parseRosterEntries, rosterSchema } from './hockeytech.ts';

describe('parseFeed', () => {
	const schema = z.object({
		forwards: z.array(z.object({ firstName: z.object({ default: z.string() }) }))
	});

	it('returns the parsed value when the shape matches', () => {
		const value = { forwards: [{ firstName: { default: 'Auston' } }] };
		expect(parseFeed(schema, value, 'NHL roster')).toEqual(value);
	});

	it('throws a FeedSchemaError, not a plain Error', () => {
		// The distinction is load-bearing: callers retry a network failure and
		// must never retry a schema change.
		expect(() => parseFeed(schema, {}, 'NHL roster')).toThrow(FeedSchemaError);
	});

	it('names the field that moved', () => {
		// The realistic break: a per-language object flattened to a bare string.
		const value = { forwards: [{ firstName: 'Auston' }] };
		expect(() => parseFeed(schema, value, 'NHL roster')).toThrow(
			/NHL roster schema mismatch.*forwards\.0\.firstName/
		);
	});

	it('reports the root when the whole payload is wrong', () => {
		expect(() => parseFeed(schema, 'not json', 'NHL roster')).toThrow(/\(root\)/);
	});

	it('caps the issue list rather than printing every field', () => {
		const wide = z.object({ a: z.string(), b: z.string(), c: z.string(), d: z.string() });
		try {
			parseFeed(wide, {}, 'wide feed');
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(FeedSchemaError);
			expect((err as Error).message).toMatch(/\(\+1 more\)/);
		}
	});
});

describe('the HockeyTech roster schema is lenient by design', () => {
	// A schema too strict here would empty a team instead of failing loudly,
	// which is the worst of both outcomes — hence pinning the leniency down.

	it('keeps a well-formed roster intact', () => {
		const feed = [
			{ player_id: '1', first_name: 'Sarah', last_name: 'Nurse', active: '1', position: 'LW' }
		];
		const parsed = rosterSchema.parse(feed);
		expect(parseRosterEntries(parsed)).toHaveLength(1);
	});

	it('survives the junk entries and nested coaching arrays the feed appends', () => {
		const feed = [
			{ player_id: '1', last_name: 'Nurse', active: '1' },
			{},
			[{ coach: 'yes' }],
			'unexpected string',
			null,
			42
		];

		const parsed = rosterSchema.parse(feed);
		expect(parsed).toHaveLength(6);

		// Everything unusable collapses to {} and is then filtered by the same
		// logic that already handled it before validation existed.
		const players = parseRosterEntries(parsed);
		expect(players).toHaveLength(1);
		expect(players[0]!.lastName).toBe('Nurse');
	});

	it('keeps unknown fields rather than stripping them', () => {
		const parsed = rosterSchema.parse([{ player_id: '1', last_name: 'Nurse', rookie: 'yes' }]);
		expect(parsed[0]).toHaveProperty('rookie', 'yes');
	});

	it('rejects a roster that is not a list at all', () => {
		// The envelope is the part that must stay strict.
		expect(() => parseFeed(rosterSchema, { Roster: 'nope' }, 'PWHL roster')).toThrow(
			FeedSchemaError
		);
	});
});

describe('rosterFailure', () => {
	it('makes a 429 a blip with the wait it asked for', () => {
		expect(rosterFailure(new FeedHttpError('OHL feed roster', 429, 7000))).toEqual({
			ok: false,
			reason: 'transient',
			retryAfter: 7000,
			detail: 'OHL feed roster returned 429 (retry after 7s)'
		});
	});

	it('makes a 404 a roster that is not there', () => {
		expect(rosterFailure(new FeedHttpError('NHL roster/XYZ', 404))).toMatchObject({
			reason: 'not-found',
			detail: 'NHL roster/XYZ returned 404'
		});
	});

	it('makes any other status, or no answer at all, a blip', () => {
		expect(rosterFailure(new FeedHttpError('feed', 503))).toEqual({
			ok: false,
			reason: 'transient',
			detail: 'feed returned 503'
		});
		expect(rosterFailure(new TypeError('fetch failed'))).toEqual({
			ok: false,
			reason: 'transient',
			detail: 'fetch failed'
		});
		expect(rosterFailure('thrown string')).toMatchObject({ reason: 'transient' });
	});

	it('makes a feed in a shape the app does not know a change, never a blip', () => {
		expect(rosterFailure(new FeedSchemaError('NHL roster TOR', 'forwards: bad'))).toEqual({
			ok: false,
			reason: 'invalid',
			detail: 'NHL roster TOR schema mismatch — forwards: bad'
		});
	});
});
