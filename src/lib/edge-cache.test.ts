import { describe, expect, it } from 'vitest';
import { HOME_TAG, PAGE_TAG, cacheTagsFor, teamTag } from './edge-cache.ts';

describe('cacheTagsFor', () => {
	it.each(['/', '/fr', '/__data.json', '/fr/__data.json'])(
		'tags %s as the home page',
		(pathname) => {
			expect(cacheTagsFor(pathname)).toEqual([PAGE_TAG, HOME_TAG]);
		}
	);

	it.each([
		'/game/nhl/TOR',
		'/fr/game/nhl/TOR',
		'/game/nhl/TOR/__data.json',
		'/fr/game/nhl/TOR/__data.json'
	])('tags %s as the team, the same tag the origin purges', (pathname) => {
		expect(cacheTagsFor(pathname)).toEqual([PAGE_TAG, teamTag('nhl', 'TOR')]);
	});

	it('gives a team the same tag whatever the casing, as Cloudflare compares them', () => {
		expect(cacheTagsFor('/game/nhl/tor')).toEqual(cacheTagsFor('/game/nhl/TOR'));
	});

	it.each(['/privacy', '/fr/privacy', '/privacy/__data.json', '/game/TOR', '/french'])(
		'tags %s as a page and nothing more',
		(pathname) => {
			expect(cacheTagsFor(pathname)).toEqual([PAGE_TAG]);
		}
	);

	it('tags a team code with a malformed escape without throwing', () => {
		expect(cacheTagsFor('/game/nhl/%E0')).toEqual([PAGE_TAG, teamTag('nhl', '%E0')]);
	});
});

describe('teamTag', () => {
	it('names the league and the team', () => {
		expect(teamTag('pwhl', 'MIN')).toBe('team-pwhl-min');
	});

	it('keeps to letters, digits and hyphens, so a code cannot split the header', () => {
		expect(teamTag('nhl', 'A B,C')).toMatch(/^[a-z0-9_-]+$/);
	});
});
