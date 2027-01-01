import { localizePath } from './i18n/index.ts';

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

/**
 * The header the origin labels a localized page with: which language it
 * rendered and, on the home page, which league. The Worker files each page
 * under a slot it predicts from the request, and stores the origin's answer
 * only when this label matches that slot (see `expectedVariant` in
 * cloudflare/locale-cache-worker.ts). The Worker takes it off before any
 * visitor sees it.
 */
export const EDGE_VARIANT_HEADER = 'x-edge-variant';

/** The value of `EDGE_VARIANT_HEADER`: `en`, or `fr;pwhl` on the home page. */
export function edgeVariant(locale: string, league: string | undefined): string {
	return league === undefined ? locale : `${locale};${league}`;
}

/**
 * What SvelteKit appends to a page's path to ask for its data alone, which is
 * how a client-side navigation arrives.
 */
const DATA_SUFFIX = '/__data.json';

/**
 * The page a path belongs to: itself, or the page whose data it asks for. What
 * the Worker keys and tags a stored copy by and what the origin counts a view
 * against all start here, so a data request always goes with its page.
 */
export function pagePathOf(pathname: string): string {
	return pathname.endsWith(DATA_SUFFIX) ? pathname.slice(0, -DATA_SUFFIX.length) || '/' : pathname;
}

/** One team's page. Codes are stored uppercase; the tag doesn't depend on it. */
export function teamTag(league: string, code: string): string {
	return `team-${league}-${code}`.replace(/[^A-Za-z0-9-]/g, '_').toLowerCase();
}

/** `/game/<league>/<team>`, once any `/fr` prefix and data suffix are off. */
const TEAM_PAGE = /^\/game\/([^/]+)\/([^/]+)$/;

/** The tags for whatever the Worker stores under this path. */
export function cacheTagsFor(pathname: string): string[] {
	const bare = localizePath(pagePathOf(pathname), 'en');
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
