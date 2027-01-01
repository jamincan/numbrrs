import { describe, expect, it } from 'vitest';
import { shareText, type ShareResult } from './share.ts';

const result = (overrides: Partial<ShareResult> = {}): ShareResult => ({
	team: 'Toronto Maple Leafs',
	level: 'Easy',
	medal: null,
	found: 2,
	total: 3,
	scorecard: [
		{ sweaterNumber: 8, hit: false },
		{ sweaterNumber: 34, hit: true },
		{ sweaterNumber: 91, hit: true }
	],
	url: 'https://numbrrs.app/game/nhl/tor',
	...overrides
});

describe('shareText', () => {
	it('gives the team, the level, the score, each number and the link', () => {
		expect(shareText(result())).toBe(
			[
				'Numbrrs · Toronto Maple Leafs · Easy',
				'2/3',
				'🟥 8 🟩 34 🟩 91',
				'https://numbrrs.app/game/nhl/tor'
			].join('\n')
		);
	});

	it('adds the medal to the heading when the run earned one', () => {
		const text = shareText(result({ medal: 'silver', level: 'Medium', found: 3 }));

		expect(text.split('\n')[0]).toBe('Numbrrs · Toronto Maple Leafs · Medium 🥈');
	});

	it('breaks a long roster into lines of thirteen numbers', () => {
		const scorecard = Array.from({ length: 27 }, (_, i) => ({ sweaterNumber: i + 1, hit: true }));
		const lines = shareText(result({ scorecard, found: 27, total: 27 })).split('\n');

		expect(lines.slice(2, -1).map((line) => line.split('🟩').length - 1)).toEqual([13, 13, 1]);
	});
});
