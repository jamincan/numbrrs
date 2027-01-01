/**
 * Reading an IP address: the one parser behind both the Cloudflare range check
 * (#lib/server/cloudflare-ips.ts), which is an access decision, and the keys
 * visitors are counted and rate limited by (`visitorKey` in
 * #lib/server/client-ip.ts). Strict, because the first of those must not
 * disagree with anyone about what an address means.
 */

/**
 * An address as a plain integer plus its width, so v4 and v6 share one
 * comparison. BigInt throughout: v6 needs 128 bits, and one code path that is
 * obviously correct beats two that are each fast.
 */
export interface ParsedIp {
	bits: 32 | 128;
	value: bigint;
}

/**
 * Deliberately stricter than `Number()`: it would accept '1e2', ' 12' and
 * '0x10' as octets, and leading zeros have historically been read as octal by
 * some parsers and as decimal by others — which is exactly the ambiguity an
 * address used for an access decision must not have.
 */
const OCTET = /^(0|[1-9]\d{0,2})$/;

function parseIpv4(value: string): bigint | null {
	const parts = value.split('.');
	if (parts.length !== 4) return null;

	let out = 0n;
	for (const part of parts) {
		if (!OCTET.test(part)) return null;
		const octet = Number(part);
		if (octet > 255) return null;
		out = (out << 8n) | BigInt(octet);
	}
	return out;
}

const HEXTET = /^[0-9a-f]{1,4}$/i;

/**
 * The groups on one side of a '::', where the final group may be a dotted quad
 * (as in `::ffff:1.2.3.4`) and counts as two.
 */
function parseGroups(parts: string[]): bigint[] | null {
	const out: bigint[] = [];

	for (const [index, part] of parts.entries()) {
		if (part.includes('.')) {
			// An embedded IPv4 address is only legal as the very last thing.
			if (index !== parts.length - 1) return null;
			const v4 = parseIpv4(part);
			if (v4 === null) return null;
			out.push(v4 >> 16n, v4 & 0xffffn);
			continue;
		}

		if (!HEXTET.test(part)) return null;
		out.push(BigInt(parseInt(part, 16)));
	}

	return out;
}

function parseIpv6(value: string): bigint | null {
	// A link-local address can carry a zone ('fe80::1%eth0'), which says nothing
	// about which network it is in.
	const zone = value.indexOf('%');
	const address = zone === -1 ? value : value.slice(0, zone);

	const gap = address.indexOf('::');
	// '::' means "all the zeros needed to reach eight groups", so a second one
	// would be ambiguous.
	if (gap !== -1 && address.indexOf('::', gap + 1) !== -1) return null;

	const before = gap === -1 ? address : address.slice(0, gap);
	const after = gap === -1 ? '' : address.slice(gap + 2);

	const head = parseGroups(before === '' ? [] : before.split(':'));
	const tail = parseGroups(after === '' ? [] : after.split(':'));
	if (head === null || tail === null) return null;

	const total = head.length + tail.length;
	if (gap === -1) {
		if (total !== 8) return null;
	} else if (total > 7) {
		return null;
	}

	const groups = [...head, ...Array<bigint>(8 - total).fill(0n), ...tail];
	let out = 0n;
	for (const group of groups) out = (out << 16n) | group;
	return out;
}

/**
 * An address as `ParsedIp`, or null for anything that is not unambiguously
 * one. An IPv4 address written as IPv6 (`::ffff:1.2.3.4`) comes back as the
 * IPv4 address it is.
 */
export function parseIp(value: string): ParsedIp | null {
	if (!value.includes(':')) {
		const v4 = parseIpv4(value);
		return v4 === null ? null : { bits: 32, value: v4 };
	}

	const v6 = parseIpv6(value);
	if (v6 === null) return null;

	// ::ffff:0:0/96 is an IPv4 address wearing a v6 costume — Node hands these
	// back on dual-stack sockets. Unwrap it, or it would never match a v4 range.
	if (v6 >> 32n === 0xffffn) return { bits: 32, value: v6 & 0xffffffffn };

	return { bits: 128, value: v6 };
}
