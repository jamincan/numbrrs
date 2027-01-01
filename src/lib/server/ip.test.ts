import { describe, expect, it } from 'vitest';
import { parseIp } from './ip.ts';

describe('parseIp', () => {
	it('reads IPv4 and IPv6 addresses, with their width', () => {
		expect(parseIp('203.0.113.9')).toEqual({ bits: 32, value: 0xcb007109n });
		expect(parseIp('2001:db8::1')).toEqual({
			bits: 128,
			value: (0x20010db8n << 96n) | 1n
		});
	});

	it('reads an IPv4 address written as IPv6 as the IPv4 address it is', () => {
		expect(parseIp('::ffff:203.0.113.9')).toEqual(parseIp('203.0.113.9'));
		expect(parseIp('::ffff:cb00:7109')).toEqual(parseIp('203.0.113.9'));
	});

	it('leaves a zone out of the address', () => {
		expect(parseIp('fe80::1%eth0')).toEqual(parseIp('fe80::1'));
	});

	it.each([
		['a leading zero, read as octal by some parsers', '010.0.0.1'],
		['an octet past 255', '256.0.0.1'],
		['three octets', '1.2.3'],
		['two gaps', '2001:db8::1::2'],
		['a dotted quad before the end', '::1.2.3.4:5'],
		['nine groups', '1:2:3:4:5:6:7:8:9'],
		['a group of five digits', '12345::'],
		['a name', 'localhost'],
		['nothing', '']
	])('refuses %s', (_label, value) => {
		expect(parseIp(value)).toBeNull();
	});
});
