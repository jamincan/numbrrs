import { describe, expect, it } from 'vitest';
import {
	byPlace,
	FRENCH_NAMES,
	teamName,
	teamPlace,
	type TeamNameSource
} from '#lib/team-names.ts';

const team = (league: string, abbreviation: string, name: string, nameFr?: string) => ({
	league,
	abbreviation,
	name,
	nameFr: nameFr ?? null
});

describe('teamPlace', () => {
	// The tiles on the home page are sorted by this, so a curated name that
	// doesn't take the usual form would sort by its nickname, among the places.
	it.each(Object.entries(FRENCH_NAMES))('reads the place out of %s: %s', (id, name) => {
		const [league = '', abbreviation = ''] = id.split(':');
		const place = teamPlace('fr', team(league, abbreviation, 'English name'));
		expect(place).not.toBe(name);
		expect(name.endsWith(place)).toBe(true);
		// What comes before the place is a nickname and a linking word, not a
		// place cut short: "Hurricanes de la Caroline" is in "Caroline".
		expect(place).not.toMatch(/^(la|le|l['’])\b/i);
	});

	it('takes the longer linking words whole', () => {
		expect(teamPlace('fr', team('nhl', 'CAR', ''))).toBe('Caroline');
		expect(teamPlace('fr', team('nhl', 'UTA', ''))).toBe('Utah');
		expect(teamPlace('fr', team('nhl', 'OTT', ''))).toBe('Ottawa');
		expect(teamPlace('fr', team('nhl', 'COL', ''))).toBe('Colorado');
	});

	it('reads a name from the feed, curly apostrophe and all', () => {
		expect(teamPlace('fr', team('nhl', 'ANA', 'Anaheim Ducks', 'Ducks d’Anaheim'))).toBe('Anaheim');
	});

	it('uses a French name with no linking word whole', () => {
		expect(teamPlace('fr', team('xyz', 'ABC', 'Somewhere Else'))).toBe('Somewhere Else');
	});

	it('is the name itself in English, which starts with the place', () => {
		expect(teamPlace('en', team('nhl', 'MTL', 'Montréal Canadiens'))).toBe('Montréal Canadiens');
	});
});

describe('byPlace', () => {
	const nhl: TeamNameSource[] = [
		team('nhl', 'NYR', 'New York Rangers'),
		team('nhl', 'CBJ', 'Columbus Blue Jackets'),
		team('nhl', 'CGY', 'Calgary Flames'),
		team('nhl', 'NYI', 'New York Islanders'),
		team('nhl', 'CAR', 'Carolina Hurricanes'),
		team('nhl', 'NJD', 'New Jersey Devils'),
		team('nhl', 'NSH', 'Nashville Predators')
	];

	it('orders French names by place, as NHL.com does, not by nickname', () => {
		expect(nhl.toSorted(byPlace('fr')).map((t) => teamName('fr', t))).toEqual([
			'Flames de Calgary',
			'Hurricanes de la Caroline',
			'Blue Jackets de Columbus',
			'Predators de Nashville',
			'Devils du New Jersey',
			'Islanders de New York',
			'Rangers de New York'
		]);
	});

	it('orders English names by place too', () => {
		expect(nhl.toSorted(byPlace('en')).map((t) => t.name)).toEqual([
			'Calgary Flames',
			'Carolina Hurricanes',
			'Columbus Blue Jackets',
			'Nashville Predators',
			'New Jersey Devils',
			'New York Islanders',
			'New York Rangers'
		]);
	});

	// By character code É comes after every unaccented letter, so Érié would
	// follow Flint; sorted as French words, it is with the Es.
	it('sorts an accented place with its letter', () => {
		const ohl = [team('ohl', 'FLNT', 'Flint Firebirds'), team('ohl', 'ER', 'Erie Otters')];
		expect(ohl.toSorted(byPlace('fr')).map((t) => teamPlace('fr', t))).toEqual(['Érié', 'Flint']);
	});
});
