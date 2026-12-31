import { localizePath } from './i18n/index';

/**
 * The cache tags the Cloudflare Worker files each stored page under, and the
 * ones the origin purges when what a page shows has changed. One side writes
 * them and the other names them, so both import them from here:
 * cloudflare/locale-cache-worker.ts and #lib/server/edge-purge.ts.
 *
 * Tags rather than URLs because the Worker files a page under a key of its own
 * making (the URL plus `__locale`, and on the home page `__league`), and a
 * Worker-made key cannot be purged by URL. A tag reaches every copy of a page
 * at once: both languages, its `__data.json`, and each data centre's own entry.
 *
 * Letters, digits and hyphens only. Cloudflare reads the header as a
 * comma-separated list and compares tags without regard to case.
 */

/** On every page the Worker stores: what a deploy purges. */
export const PAGE_TAG = 'page';

/**
 * The home page, in each language and for each league. It carries every
 * team's roster in compressed form (the tiles' counts), so any roster change
 * reaches it, as does any change to a league's list of teams.
 */
export const HOME_TAG = 'home';

/** What SvelteKit appends to a page's path to ask for its data alone. */
const DATA_SUFFIX = '/__data.json';

/** One team's page. Codes are stored uppercase; the tag doesn't depend on it. */
export function teamTag(league: string, code: string): string {
	return `team-${league}-${code}`.replace(/[^A-Za-z0-9-]/g, '_').toLowerCase();
}

/** `/game/<league>/<team>`, once any `/fr` prefix and data suffix are off. */
const TEAM_PAGE = /^\/game\/([^/]+)\/([^/]+)$/;

/** The tags for whatever the Worker stores under this path. */
export function cacheTagsFor(pathname: string): string[] {
	const page = pathname.endsWith(DATA_SUFFIX)
		? pathname.slice(0, -DATA_SUFFIX.length) || '/'
		: pathname;
	const bare = localizePath(page, 'en');
	if (bare === '/') return [PAGE_TAG, HOME_TAG];

	const team = TEAM_PAGE.exec(bare);
	if (team) {
		const [, league = '', raw = ''] = team;
		let code = raw;
		try {
			code = decodeURIComponent(raw);
		} catch {
			// A malformed escape names no team; tagged as it stands, it matches none.
		}
		return [PAGE_TAG, teamTag(league, code)];
	}
	return [PAGE_TAG];
}
