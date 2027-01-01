import { isIP } from 'node:net';
import type { RequestEvent } from '@sveltejs/kit';
import { isCloudflareIp } from '#lib/server/cloudflare-ips.ts';
import { parseIp } from '#lib/server/ip.ts';
import { SITE_ORIGIN } from '#lib/site.ts';

const CANONICAL_HOST = new URL(SITE_ORIGIN).hostname;

/**
 * Fly terminates TLS at its proxy, so the socket address the server sees is the
 * proxy's — the same value for every visitor. `Fly-Client-IP` is the real one.
 * Fly's proxy sets it on every request and overwrites whatever the client sent,
 * so it can't be spoofed from outside.
 *
 * Once Cloudflare sits in front of Fly, that stops being true: the connection
 * Fly sees comes from Cloudflare, so `Fly-Client-IP` becomes Cloudflare's edge
 * IP for every visitor rather than the visitor's own — the same collapse this
 * function exists to avoid, just moved one hop out. Cloudflare's own
 * `CF-Connecting-IP` carries the real one.
 *
 * But `CF-Connecting-IP` is just a header, and Fly's own hostname
 * (`numbrrs.fly.dev`) stays directly reachable regardless of what DNS for the
 * custom domain points at. Anyone hitting it can send any `CF-Connecting-IP`
 * they like, and Fly has no reason to strip it — which would make every per-IP
 * rate limit in the app (see #lib/server/rate-limit) trivially bypassable, one
 * forged address per attempt.
 *
 * So the header is believed only when the hop that delivered it really was
 * Cloudflare: `Fly-Client-IP` is trustworthy, so requiring *it* to be a
 * Cloudflare edge address is what makes `CF-Connecting-IP` mean something. A
 * direct hit on the Fly hostname falls through and is identified by its own
 * address, which is the correct answer for that path anyway.
 *
 * A Cloudflare address is not enough on its own, though. Cloudflare's edge
 * carries everyone's traffic, not just this zone's: a Worker in any account can
 * fetch `numbrrs.fly.dev`, arrive from a Cloudflare address, and say whatever it
 * likes in `CF-Connecting-IP`. What a Worker cannot do is arrive naming the
 * canonical host: a request for that host is routed through this zone, where
 * Cloudflare writes the header itself. So the header is believed only for the
 * canonical host, and only when it holds an actual address. (Rewriting the Host
 * header on the way to someone else's origin is an Enterprise-plan feature;
 * this narrows the hole to that, it does not close it.)
 *
 * Getting this wrong is worse than it looks in both directions: every visitor
 * collapses into one bucket, which makes a per-visitor count meaningless and a
 * per-IP rate limit into a site-wide outage the first time anyone trips it.
 *
 * The result identifies a visitor rather than an interface, so it is not always
 * a bare address: see `visitorKey`.
 */
/** The parts of a request `clientIp` reads. Any `RequestEvent` is one. */
export type ClientIpSource = Pick<RequestEvent, 'request' | 'url' | 'getClientAddress'>;

export function clientIp(event: ClientIpSource): string {
	const flyIp = event.request.headers.get('fly-client-ip')?.trim();

	if (flyIp && isCloudflareIp(flyIp) && event.url.hostname === CANONICAL_HOST) {
		const cfIp = event.request.headers.get('cf-connecting-ip')?.trim();
		if (cfIp && isIP(cfIp)) return visitorKey(cfIp);
	}

	if (flyIp) return visitorKey(flyIp);

	// Only reached off Fly — local dev, tests, or a future host — since Fly always
	// sets its own header. Unverifiable, and treated as such: it ranks below
	// anything the infrastructure vouches for.
	const forwarded = event.request.headers.get('x-forwarded-for');
	// Splitting a non-empty string always yields at least one element; the
	// fallback is unreachable and only satisfies noUncheckedIndexedAccess.
	if (forwarded) return visitorKey((forwarded.split(',')[0] ?? forwarded).trim());

	try {
		return visitorKey(event.getClientAddress());
	} catch {
		return 'unknown';
	}
}

/**
 * The form of an address that everything keyed on it should use.
 *
 * An IPv4 address stands for itself. An IPv6 one is cut to its /64: that is the
 * smallest block a provider hands a single customer, who can then use any of
 * its 2^64 addresses at will. Keyed on the full address, a per-IP rate limit
 * gives such a visitor a fresh bucket per request; keyed on the /64, it sees
 * one visitor.
 *
 * An IPv4 address wrapped as IPv6 (`::ffff:1.2.3.4`, which Node reports on a
 * dual-stack socket) is unwrapped first — otherwise every one of them would
 * share the single /64 they all sit in.
 *
 * Anything that isn't an address comes back untouched. Only the unverifiable
 * fallbacks can produce that, and a stable odd key is better there than none.
 */
export function visitorKey(address: string): string {
	const ip = parseIp(address);
	if (ip === null) return address;
	if (ip.bits === 32) {
		return [24n, 16n, 8n, 0n].map((shift) => (ip.value >> shift) & 0xffn).join('.');
	}
	const block = ip.value >> 64n;
	const groups = [48n, 32n, 16n, 0n].map((shift) => ((block >> shift) & 0xffffn).toString(16));
	return `${groups.join(':')}::/64`;
}

/** What `visitorKey` appends to the block an IPv6 visitor is keyed by. */
const BLOCK_SUFFIX = '/64';

/** The address part of a key: the key itself, or the block's first address. */
function keyAddress(key: string): string {
	return key.endsWith(BLOCK_SUFFIX) ? key.slice(0, -BLOCK_SUFFIX.length) : key;
}

/**
 * Whether `key` is what `visitorKey` makes of a real address, as opposed to
 * something it passed through untouched because it could not read it.
 */
export function isVisitorKey(key: string): boolean {
	// Typed as a string, but adapter-node hands back undefined for a socket that
	// has already closed.
	if (typeof key !== 'string') return false;
	return parseIp(keyAddress(key)) !== null && visitorKey(keyAddress(key)) === key;
}

/**
 * Whether `key` is the machine itself: 127.0.0.0/8, or the block holding ::1.
 * Behind Fly's proxy no visitor can have either, so a request with one is the
 * server being run locally.
 */
export function isLoopbackKey(key: string): boolean {
	if (!isVisitorKey(key)) return false;
	const ip = parseIp(keyAddress(key));
	if (ip === null) return false;
	return ip.bits === 32 ? ip.value >> 24n === 127n : ip.value >> 64n === 0n;
}
