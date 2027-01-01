import { teamDbId, type LeagueId } from '#lib/leagues.ts';
import { getDb } from '#lib/server/db/index.ts';
import { players, teams } from '#lib/server/db/schema.ts';
import type { LeaguePlayer } from '#lib/server/leagues/types.ts';

/**
 * Rows for tests to stand on, in the database `initDb` opened. Only tests
 * import this; nothing in the app does, so it is never bundled.
 */

/**
 * Store a team, with `players` placeholder players on its roster, and return
 * its database id. Everything not given is a placeholder no test reads.
 */
export function seedTeam(
	league: LeagueId,
	code: string,
	rosterSyncedAt: number | null = null,
	{ players: count = 0 }: { players?: number } = {}
): string {
	const id = teamDbId(league, code);
	getDb()
		.insert(teams)
		.values({
			id,
			league,
			name: `${code} Team`,
			abbreviation: code,
			logoUrl: `https://example.com/${code}.svg`,
			rosterSyncedAt
		})
		.run();
	for (let i = 0; i < count; i++) {
		seedPlayer(id, league, getDb().select().from(players).all().length + 1);
	}
	return id;
}

/** Store a player on a team's roster, with whatever of its details a test cares about. */
export function seedPlayer(
	teamId: string,
	league: LeagueId,
	id: number,
	details: Partial<LeaguePlayer> = {}
): void {
	getDb()
		.insert(players)
		.values({
			league,
			id,
			teamId,
			firstName: details.firstName ?? 'First',
			lastName: details.lastName ?? 'Last',
			sweaterNumber: details.sweaterNumber ?? null,
			positionCode: details.positionCode ?? 'C',
			headshotUrl: details.headshotUrl ?? ''
		})
		.run();
}
