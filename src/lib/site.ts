/**
 * Canonical origin for absolute URLs (hreflang, canonical, Open Graph, the
 * sitemap), and where every other hostname the app is reachable on redirects.
 *
 * Moved from numbrrs.ca on 2026-07-28 — easily mistyped as numbers.ca, an
 * unrelated bar's domain. hooks.server.ts 301s the old domain here.
 */
export const SITE_ORIGIN = 'https://numbrrs.app';

/**
 * Hostnames that redirect straight to SITE_ORIGIN rather than serving their
 * own copy — see hooks.server.ts. A visitor bouncing through one of these
 * still counts as internal navigation, not a real referral: see
 * OWN_HOSTNAMES below, which is what actually gets used for that.
 */
export const REDIRECT_HOSTNAMES = new Set(['numbrrs.ca', 'www.numbrrs.app']);

/**
 * The hostname Fly gives the app, which reaches it without passing through
 * Cloudflare: no edge cache, no Cloudflare Access. It redirects to SITE_ORIGIN
 * too, but not unconditionally, which is why it is not in the set above: the
 * health check keeps answering here, and so does everything else while the
 * ADMIN_DIRECT switch says Cloudflare is down. See `flyRedirectTarget` in
 * request-policy.ts.
 */
export const FLY_HOSTNAME = 'numbrrs.fly.dev';

/**
 * Every hostname this app answers on or redirects from. `analytics.ts` drops
 * these from referrer tracking — otherwise a visitor redirected from
 * www.numbrrs.app (or the retired numbrrs.ca) to the canonical host shows up
 * as their own referrer, since the browser's Referer on the request that
 * follows a redirect is the pre-redirect URL.
 */
export const OWN_HOSTNAMES = new Set([
	new URL(SITE_ORIGIN).hostname,
	FLY_HOSTNAME,
	...REDIRECT_HOSTNAMES
]);

/**
 * Endpoints asked for from outside the app's own pages, by path. Here rather
 * than beside their handlers because the callers are elsewhere — Fly's health
 * check, the uptime Worker, the deploy script, the browser — and the rate
 * limit's exemptions (request-policy.ts) have to name the same paths they do.
 * The Worker-only reports have their own modules: `HIT_PATH` in
 * #lib/edge-hits, `EDGE_ERROR_PATH` in #lib/edge-errors.
 */
export const HEALTH_PATH = '/api/health';
export const STATUS_PATH = '/api/status';
export const CLIENT_ERROR_PATH = '/api/client-error';
