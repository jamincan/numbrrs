import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HOME_TAG, PAGE_TAG, cacheTagsFor, pagePathOf, teamTag } from './edge-cache.ts';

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

/**
 * The cache Worker runs only on the routes in wrangler.toml, so a page no
 * pattern matches is rendered by the origin on every view. This walks the
 * pages the app has and checks each is matched, in both languages, as a page
 * and as the data request a client-side navigation makes.
 */
describe('the cache Worker routes', () => {
	const toml = readFileSync('wrangler.toml', 'utf8');
	const patterns = [...toml.matchAll(/pattern = "([^"]+)"/g)].map(([, pattern = '']) => pattern);

	/**
	 * Cloudflare's matching, as far as these patterns use it: `*` matches
	 * anything, and a pattern without a trailing `*` matches no query string.
	 */
	function routed(url: string): boolean {
		const { host, pathname, search } = new URL(url);
		const target = `${host}${pathname}${search}`;
		return patterns.some((pattern) => {
			const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
			return new RegExp(`^${escaped}$`).test(target);
		});
	}

	/** Each page's path, with a real-looking value for each parameter. */
	function pagePaths(dir: string, path = ''): string[] {
		const entries = readdirSync(dir, { withFileTypes: true });
		const here = entries.some((entry) => entry.name === '+page.svelte') ? [path || '/'] : [];
		return here.concat(
			entries
				.filter((entry) => entry.isDirectory())
				.flatMap((entry) => {
					const segment =
						entry.name === '[league]' ? 'nhl' : entry.name === '[team]' ? 'TOR' : entry.name;
					return pagePaths(join(dir, entry.name), `${path}/${segment}`);
				})
		);
	}

	const pages = pagePaths(join('src', 'routes', '[[lang=locale]]'));

	it('finds the pages to check', () => {
		expect(pages).toEqual(
			expect.arrayContaining(['/', '/privacy', '/how-to-play', '/game/nhl/TOR'])
		);
	});

	it.each(pages)('routes %s through the Worker in both languages, page and data', (path) => {
		const data = `${path === '/' ? '' : path}/__data.json?x-sveltekit-invalidated=01`;
		const french = path === '/' ? '/fr' : `/fr${path}`;
		for (const url of [path, data, french, `/fr${data}`]) {
			expect(routed(`https://numbrrs.app${url}`), url).toBe(true);
		}
	});

	it('leaves the built assets and the API off the Worker', () => {
		for (const path of [
			'/_app/immutable/entry/start.js',
			'/api/hit',
			'/favicon-48.png',
			'/robots.txt'
		]) {
			expect(routed(`https://numbrrs.app${path}`), path).toBe(false);
		}
	});
});

describe('pagePathOf', () => {
	it.each([
		['/__data.json', '/'],
		['/fr/__data.json', '/fr'],
		['/game/nhl/TOR/__data.json', '/game/nhl/TOR'],
		['/fr/privacy/__data.json', '/fr/privacy'],
		['/game/nhl/TOR', '/game/nhl/TOR'],
		['/', '/'],
		['/not__data.json', '/not__data.json']
	])('%s belongs to %s', (path, page) => {
		expect(pagePathOf(path)).toBe(page);
	});
});
