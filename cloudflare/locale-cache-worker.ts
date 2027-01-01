import { isBot } from '#lib/bots.ts';
import { EDGE_VARIANT_HEADER, cacheTagsFor, edgeVariant, pagePathOf } from '#lib/edge-cache.ts';
import {
	EDGE_ERROR_PATH,
	MAX_EDGE_ERROR_MESSAGE,
	MAX_EDGE_ERROR_PATH,
	MAX_EDGE_ERROR_STACK,
	type EdgeError
} from '#lib/edge-errors.ts';
import {
	HIT_PATH,
	MAX_HITS,
	MAX_HIT_PATH,
	MAX_HIT_REF,
	MAX_HIT_UA,
	type EdgeHit
} from '#lib/edge-hits.ts';
import {
	LOCALE_COOKIE,
	localeFromPath,
	localizePath,
	negotiateLocale,
	type Locale
} from '#lib/i18n/index.ts';
import {
	LEAGUE_COOKIE,
	LEAGUE_PARAM,
	isLeagueId,
	resolveLeague,
	type LeagueId
} from '#lib/leagues.ts';

/**
 * Caches locale-dependent pages at the edge without needing Cloudflare's paid
 * vary-by-header cache key.
 *
 * The problem this exists to solve: an unprefixed page (`/privacy`,
 * `/game/<league>/<team>`) can render English or 302 to its `/fr` equivalent,
 * depending on the `numbrrs_locale` cookie and `Accept-Language` (see
 * `negotiateLocale`, imported directly from the app below). Cloudflare's
 * cache key is `(host, path, query)` only — it never varies by cookie, even
 * on the free plan this app runs on. Caching the unprefixed URL naively means
 * the first visitor's outcome (an English render, or a French redirect) gets
 * served to everyone else regardless of what they actually asked for.
 *
 * The fix doesn't touch that decision at all — the origin still owns it
 * entirely, unchanged. This Worker only decides which *cache slot* a request
 * belongs in, by folding the same locale decision into the cache key via the
 * Workers Cache API (`caches.default`), which works on every plan. It also
 * only ever writes to cache when the origin's own response says it's safe to
 * share (`Cache-Control: public` with an `s-maxage`) — `hooks.server.ts`
 * already gets that right per response (`/admin` stays `private, no-store`, and
 * so does a page whose data hasn't arrived yet), so this Worker needs no route
 * list of its own.
 * Requiring a 200 as well is a second line of defence, not the primary one:
 * the origin is meant to mark only real pages as shareable, and an error or a
 * redirect that slipped through with that header still must not be stored.
 *
 * The home page has a second such dependency: which league's grid it renders,
 * decided by a `?league=` in the URL or else the `numbrrs_league` cookie. It is
 * handled the same way, by folding the league into the key, so there is one
 * copy of the home page per language per league and no more.
 *
 * `negotiateLocale`, `localeFromPath` and `resolveLeague` are imported straight
 * from the app rather than re-implemented here — the whole point is that there
 * is nothing to keep in sync by hand. If that logic changes, this file picks it
 * up the next time it's deployed, same as any other importer.
 *
 * Scope: the routes in wrangler.toml attach this to the home page, `/privacy`
 * and `/game/*`, in both languages, along with each page's `__data.json`, which
 * is what a client-side navigation fetches — see the comment there for what
 * the patterns can and can't reach, and docs/hosting.md.
 *
 * A page view is counted as the origin renders the page, so one answered from
 * this cache would not be. Those are reported to the origin instead — see
 * `reportHit` at the bottom.
 *
 * What the Cache API does with the origin's header: `s-maxage` sets how long
 * an entry lives, and `stale-while-revalidate` is ignored — an expired entry
 * is simply a miss, and that visitor waits on the origin. Entries are also
 * per data centre, so each one warms up separately.
 */

/**
 * The only query parameters that change what the origin returns: the two
 * SvelteKit's client adds to a `__data.json` request (`INVALIDATED_PARAM` and
 * `TRAILING_SLASH_PARAM` in @sveltejs/kit's `runtime/shared.js`). The first
 * says which server loads to re-run, so two values really are two responses.
 */
const SVELTEKIT_DATA_PARAMS = {
	// One 0 or 1 per layout and page the route has; this site's deepest has
	// three, and eight is room to grow.
	'x-sveltekit-invalidated': /^[01]{1,8}$/,
	// The origin checks for exactly this value; any other means the same as none.
	'x-sveltekit-trailing-slash': /^1$/
} as const;

/**
 * Carries the origin's `Cache-Control` through the cache alongside the entry.
 * The zone's Browser Cache TTL raises a lower `max-age` on what Cloudflare
 * serves from cache — it has turned this origin's `max-age=0` into four hours
 * — so the header on an entry handed back by `cache.match` can't be trusted
 * to say what the origin said. A miss is returned exactly as the origin sent
 * it, and restoring the header makes a hit look the same to a browser.
 */
const ORIGIN_CACHE_CONTROL = 'x-origin-cache-control';

/**
 * A cookie's value, read exactly as the origin reads it: SvelteKit's
 * `cookies.get` is `parseCookie` from the `cookie` package (v2), which trims
 * spaces and tabs around the name and the value, keeps the first of a repeated
 * name, and percent-decodes a value that has a `%` in it, keeping it as it
 * stands if that fails. Quotes are left on.
 *
 * Any difference matters. A cookie the two sides read differently is one the
 * Worker files under one slot while the origin renders another. The variant
 * check in `fetch` is what stops such a page being stored; this is what keeps
 * a request with an unusual but valid cookie cacheable at all.
 */
export function cookieValue(cookieHeader: string, name: string): string | undefined {
	for (const pair of cookieHeader.split(';')) {
		const eq = pair.indexOf('=');
		if (eq === -1 || trimCookieText(pair.slice(0, eq)) !== name) continue;
		const value = trimCookieText(pair.slice(eq + 1));
		if (!value.includes('%')) return value;
		try {
			return decodeURIComponent(value);
		} catch {
			return value;
		}
	}
	return undefined;
}

/** `cookie`'s trim: spaces and tabs only, unlike `String.prototype.trim`. */
function trimCookieText(text: string): string {
	return text.replace(/^[ \t]+|[ \t]+$/g, '');
}

/**
 * `negotiateLocale` is only meaningful for unprefixed URLs — hooks.server.ts
 * only ever calls it when there's no route param, i.e. no /fr prefix. A
 * prefixed URL's content is always that locale regardless of cookie or
 * Accept-Language, so it's returned directly rather than run through
 * negotiation, which would otherwise fragment the cache into two identical
 * copies under different keys.
 */
export function bucketLocale(pathname: string, request: Request): Locale {
	if (localeFromPath(pathname) === 'fr') return 'fr';
	const cookie = cookieValue(request.headers.get('cookie') ?? '', LOCALE_COOKIE);
	return negotiateLocale(cookie, request.headers.get('accept-language'));
}

/**
 * Whether a path is the home page's, in either language, as the page or as its
 * data request. The home page is the only one that reads the league.
 */
export function isHomePath(pathname: string): boolean {
	return localizePath(pagePathOf(pathname), 'en') === '/';
}

/**
 * The league the origin will render the home page for, given this request: the
 * same function it calls, fed the same two things.
 */
export function bucketLeague(url: URL, request: Request): LeagueId {
	return resolveLeague(
		url.searchParams.get(LEAGUE_PARAM),
		cookieValue(request.headers.get('cookie') ?? '', LEAGUE_COOKIE)
	);
}

/**
 * The URL with every query parameter dropped except the ones a page reads, in
 * a fixed order: SvelteKit's own, and on the home page a `league` that names a
 * real one. `?utm_source=…`, `?fbclid=…` and `?anything=N` all name the same
 * page; keyed on the raw URL, each would be its own cache entry and an endless
 * supply of guaranteed misses.
 *
 * A league is kept only if it is one of the known ones, so the origin is never
 * asked for more home pages than there are leagues, whatever a visitor types.
 */
export function canonicalUrl(url: URL): URL {
	// Cleared in place rather than rebuilt from the pathname: a path starting
	// `//` would parse as a different host if it were resolved against the origin.
	const canonical = new URL(url);
	canonical.search = '';
	canonical.hash = '';
	if (isHomePath(url.pathname)) {
		const league = url.searchParams.get(LEAGUE_PARAM);
		if (league !== null && isLeagueId(league)) canonical.searchParams.set(LEAGUE_PARAM, league);
	}
	// Only in the form SvelteKit's client sends them. Kept as sent, any value
	// would be a cache slot of its own: a random one per request would miss
	// every time, render at the origin every time, and fill the cache with
	// copies of the same page.
	for (const [name, form] of Object.entries(SVELTEKIT_DATA_PARAMS)) {
		const value = url.searchParams.get(name);
		if (value !== null && form.test(value)) canonical.searchParams.set(name, value);
	}
	return canonical;
}

/**
 * The slot a request's answer is filed under: its canonical URL, plus the
 * language the origin will answer in and, on the home page, the league.
 *
 * The league is in the key once, as the origin will resolve it, and not a
 * second time as the visitor spelled it. `/?league=pwhl` and `/` with the
 * cookie set to pwhl are the same page and share a slot, which is what keeps
 * the home page to one entry per language per league.
 */
export function cacheKeyUrl(url: URL, request: Request): URL {
	const key = canonicalUrl(url);
	key.searchParams.delete(LEAGUE_PARAM);
	key.searchParams.set('__locale', bucketLocale(url.pathname, request));
	if (isHomePath(url.pathname)) key.searchParams.set('__league', bucketLeague(url, request));
	return key;
}

/**
 * What the origin must say it rendered for its answer to be stored under this
 * request's key: the language in the key, and on the home page the league.
 *
 * The key is this Worker's prediction of what the origin will render. The
 * origin's `EDGE_VARIANT_HEADER` says what it actually rendered, worked out
 * from its own reading of the request. Where the two disagree, storing the
 * page would serve it to everyone the prediction sends to that slot, so an
 * answer naming anything else reaches its visitor without being stored.
 */
export function expectedVariant(url: URL, request: Request): string {
	return edgeVariant(
		bucketLocale(url.pathname, request),
		isHomePath(url.pathname) ? bucketLeague(url, request) : undefined
	);
}

/**
 * A response from `cache.match` is immutable, so putting the origin's header
 * back means building a new one around the same body.
 */
function withOriginCacheControl(cached: Response): Response {
	const original = cached.headers.get(ORIGIN_CACHE_CONTROL);
	if (original === null) return cached;
	const response = new Response(cached.body, cached);
	response.headers.set('cache-control', original);
	response.headers.delete(ORIGIN_CACHE_CONTROL);
	return response;
}

/** `EDGE_TOKEN` is a secret, set with `wrangler secret put` and never in wrangler.toml. */
export interface Env {
	EDGE_TOKEN?: string;
}

type Context = Pick<ExecutionContext, 'waitUntil' | 'passThroughOnException'>;

export default {
	async fetch(request: Request, env: Env | undefined, ctx: Context): Promise<Response> {
		if (request.method !== 'GET') return fetch(request);

		// This Worker is an optimisation in front of an origin that is complete
		// without it, so if anything below throws, the request should go to the
		// origin as though no Worker were attached rather than end in Cloudflare's
		// error page. Caught here so the origin hears about it too; the runtime's
		// own fallback stays armed for whatever gets past the catch. Only after
		// the line above: the fallback re-sends the request, and one whose body
		// was already read would arrive without it.
		ctx.passThroughOnException();
		try {
			return await handle(request, env, ctx);
		} catch (err) {
			reportException(err, request, env, ctx);
			return fetch(request);
		}
	}
};

async function handle(request: Request, env: Env | undefined, ctx: Context): Promise<Response> {
	const url = new URL(request.url);
	const cacheKey = new Request(cacheKeyUrl(url, request).toString(), request);

	const cache = caches.default;
	const cached = await cache.match(cacheKey);
	if (cached) {
		try {
			reportHit(request, url, env, ctx);
		} catch {
			// Counting a view is never a reason to lose the cached page: thrown
			// from here, an error would send the request on to the origin.
		}
		return withOriginCacheControl(cached);
	}

	// The origin is asked for the canonical URL, not the one the visitor sent.
	// The layout renders the query string into the language toggle's link, so
	// a response fetched with the visitor's own parameters would put whatever
	// they typed after `?` into the copy everyone else is served. The cost
	// falls on the French redirect, which the origin builds from the URL it
	// sees: a visitor sent from /game/x?utm_source=… to /fr/game/x arrives
	// without the parameters. Nothing in the app reads them.
	//
	// A league the visitor named does go along, since the origin has to see
	// it to render that league, and so it can end up in that link: the home
	// page for a league is stored from whichever request missed first,
	// `/?league=pwhl` or `/` with the cookie. Both are the same page, and the
	// link is one a browser running the page's script puts right for the
	// address it is actually on.
	const fromOrigin = await fetch(new Request(canonicalUrl(url).toString(), request));
	const variant = fromOrigin.headers.get(EDGE_VARIANT_HEADER);
	// The label is for this Worker alone. A fetched response's headers can't be
	// changed, so taking it off means a copy around the same body.
	const response = new Response(fromOrigin.body, fromOrigin);
	response.headers.delete(EDGE_VARIANT_HEADER);

	const cacheControl = response.headers.get('cache-control') ?? '';
	if (
		response.status === 200 &&
		cacheControl.includes('public') &&
		cacheControl.includes('s-maxage') &&
		variant === expectedVariant(url, request)
	) {
		const stored = new Response(response.clone().body, response);
		stored.headers.set(ORIGIN_CACHE_CONTROL, cacheControl);
		// What lets the origin take this entry back out when the page changes, in
		// every data centre at once; see #lib/edge-cache.ts. Only on the stored
		// copy: a visitor has no use for it, and `cache.match` never returns it.
		stored.headers.set('cache-tag', cacheTagsFor(url.pathname).join(','));
		ctx.waitUntil(cache.put(cacheKey, stored));
	}
	return response;
}

/**
 * Reporting the views this cache answers.
 *
 * The origin counts a page view as it renders the page, so a miss is counted
 * there, in passing, and a hit is not counted at all — and hits are most of
 * the traffic on exactly the day anyone wants the numbers. So each hit is
 * reported to the origin after the visitor has been answered: the page asked
 * for and the three things the origin would have read off the request itself
 * (the visitor's address as Cloudflare saw it, their user agent, their
 * referrer). The origin works out the rest, including whether it was a bot;
 * see src/routes/api/hit/+server.ts.
 *
 * Only hits are reported. A request this Worker passes to the origin is
 * counted by the origin, and reporting it too would count it twice. A page's
 * data request is reported like the page, because the origin counts one as a
 * view too: it is what a client-side navigation looks like from here.
 *
 * Reports are gathered and sent together rather than one per view. The origin
 * is a single small machine with room for 25 connections, and a report per
 * hit would hand it one request for every view the cache had just spared it —
 * a cheap one, but arriving at the full rate of the spike. A batch goes when
 * it is full, or ten seconds after its first report, whichever comes first.
 * The price is that the queue lives in this isolate's memory: when Cloudflare
 * retires an isolate, the reports it was holding (at most one batch, at most
 * ten seconds' worth) are lost, and a batch that fails to send is not sent
 * again. The counts come out slightly low, never high, which is the right way
 * round for a number nobody is billed on.
 */

/**
 * How long a report waits for company. Well inside the thirty seconds
 * `waitUntil` may keep a request's work alive after its response.
 */
const FLUSH_AFTER_MS = 10_000;

/**
 * How overdue a flush has to be before it is taken for lost. The timer belongs
 * to the request that started it, and if that request's work is cut off the
 * timer never fires; without this, nothing would start another.
 */
const FLUSH_GRACE_MS = 5_000;

/** Module scope is per isolate: every request the isolate handles shares these. */
const queue: EdgeHit[] = [];
let flushDueAt = 0;

/** Sends what has gathered. Never throws: this is bookkeeping, done after the visitor was answered. */
async function sendQueued(endpoint: string, token: string): Promise<void> {
	const batch = queue.splice(0, MAX_HITS);
	if (batch.length === 0) return;
	try {
		const response = await fetch(endpoint, {
			method: 'POST',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: JSON.stringify(batch)
		});
		// Whatever the origin answered, nobody is going to read it.
		await response.body?.cancel();
	} catch {
		// The origin is restarting or unreachable. The batch is gone; keeping it
		// to try again would let the queue grow for as long as that lasts.
	}
}

function reportHit(request: Request, url: URL, env: Env | undefined, ctx: Context): void {
	// Without the secret the origin would refuse the report, so none is made.
	const token = env?.EDGE_TOKEN;
	if (!token) return;

	// Cloudflare puts this on every request it hands a Worker. Without it there
	// is no visitor to count the view against.
	const ip = request.headers.get('cf-connecting-ip');
	if (!ip || url.pathname.length > MAX_HIT_PATH) return;

	// The origin would drop a bot's view on arrival; not sending it keeps the
	// reports, and the POSTs that carry them, to people.
	const ua = request.headers.get('user-agent') ?? '';
	if (isBot(ua)) return;

	queue.push({
		path: url.pathname,
		ip,
		ua: ua.slice(0, MAX_HIT_UA),
		ref: request.headers.get('referer')?.slice(0, MAX_HIT_REF) ?? null
	});

	// The same host this request came in on. A Worker's request to its own zone
	// goes to the origin without passing through a Worker route again.
	const endpoint = new URL(HIT_PATH, url.origin).toString();

	if (queue.length >= MAX_HITS) {
		ctx.waitUntil(sendQueued(endpoint, token));
		return;
	}

	const now = Date.now();
	if (flushDueAt !== 0 && now < flushDueAt + FLUSH_GRACE_MS) return;

	flushDueAt = now + FLUSH_AFTER_MS;
	ctx.waitUntil(
		new Promise<void>((resolve) => setTimeout(resolve, FLUSH_AFTER_MS)).then(() => {
			flushDueAt = 0;
			return sendQueued(endpoint, token);
		})
	);
}

/**
 * Reporting this Worker's own exceptions to the origin, which records them as
 * source `edge` for `/admin` and the alert channel (see #lib/edge-errors.ts).
 * Without it a fault here would show only as a falling hit rate: the visitor
 * is answered by the origin either way.
 *
 * A fault in this code tends to throw on every request, so each isolate sends
 * a given message at most once per `ERROR_REPORT_EVERY_MS`. Many isolates
 * across many data centres will still each send one, which the origin's alert
 * cooldowns fold into a single ping with a count.
 */
const ERROR_REPORT_EVERY_MS = 5 * 60 * 1000;
const MAX_ERRORS_TRACKED = 50;
const errorsReportedAt = new Map<string, number>();

/** Never throws: it runs in the catch that keeps the visitor's request alive. */
function reportException(err: unknown, request: Request, env: Env | undefined, ctx: Context): void {
	try {
		const token = env?.EDGE_TOKEN;
		if (!token) return;

		const message = (
			err instanceof Error ? `${err.name}: ${err.message}` : `Thrown: ${String(err)}`
		).slice(0, MAX_EDGE_ERROR_MESSAGE);
		const now = Date.now();
		const last = errorsReportedAt.get(message);
		if (last !== undefined && now - last < ERROR_REPORT_EVERY_MS) return;
		if (errorsReportedAt.size >= MAX_ERRORS_TRACKED) errorsReportedAt.clear();
		errorsReportedAt.set(message, now);

		const url = new URL(request.url);
		const report: EdgeError = {
			message,
			stack: err instanceof Error && err.stack ? err.stack.slice(0, MAX_EDGE_ERROR_STACK) : null,
			path: url.pathname.slice(0, MAX_EDGE_ERROR_PATH)
		};
		ctx.waitUntil(
			fetch(new URL(EDGE_ERROR_PATH, url.origin).toString(), {
				method: 'POST',
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body: JSON.stringify(report)
			})
				.then((response) => response.body?.cancel())
				.catch(() => {
					// The origin is unreachable; so is the place this would be recorded.
				})
		);
	} catch {
		// Reporting is never a reason to lose the visitor's request.
	}
}
