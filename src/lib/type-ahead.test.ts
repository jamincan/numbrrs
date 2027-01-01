import { describe, expect, it } from 'vitest';
import { fold, spellsName, typeAheadMatch } from '#lib/type-ahead.ts';

const names = [
	['Matthew', 'Knies'],
	['Mitch', 'Marner'],
	['William', 'Nylander'],
	['Élie', 'Ouellet'],
	['Morgan', 'Rielly']
];

describe('fold', () => {
	it('drops case and accents', () => {
		expect(fold('Élie')).toBe('elie');
		expect(fold('Phœnix')).toBe('phœnix');
	});
});

describe('spellsName', () => {
	const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({
		key: k,
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		...mods
	});

	it('takes letters and the marks names are spelled with', () => {
		for (const k of ['a', 'Z', 'é', "'", '’', '-', '.']) expect(spellsName(key(k))).toBe(true);
	});

	it('leaves a space to press the button, and other keys to the browser', () => {
		for (const k of [' ', 'Enter', 'Tab', 'ArrowDown', '1']) expect(spellsName(key(k))).toBe(false);
		expect(spellsName(key('f', { ctrlKey: true }))).toBe(false);
		expect(spellsName(key('f', { metaKey: true }))).toBe(false);
		expect(spellsName(key('f', { altKey: true }))).toBe(false);
	});
});

describe('typeAheadMatch', () => {
	it('finds a first name or a last name', () => {
		expect(typeAheadMatch(names, 'wi', -1)).toBe(2);
		expect(typeAheadMatch(names, 'ny', -1)).toBe(2);
	});

	it('ignores case and accents', () => {
		expect(typeAheadMatch(names, 'EL', -1)).toBe(3);
	});

	it('keeps focus where it is while more of its name is typed', () => {
		// "m" went to Matthew; "ma" still fits him, and Marner comes after.
		expect(typeAheadMatch(names, 'ma', 0)).toBe(0);
		expect(typeAheadMatch(names, 'mar', 0)).toBe(1);
	});

	it('steps through the answers for a letter pressed again, and wraps', () => {
		expect(typeAheadMatch(names, 'm', -1)).toBe(0);
		expect(typeAheadMatch(names, 'mm', 0)).toBe(1);
		expect(typeAheadMatch(names, 'mmm', 1)).toBe(4);
		expect(typeAheadMatch(names, 'mmmm', 4)).toBe(0);
	});

	it('finds nothing for letters no answer starts with', () => {
		expect(typeAheadMatch(names, 'zq', -1)).toBe(-1);
		expect(typeAheadMatch([], 'a', -1)).toBe(-1);
		expect(typeAheadMatch(names, '', -1)).toBe(-1);
	});
});
