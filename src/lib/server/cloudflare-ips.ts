import { parseIp } from '#lib/server/ip.ts';

/**
 * Is this address one of Cloudflare's edge servers?
 *
 * `CF-Connecting-IP` is a claim, not a fact: it is only worth anything when
 * Cloudflare is the one making it. This module is what lets `clientIp` tell the
 * difference — see #lib/server/client-ip for why that matters here.
 *
 * The ranges are vendored rather than fetched. Fetching them would put a
 * network call on the path of every request that needs an IP, and a cached copy
 * that fails to refresh fails *open* — every visitor's spoofed header suddenly
 * believed. Cloudflare changes this list rarely and announces it; refresh from
 * https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6 when
 * they do. A stale list fails safe: an unrecognized edge IP means we fall back
 * to Fly's own header, which costs accuracy, not security.
 *
 * Last refreshed: 2026-07-30.
 */
const CLOUDFLARE_RANGES = [
	// IPv4
	'173.245.48.0/20',
	'103.21.244.0/22',
	'103.22.200.0/22',
	'103.31.4.0/22',
	'141.101.64.0/18',
	'108.162.192.0/18',
	'190.93.240.0/20',
	'188.114.96.0/20',
	'197.234.240.0/22',
	'198.41.128.0/17',
	'162.158.0.0/15',
	'104.16.0.0/13',
	'104.24.0.0/14',
	'172.64.0.0/13',
	'131.0.72.0/22',
	// IPv6
	'2400:cb00::/32',
	'2606:4700::/32',
	'2803:f800::/32',
	'2405:b500::/32',
	'2405:8100::/32',
	'2a06:98c0::/29',
	'2c0f:f248::/32'
];

const PREFIX = /^\d{1,3}$/;

/**
 * Does `ip` fall inside `cidr`? Returns false rather than throwing for anything
 * malformed on either side: a header we can't parse is a header we don't trust,
 * which is the same answer.
 */
export function ipInCidr(ip: string, cidr: string): boolean {
	const slash = cidr.indexOf('/');
	if (slash === -1) return false;

	const prefixText = cidr.slice(slash + 1);
	if (!PREFIX.test(prefixText)) return false;
	const prefix = Number(prefixText);

	const network = parseIp(cidr.slice(0, slash));
	const address = parseIp(ip);
	if (network === null || address === null) return false;
	// A v4 address is not in a v6 range and vice versa.
	if (network.bits !== address.bits) return false;
	if (prefix > network.bits) return false;

	const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(network.bits - prefix);
	return (address.value & mask) === (network.value & mask);
}

export function isCloudflareIp(ip: string): boolean {
	return CLOUDFLARE_RANGES.some((cidr) => ipInCidr(ip, cidr));
}
