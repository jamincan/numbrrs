import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { building, dev } from '$app/env';
import { ADMIN_DIRECT, ADMIN_TOKEN, EDGE_TOKEN } from '$app/env/private';
import { LOCALE_COOKIE, isLocale, localeFromPath } from '#lib/i18n/index.ts';
import { weakTokenWarning } from '#lib/server/tokens.ts';
import { recordEvent } from '#lib/server/analytics.ts';
import { reportError } from '#lib/server/alerts.ts';
import { clientIp } from '#lib/server/client-ip.ts';
import { ACCESS_COOKIE, ACCESS_HEADER, verifyAccessToken } from '#lib/server/cloudflare-access.ts';
import { bootstrap, closeDb } from '#lib/server/db/index.ts';
import { purgeAfterDeploy } from '#lib/server/edge-purge.ts';
import { EDGE_VARIANT_HEADER, edgeVariant } from '#lib/edge-cache.ts';
import { startSweeps } from '#lib/server/leagues/index.ts';
import { installProcessGuards } from '#lib/server/process-guards.ts';
import { createRateLimiter } from '#lib/server/rate-limit.ts';
import {
	NEGOTIATED_VARY,
	NO_STORE,
	PAGE_RATE_LIMIT,
	applySecurityHeaders,
	cacheControlFor,
	flyRedirectTarget,
	frenchRedirectTarget,
	hostRedirectTarget,
	isLocaleNegotiated,
	isLocalizedRoute,
	isReportableError,
	rateLimitKey,
	requiresAccess,
	retryAfterSeconds
} from '#lib/server/request-policy.ts';
import { FLY_HOSTNAME } from '#lib/site.ts';
import { stackOf } from '#lib/errors.ts';

// Boot. Runs once, when the server module graph loads. Guarded by `building` so
// it doesn't fire during `vite build`, which imports this module to prerender
// pages. Order matters: the database first, since everything after it may
// write to it.
if (!building) {
	bootstrap();

	// adapter-node emits this once it has stopped taking requests and the ones in
	// flight have finished, so nothing is left to query the database.
	process.on('sveltekit:shutdown', closeDb);

	// Not in dev: Vite reloads this module on every edit, and a handler that ends
	// the process has no business sitting under a dev server.
	if (!dev) installProcessGuards();

	// Production only: a dev server left open would otherwise walk five leagues'
	// APIs every hour for a local database nobody is looking at. The on-demand
	// path still refreshes whatever a dev actually opens.
	if (!dev) startSweeps();

	// The edge may still hold pages from the previous build, naming script files
	// this one doesn't serve. Once per build, and a while after boot; see
	// edge-purge.ts.
	if (!dev) purgeAfterDeploy();

	if (!dev) {
		if (ADMIN_DIRECT) {
			// The admin page shows a banner as well; this puts it in the logs too.
			console.warn(
				`[admin] ADMIN_DIRECT is set: ${FLY_HOSTNAME} is serving the site directly and /admin is skipping the Cloudflare Access check`
			);
			// And in front of a person, because the switch is for an outage and
			// nothing takes it off again when the outage ends. The message and the
			// route never vary, so every boot is the same fingerprint, and the
			// cooldown in alerts.ts decides which of them ping: the boot that turned
			// the switch on does, restarts within the hour after it don't, and a
			// deploy days later with the switch still on does again.
			reportError({
				source: 'server',
				message: `ADMIN_DIRECT is on: ${FLY_HOSTNAME} is serving the site directly and /admin is skipping Cloudflare Access. Unset it once Cloudflare is back.`,
				route: 'boot:admin-direct'
			});
		}
		for (const weakToken of [
			weakTokenWarning(ADMIN_TOKEN),
			weakTokenWarning(EDGE_TOKEN, 'EDGE_TOKEN')
		]) {
			if (weakToken) console.warn(weakToken);
		}
	}
}

/**
 * The count behind `PAGE_RATE_LIMIT`. In memory and per process, which is right
 * while the app is one machine: a restart forgets the counts, and nothing here
 * is worth keeping across one. On two machines each would count for itself, and
 * the limit would be twice as loose as it reads.
 */
// More keys than the default: at a busy moment more than a thousand addresses
// can be active in a minute, and an address evicted from a full limiter starts
// again from nothing.
const pageLimiter = createRateLimiter({ ...PAGE_RATE_LIMIT, maxKeys: 5000 });

/**
 * The same for `/admin` refusals, which the request limit never sees (`/admin`
 * has its own login limit, behind the Access check): a flood sent straight to
 * Fly would otherwise write a line a request. The line that does get through
 * says how many were held back since the last, so a minute's line still gives
 * the size of it. The counts are only for addresses whose lines were held, and
 * are dropped wholesale if a flood from many addresses fills the map.
 */
const adminRefusalLog = createRateLimiter({
	limit: 1,
	windowMs: PAGE_RATE_LIMIT.windowMs,
	maxKeys: 5000
});
const adminRefusalsHeld = new Map<string, number>();
const MAX_HELD_COUNTS = 5000;

function logAdminRefusal(ip: string, line: string): void {
	if (adminRefusalLog.allow(ip, Date.now())) {
		const held = adminRefusalsHeld.get(ip) ?? 0;
		adminRefusalsHeld.delete(ip);
		console.warn(held > 0 ? `${line} (and ${held} more since the last line)` : line);
		return;
	}
	if (adminRefusalsHeld.size >= MAX_HELD_COUNTS) adminRefusalsHeld.clear();
	adminRefusalsHeld.set(ip, (adminRefusalsHeld.get(ip) ?? 0) + 1);
}

/**
 * Lets one refusal per address per window into the logs. An address over the
 * limit is usually sending a great deal more, and a line for each request would
 * bury everything else Fly keeps.
 */
const refusalLog = createRateLimiter({ limit: 1, windowMs: PAGE_RATE_LIMIT.windowMs });

/**
 * A response `handle` writes itself instead of getting from `resolve`. These
 * leave early, so they would otherwise miss the headers stamped on the way out.
 */
function respond(status: number, headers: Record<string, string>, body?: string): Response {
	const response = new Response(body, { status, headers });
	applySecurityHeaders(response.headers);
	return response;
}

/**
 * The URL owns the locale: /fr/... renders French, everything else English.
 * Giving each language its own URL is what lets search engines index both and
 * lets hreflang tie them together — a cookie-only locale is invisible to a
 * crawler.
 *
 * Every decision here is made by a function in request-policy.ts, where the
 * reasoning lives and where it is tested; this only gathers what those
 * functions need from the request and acts on what they answer.
 */
export const handle: Handle = async ({ event, resolve }) => {
	const { url, request } = event;
	const routeId = event.route.id;

	// Permanent, unconditional, and ahead of everything else: every path and
	// query string carries straight over, and nothing downstream (locale,
	// caching) needs to know this host was ever in play.
	const canonical = hostRedirectTarget(url);
	if (canonical) {
		return respond(301, { location: canonical, 'cache-control': 'public, max-age=86400' });
	}

	// Fly's own hostname, which gets here without passing through Cloudflare.
	// Ahead of the Access check, so /admin there is sent to where Access guards
	// it rather than refused. A 308, so a POST arrives at the other end still a
	// POST. And never stored, unlike the redirect above: this one is switched off
	// when Cloudflare is down, and a browser that had kept it would go on
	// following it to the host that is unreachable.
	const offFly = flyRedirectTarget({ url, routeId, adminDirect: ADMIN_DIRECT });
	if (offFly) {
		return respond(308, { location: offFly, 'cache-control': NO_STORE });
	}

	// /admin answers only requests that came through Cloudflare Access (see
	// cloudflare-access.ts), and its own token login still applies on top. The
	// cookie stands in for the header in case Access is ever set to cover /admin
	// itself but not the data requests under it.
	if (requiresAccess({ routeId, pathname: url.pathname, dev, adminDirect: ADMIN_DIRECT })) {
		const token = request.headers.get(ACCESS_HEADER) ?? event.cookies.get(ACCESS_COOKIE);
		const access = await verifyAccessToken(token);
		if (!access.ok) {
			const ip = clientIp(event);
			logAdminRefusal(
				ip,
				`[admin] refused ${request.method} ${url.pathname.slice(0, 200)} from ${ip}: ${access.reason}`
			);
			return respond(403, { 'cache-control': NO_STORE }, 'Forbidden');
		}
	}

	// Everything past here costs real work — a render, a database read — so
	// this is where an address that has had its share is turned away. Deliberately
	// not reported: a 429 is the limit doing its job, not a fault, and it must not
	// be able to spend the alert budget.
	const limitKey = rateLimitKey({ routeId, ip: clientIp(event) });
	if (limitKey !== null) {
		const now = Date.now();
		if (!pageLimiter.allow(limitKey, now)) {
			if (refusalLog.allow(limitKey, now)) {
				console.warn(
					`[rate-limit] ${limitKey} is over ${PAGE_RATE_LIMIT.limit} requests a minute, answering 429: ${request.method} ${url.pathname.slice(0, 200)}`
				);
			}
			return respond(
				429,
				{
					'retry-after': String(retryAfterSeconds(pageLimiter.retryAfterMs(limitKey, now))),
					// The Worker stores nothing but a 200 and this says the same to any
					// other cache, so a refusal can never be served to the next visitor.
					'cache-control': NO_STORE
				},
				'Too Many Requests'
			);
		}
	}

	const lang = event.params.lang;
	// Falls back to the path, not to English: a URL matching no route has no
	// params, and /fr/nonexistent should still stamp <html lang="fr"> and be
	// counted as a French visit.
	const locale = isLocale(lang) ? lang : localeFromPath(url.pathname);

	const french = frenchRedirectTarget({
		routeId,
		lang,
		cookie: event.cookies.get(LOCALE_COOKIE),
		acceptLanguage: request.headers.get('accept-language'),
		pathname: url.pathname,
		search: url.search
	});
	if (french) {
		return respond(302, {
			location: french,
			// Whether this redirect happens depends on the request headers, so
			// caches must not serve one visitor's answer to another.
			vary: NEGOTIATED_VARY,
			// A bare 302 is already uncacheable by default, but saying so beats
			// relying on every cache in the path agreeing about the default.
			'cache-control': NO_STORE
		});
	}

	event.locals.locale = locale;

	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%lang%', locale)
	});
	if (isLocaleNegotiated(routeId, lang)) {
		response.headers.append('vary', NEGOTIATED_VARY);
	}

	// What this page was rendered as, read from the request the way the render
	// read it. The edge stores a page only when this matches the slot it chose
	// for the request, so a cookie the two sides read differently can't put one
	// visitor's page in front of others. See #lib/edge-cache.ts.
	if (isLocalizedRoute(routeId)) {
		response.headers.set(EDGE_VARIANT_HEADER, edgeVariant(locale, event.locals.league));
	}

	const cacheControl = cacheControlFor({
		routeId,
		pathname: url.pathname,
		status: response.status,
		uncacheable: event.locals.uncacheable ?? false,
		setsCookie: response.headers.has('set-cookie')
	});
	if (cacheControl) response.headers.set('cache-control', cacheControl);

	applySecurityHeaders(response.headers);

	// Count the visit once the response is known to be a real page. Client-side
	// navigations still land here — SvelteKit fetches the next page's data
	// through the same hook — so moving from the grid into a game is counted
	// without any browser-side script.
	if (isLocalizedRoute(routeId) && response.status < 400) {
		recordEvent(event, { name: 'pageview' });
	}

	return response;
};

/**
 * Every server error passes through here. SvelteKit already logs to
 * stdout, but Fly doesn't keep what is written there, so by the time anyone
 * looks the evidence is gone — hence writing it down.
 *
 * The return value is what the error page renders, so it stays generic: the
 * detail goes to the database and to Discord, not to the visitor.
 */
export const handleError: HandleServerError = (caught) => {
	const { event } = caught;
	// Anything thrown by accident is a 500 by the time the visitor sees it;
	// everything else arrives carrying the status it was raised with.
	const status = caught.kind === 'unknown' ? 500 : caught.error.status;

	// Every error comes through here, the routine ones included, and alerting on
	// those would bury the ones that matter. See `isReportableError`.
	if (!isReportableError(caught.kind, status)) return;

	const thrown = caught.kind === 'unknown' ? caught.error : null;
	const message =
		caught.kind === 'unknown'
			? thrown instanceof Error
				? thrown.message
				: String(thrown)
			: // A deliberate error(503, …) has no stack; the status is what says
				// where to start looking.
				`${status} ${caught.error.message}`;

	// The returned id is the error's fingerprint, so a visitor quoting it off the
	// error page points at exactly one row in the dashboard rather than at a log
	// line that Fly has since thrown away.
	const id = reportError({
		source: 'server',
		message,
		stack: stackOf(thrown),
		route: event.route.id ?? event.url.pathname,
		error: thrown
	});

	return { id };
};
