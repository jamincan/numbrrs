import { describe, expect, it } from 'vitest';
import { messageOf, stackOf } from './errors.ts';

describe('messageOf', () => {
	it("gives an Error's message, or its name when the message is empty", () => {
		expect(messageOf(new TypeError('x is undefined'))).toBe('x is undefined');
		expect(messageOf(new RangeError())).toBe('RangeError');
	});

	it('gives anything else as text', () => {
		expect(messageOf('plain string')).toBe('plain string');
		expect(messageOf(null)).toBe('null');
		expect(messageOf(42)).toBe('42');
	});

	it('survives a value that cannot be turned into text', () => {
		const hostile = {
			toString() {
				throw new Error('no');
			}
		};
		expect(messageOf(hostile)).toBe('unprintable value');
		expect(messageOf(Object.create(null))).toBe('unprintable value');
	});
});

describe('stackOf', () => {
	it("gives an Error's stack, and null for anything else", () => {
		const err = new Error('boom');
		expect(stackOf(err)).toBe(err.stack);
		expect(stackOf('boom')).toBeNull();
		expect(stackOf({ stack: 'forged' })).toBeNull();
	});
});
