import type { LeagueId } from '#lib/leagues.ts';

/**
 * Every key the `sync_state` table holds. The table is a small key-value store
 * shared by unrelated parts of the server, so the families are declared here,
 * together, where a new one can be checked against the rest:
 *
 * - `teams:<league>`: a league's team list (the sync layer, and the admin page).
 * - `roster:<league>:<code>`: one team's roster. Only its failure streak is
 *   used; a roster's freshness lives on the teams table.
 * - `edge:purged:<version>`: this build's pages were purged from the edge. One
 *   row, replaced at each deploy by deleting every key with the prefix — so no
 *   other family may start with it.
 * - `status:write-probe`: the row the status report rewrites to prove the
 *   database takes writes.
 *
 * The column is typed with this, so a key built anywhere else fails to compile.
 */
export type SyncKey =
	| `teams:${LeagueId}`
	| `roster:${LeagueId}:${string}`
	| `${typeof PURGED_BUILD_PREFIX}${string}`
	| typeof WRITE_PROBE_KEY;

/** The key for a league's team list. */
export function teamListKey(league: LeagueId): `teams:${LeagueId}` {
	return `teams:${league}`;
}

/** The key for one team's roster, by league and the team's code. */
export function rosterKey(league: LeagueId, code: string): `roster:${LeagueId}:${string}` {
	return `roster:${league}:${code}`;
}

/** The prefix every purged-build key starts with, and the one it is cleared by. */
export const PURGED_BUILD_PREFIX = 'edge:purged:';

/** The key recording that `version`'s pages have been purged from the edge. */
export function purgedBuildKey(version: string): `${typeof PURGED_BUILD_PREFIX}${string}` {
	return `${PURGED_BUILD_PREFIX}${version}`;
}

/** The one row the status report's write probe rewrites. */
export const WRITE_PROBE_KEY = 'status:write-probe';
