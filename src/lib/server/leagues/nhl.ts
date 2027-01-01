import { z } from 'zod';
import { checkStatus, fetchWithTimeout, readJson } from './http.ts';
import {
	imageUrlSchema,
	parseFeed,
	PLAYER_ID_MAX,
	rosterFailure,
	playerNameSchema,
	positionSchema,
	sweaterNumber,
	TEAM_CODE,
	teamNameSchema
} from './validate.ts';
import type { LeagueAdapter, LeagueTeam, RosterResult } from './types.ts';

const NHL_API_BASE = 'https://api-web.nhle.com/v1';

// Built-in team list, for a cold database whose standings fetch fails or comes
// back empty (it can early in the offseason), so the site still has NHL teams.
// Never written over stored teams: the live list, from the API, also carries
// each team's French name. See `fallbackTeams` in the sync layer.
const ACTIVE_TEAMS = [
	'ANA',
	'BOS',
	'BUF',
	'CAR',
	'CBJ',
	'CGY',
	'CHI',
	'COL',
	'DAL',
	'DET',
	'EDM',
	'FLA',
	'LAK',
	'MIN',
	'MTL',
	'NJD',
	'NSH',
	'NYI',
	'NYR',
	'OTT',
	'PHI',
	'PIT',
	'SEA',
	'SJS',
	'STL',
	'TBL',
	'TOR',
	'UTA',
	'VAN',
	'VGK',
	'WPG',
	'WSH'
] as const;

type TEAM_CODE = (typeof ACTIVE_TEAMS)[number];

const TEAM_NAMES: Record<TEAM_CODE, string> = {
	ANA: 'Anaheim Ducks',
	BOS: 'Boston Bruins',
	BUF: 'Buffalo Sabres',
	CAR: 'Carolina Hurricanes',
	CBJ: 'Columbus Blue Jackets',
	CGY: 'Calgary Flames',
	CHI: 'Chicago Blackhawks',
	COL: 'Colorado Avalanche',
	DAL: 'Dallas Stars',
	DET: 'Detroit Red Wings',
	EDM: 'Edmonton Oilers',
	FLA: 'Florida Panthers',
	LAK: 'Los Angeles Kings',
	MIN: 'Minnesota Wild',
	MTL: 'Montréal Canadiens',
	NJD: 'New Jersey Devils',
	NSH: 'Nashville Predators',
	NYI: 'New York Islanders',
	NYR: 'New York Rangers',
	OTT: 'Ottawa Senators',
	PHI: 'Philadelphia Flyers',
	PIT: 'Pittsburgh Penguins',
	SEA: 'Seattle Kraken',
	SJS: 'San Jose Sharks',
	STL: 'St. Louis Blues',
	TBL: 'Tampa Bay Lightning',
	TOR: 'Toronto Maple Leafs',
	UTA: 'Utah Mammoth',
	VAN: 'Vancouver Canucks',
	VGK: 'Vegas Golden Knights',
	WPG: 'Winnipeg Jets',
	WSH: 'Washington Capitals'
};

// The NHL wraps display strings in a per-language object rather than returning
// a bare string, which is the shape most likely to change under us.
//
// One unusable team fails the whole list rather than dropping out of it: a
// team missing from the list is a team deleted, so there is no such thing as
// skipping a row here. The failure lands on the static list below.
const standingsSchema = z.object({
	standings: z.array(
		z.object({
			// Used as it comes, as a URL segment and in the database id.
			teamAbbrev: z.object({ default: z.string().regex(TEAM_CODE) }),
			teamName: z.object({ default: teamNameSchema, fr: teamNameSchema.optional() }),
			// A constructed URL covers a missing or unusable logo, so it isn't worth
			// failing over.
			teamLogo: imageUrlSchema
		})
	)
});

const playerSchema = z.object({
	id: z.number().int().min(1).max(PLAYER_ID_MAX),
	headshot: imageUrlSchema,
	firstName: z.object({ default: playerNameSchema }),
	lastName: z.object({ default: playerNameSchema }),
	// Only the type is checked here. A number of the wrong type is a changed feed
	// and costs the row; a number no sweater carries just goes unused (see
	// `sweaterNumber`).
	sweaterNumber: z.number().optional(),
	positionCode: positionSchema
});

type NHLPlayer = z.infer<typeof playerSchema>;

/**
 * The position groups have to be arrays — if they aren't, the feed has changed
 * shape and there is nothing to salvage. Individual players are allowed to fail
 * and drop out: one malformed row shouldn't cost a visitor the other
 * twenty-two. Dropped rows are counted and logged, so quiet shrinkage still
 * leaves a trace.
 */
const rosterSchema = z.object({
	forwards: z.array(playerSchema.nullable().catch(null)),
	defensemen: z.array(playerSchema.nullable().catch(null)),
	goalies: z.array(playerSchema.nullable().catch(null))
});

async function fetchRoster(team: LeagueTeam): Promise<RosterResult> {
	// Fetching and parsing fail in different ways, and `rosterFailure` tells
	// them apart: a shape mismatch is not a blip and must not be retried into the
	// same answer twice. This function's contract is that it never throws.
	let data: z.infer<typeof rosterSchema>;
	try {
		const res = await fetchWithTimeout(`${NHL_API_BASE}/roster/${team.code}/current`);
		checkStatus(res, `NHL roster/${team.code}`);
		data = parseFeed(rosterSchema, await readJson(res), `NHL roster ${team.code}`);
	} catch (err) {
		const failure = rosterFailure(err);
		console.error(`NHL roster ${team.code} (${failure.reason}): ${failure.detail}`);
		return failure;
	}

	const rows = [...data.defensemen, ...data.forwards, ...data.goalies];
	const players = rows.filter((p): p is NHLPlayer => p !== null);
	if (players.length < rows.length) {
		console.warn(
			`NHL roster ${team.code}: skipped ${rows.length - players.length} unreadable entries`
		);
	}

	return {
		ok: true,
		players: players.map((p) => ({
			id: p.id,
			firstName: p.firstName.default,
			lastName: p.lastName.default,
			sweaterNumber: sweaterNumber(p.sweaterNumber),
			positionCode: p.positionCode,
			headshotUrl: p.headshot
		}))
	};
}

const logoUrl = (code: string) => `https://assets.nhle.com/logos/nhl/svg/${code}_light.svg`;

/**
 * The current teams, from the standings — the NHL has no plain "list of teams"
 * endpoint, but the standings cover exactly the active franchises and carry
 * each team's French name. Sorted by code so the home grid doesn't reshuffle
 * with the day's results.
 */
async function fetchTeams(): Promise<LeagueTeam[]> {
	const res = await fetchWithTimeout(`${NHL_API_BASE}/standings/now`);
	checkStatus(res, 'NHL standings');
	// A schema change throws with a message naming the field that moved, rather
	// than a TypeError from three lines further on.
	const data = parseFeed(standingsSchema, await readJson(res), 'NHL standings');
	const teams = data.standings.map((t) => ({
		code: t.teamAbbrev.default,
		name: t.teamName.default,
		nameFr: t.teamName.fr,
		logoUrl: t.teamLogo || logoUrl(t.teamAbbrev.default)
	}));
	// Empty early in the offseason. Thrown like any failure: the sync layer keeps
	// the stored teams, or uses the built-in list on a cold database.
	if (teams.length === 0) throw new Error('standings returned no teams');
	return teams.sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * The 32 franchises, for a cold database whose first standings fetch fails.
 * No French names and no live logos, which is why the sync layer never writes
 * this over stored teams.
 */
function fallbackTeams(): LeagueTeam[] {
	return ACTIVE_TEAMS.map((code) => ({
		code,
		name: TEAM_NAMES[code] || code,
		logoUrl: logoUrl(code)
	}));
}

export const nhlAdapter: LeagueAdapter = {
	id: 'nhl',
	fetchTeams,
	fallbackTeams,
	fetchRoster
};
