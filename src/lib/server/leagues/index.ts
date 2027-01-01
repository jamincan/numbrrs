import { getDb, type Player } from '#lib/server/db/index.ts';
import { teams, players, syncState } from '#lib/server/db/schema.ts';
import { and, count, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { reportError, type SyncScope } from '#lib/server/alerts.ts';
import { rosterKey, teamListKey, type SyncKey } from '#lib/server/db/sync-keys.ts';
import { queuePurge } from '#lib/server/edge-purge.ts';
import { HOME_TAG, teamTag } from '#lib/edge-cache.ts';
import { LEAGUE_IDS, teamDbId, type LeagueId } from '#lib/leagues.ts';
import { rosterOrder } from '#lib/game.ts';
import { nhlAdapter } from './nhl.ts';
import { pwhlAdapter } from './pwhl.ts';
import { ohlAdapter, qmjhlAdapter, whlAdapter } from './chl.ts';
import { PERMANENT_FAILURE_COUNT, inBackoff, type FailureState } from './backoff.ts';
import type { LeagueAdapter, LeaguePlayer, LeagueTeam } from './types.ts';
import { messageOf, stackOf } from '#lib/errors.ts';

/**
 * Keyed by league rather than listed, so a league added to `LEAGUES` without
 * an adapter here fails to compile.
 */
const ADAPTERS_BY_ID: Record<LeagueId, LeagueAdapter> = {
	nhl: nhlAdapter,
	pwhl: pwhlAdapter,
	whl: whlAdapter,
	ohl: ohlAdapter,
	qmjhl: qmjhlAdapter
};
/** In `LEAGUES` order, which is the order a full sync and the sweep walk them in. */
const ADAPTERS = LEAGUE_IDS.map((id) => ADAPTERS_BY_ID[id]);

/**
 * How long a roster and a list of teams stay fresh. Each is fetched on its
 * own — a roster when someone opens that team, a list when someone opens the
 * home page, and either by the hourly sweep once it is past its TTL.
 * Freshness lives in the database, so a restart doesn't re-fetch everything.
 *
 * `ROSTER_TTL` is the middle of a spread: see `rosterTtl`.
 */
export const ROSTER_TTL = 12 * 60 * 60 * 1000;
const TEAM_LIST_TTL = 24 * 60 * 60 * 1000;

/**
 * How far either side of `ROSTER_TTL` a team's roster may fall due. Teams
 * synced together (after a deploy, a full sync, or a cold start) would
 * otherwise all fall due at the same sweep, every twelve hours, for good. With
 * an hourly sweep, the spread sends each one to the sweep twelve or thirteen
 * hours on, so a group drifts apart instead of arriving together.
 */
export const ROSTER_TTL_SPREAD = 30 * 60 * 1000;

/**
 * How long this team's roster stays fresh after this sync: somewhere in
 * `ROSTER_TTL` ± `ROSTER_TTL_SPREAD`. Worked out from the team and the time
 * it synced rather than drawn at random, so every caller of `isRosterStale`
 * gets the same answer for the same sync, and the next sync gets a new one.
 */
export function rosterTtl(id: string, syncedAt: number): number {
	// FNV-1a: small, and spreads neighbouring inputs well enough for this.
	let hash = 0x811c9dc5;
	for (const char of `${id}@${syncedAt}`) {
		hash ^= char.charCodeAt(0);
		hash = Math.imul(hash, 0x01000193);
	}
	const unit = (hash >>> 0) / 2 ** 32;
	return ROSTER_TTL + Math.round((unit * 2 - 1) * ROSTER_TTL_SPREAD);
}

/**
 * Longest a page load waits on data it can't render without. Past this it
 * renders what's in the database (possibly nothing, which the UI handles) and
 * lets the sync finish in the background.
 */
const BLOCKING_TIMEOUT = 8000;

/** Delay between roster requests during a full sync or sweep, to stay polite. */
const FULL_SYNC_DELAY = 400;

/**
 * How often the background sweep looks for stale data, and how long after boot
 * it first does. Hourly against a roster TTL of at most 12½ hours means no
 * roster is ever more than ~13½ hours old, visited or not. The initial delay keeps a fresh
 * deploy from opening with a hundred upstream requests while it is still
 * answering its first health checks.
 */
const SWEEP_INTERVAL = 60 * 60 * 1000;
const SWEEP_INITIAL_DELAY = 60 * 1000;

/**
 * Backoff before retrying a transient roster failure, and the most a league's
 * Retry-After can stretch it. An upstream asking for an hour would otherwise
 * hold the in-flight slot that whole time, and a sweep or full sync behind it
 * — better to give up and let the next visit try again.
 */
const RETRY_DELAY = 1000;
const MAX_RETRY_DELAY = 15_000;

/**
 * Longest a league's rate limit pauses it. A Retry-After asks for the whole
 * API to be left alone, not one team's page, so it holds every roster request
 * to that league; an hour bounds what a mistaken header can cost.
 */
const MAX_LEAGUE_PAUSE = 60 * 60 * 1000;

/**
 * Consecutive roster failures after which a sweep or full sync leaves a league
 * for the rest of its walk. A league that is down fails every team the same
 * way, and walking all of them costs the upstream a request or two per team,
 * and the walk up to twenty seconds per team if the feed hangs, to learn
 * nothing the first three didn't say.
 */
const LEAGUE_FAILURE_LIMIT = 3;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * When each league's rate limit lifts, from the last Retry-After it sent. In
 * memory: a restart forgets it, which costs at most one more refused request.
 */
const leaguePausedUntil = new Map<LeagueId, number>();

function leaguePaused(league: LeagueId): boolean {
	return (leaguePausedUntil.get(league) ?? 0) > Date.now();
}

function pauseLeague(league: LeagueId, ms: number): void {
	leaguePausedUntil.set(league, Date.now() + Math.min(ms, MAX_LEAGUE_PAUSE));
}

/** Lift every league's rate-limit pause. For tests, which share this module. */
export function resetLeaguePauses(): void {
	leaguePausedUntil.clear();
}

// Work in progress, keyed so concurrent callers join a running sync instead of
// starting a second one. Jobs never reject; failures are logged and leave the
// existing data alone.
const inFlight = new Map<string, Promise<void>>();

/**
 * The alert scope for a sync of one kind in one league. Sync keys are per team
 * (`roster:nhl:TOR`); alerts are per league, because when an upstream goes
 * down every one of its teams fails the same way, and 101 separate alerts is a
 * worse signal than one that says it happened 101 times.
 */
function syncScope(kind: 'teams' | 'roster', league: LeagueId): SyncScope {
	return `sync:${kind}:${league}`;
}

/**
 * Run a sync unless one under the same key is already running, in which case
 * join it. A throw is reported under `scope`.
 */
export function once(key: SyncKey, scope: SyncScope, run: () => Promise<void>): Promise<void> {
	const existing = inFlight.get(key);
	if (existing) return existing;

	const job = run()
		.catch((err: unknown) => {
			// Discarding the fingerprint reportError hands back: nothing here has a
			// visitor to show it to, and the sync failure is already on the
			// dashboard under it.
			reportError({
				source: 'sync',
				message: `Sync failed: ${messageOf(err)}`,
				stack: stackOf(err) ?? `key: ${key}`,
				route: scope,
				error: err
			});
		})
		.finally(() => inFlight.delete(key));
	inFlight.set(key, job);
	return job;
}

/** Refresh a league's team list, or join the refresh already running. */
function syncTeamListOnce(adapter: LeagueAdapter): Promise<void> {
	return once(teamListKey(adapter.id), syncScope('teams', adapter.id), () => syncTeamList(adapter));
}

/** Refresh a team's roster, or join the refresh already running. */
function syncRosterOnce(adapter: LeagueAdapter, team: LeagueTeam): Promise<void> {
	return once(rosterKey(adapter.id, team.code), syncScope('roster', adapter.id), () =>
		syncRoster(adapter, team)
	);
}

export function withTimeout(work: Promise<void>, ms: number): Promise<void> {
	return Promise.race([work, sleep(ms).then(() => {})]);
}

/** Whether a key is still inside the backoff window from its last failure. */
function backingOff(state: FailureState | undefined): boolean {
	return inBackoff(state, Date.now());
}

/** Record a success: refresh the timestamp and forget any failure streak. */
function markSynced(key: SyncKey) {
	const db = getDb();
	const syncedAt = Date.now();
	db.insert(syncState)
		.values({ key, syncedAt, failedAt: null, failureCount: 0 })
		.onConflictDoUpdate({
			target: syncState.key,
			set: { syncedAt, failedAt: null, failureCount: 0 }
		})
		.run();
}

/**
 * Record a failure, extending the streak. `syncedAt` is 0 for a key that has
 * never succeeded — see the schema comment; nothing reads it as a real time.
 *
 * A `permanent` failure is one asking again won't fix soon, and goes straight
 * to the longest wait (see `PERMANENT_FAILURE_COUNT`).
 */
function markFailed(key: SyncKey, permanent = false) {
	const db = getDb();
	const now = Date.now();
	const floor = permanent ? PERMANENT_FAILURE_COUNT : 1;
	db.insert(syncState)
		.values({ key, syncedAt: 0, failedAt: now, failureCount: floor })
		.onConflictDoUpdate({
			target: syncState.key,
			set: { failedAt: now, failureCount: sql`max(${syncState.failureCount} + 1, ${floor})` }
		})
		.run();
}

/**
 * Clear a failure streak without touching `syncedAt` — for rosters, whose
 * freshness is recorded on the teams table instead. A no-op when the key has
 * never failed, which is the common case.
 */
function clearFailure(key: SyncKey) {
	getDb()
		.update(syncState)
		.set({ failedAt: null, failureCount: 0 })
		.where(eq(syncState.key, key))
		.run();
}

function failureState(key: SyncKey): FailureState | undefined {
	return getDb().select().from(syncState).where(eq(syncState.key, key)).get();
}

/**
 * Run a sync's database write, recording a failure against `key` if it throws.
 * The upstream fetch has already succeeded by this point, so without this a
 * write that keeps failing leaves no backoff behind it, and every visit fetches
 * from the league again only to fail the same way. The error still propagates:
 * `once()` is what reports it.
 */
function writeOrMarkFailed(key: SyncKey, write: () => void): void {
	try {
		write();
	} catch (err) {
		try {
			markFailed(key);
		} catch {
			// If the database won't take this either, the original error is still
			// the one worth reporting.
		}
		throw err;
	}
}

export function isFresh(syncedAt: number | null | undefined, ttl: number): boolean {
	return syncedAt != null && syncedAt > Date.now() - ttl;
}

/** The edge cache tag of the team stored under `dbId` (`<league>:<code>`). */
function tagOfTeam(dbId: string): string {
	const colon = dbId.indexOf(':');
	return teamTag(dbId.slice(0, colon), dbId.slice(colon + 1));
}

/**
 * Take what a sync changed out of the edge cache. The home page goes every
 * time: it shows every league's teams and carries every roster in compressed
 * form, so no change to either leaves it as it was.
 */
function purgeChanged(teamIds: Iterable<string>): void {
	queuePurge([HOME_TAG, ...[...teamIds].map(tagOfTeam)]);
}

/**
 * The teams whose page writing this list would change: those it renames or
 * gives a new logo, and those it removes, whose stored page must turn into a
 * 404. Empty when the list is what is already stored, which is most syncs.
 * A team the list adds has no stored page to replace, but it does change the
 * home page, hence the flag.
 */
function teamListChanges(
	league: LeagueId,
	leagueTeams: LeagueTeam[]
): { changed: string[]; added: boolean } {
	const stored = new Map(
		getDb()
			.select()
			.from(teams)
			.where(eq(teams.league, league))
			.all()
			.map((row) => [row.id, row])
	);
	const changed = new Set<string>();
	let added = false;
	const listed = new Set<string>();
	for (const team of leagueTeams) {
		const id = teamDbId(league, team.code);
		listed.add(id);
		const row = stored.get(id);
		if (!row) added = true;
		else if (
			row.name !== team.name ||
			row.nameFr !== (team.nameFr ?? null) ||
			row.logoUrl !== team.logoUrl
		) {
			changed.add(id);
		}
	}
	for (const id of stored.keys()) if (!listed.has(id)) changed.add(id);
	return { changed: [...changed], added };
}

/**
 * The teams whose page writing this roster would change. The team itself, if
 * the roster differs from the stored one in anything a page shows. And any
 * team a player on it is still stored under: the write moves them here (see
 * the upsert in `syncRoster`), which takes them off that team's page too.
 * Empty when nothing would change, which is most syncs: a roster refreshes
 * every twelve hours and changes far less often.
 */
function rosterChanges(league: LeagueId, dbId: string, roster: LeaguePlayer[]): string[] {
	const db = getDb();
	const stored = new Map(
		db
			.select()
			.from(players)
			.where(eq(players.teamId, dbId))
			.all()
			.map((row) => [row.id, row])
	);
	const changed = new Set<string>();

	const same =
		stored.size === roster.length &&
		roster.every((p) => {
			const row = stored.get(p.id);
			return (
				row !== undefined &&
				row.firstName === p.firstName &&
				row.lastName === p.lastName &&
				row.sweaterNumber === p.sweaterNumber &&
				row.positionCode === p.positionCode &&
				row.headshotUrl === p.headshotUrl
			);
		});
	if (!same) changed.add(dbId);

	const ids = roster.map((p) => p.id);
	if (ids.length > 0) {
		const elsewhere = db
			.selectDistinct({ teamId: players.teamId })
			.from(players)
			.where(and(eq(players.league, league), inArray(players.id, ids), ne(players.teamId, dbId)))
			.all();
		for (const { teamId } of elsewhere) changed.add(teamId);
	}
	return [...changed];
}

function storedTeamCount(league: LeagueId): number {
	return getDb().select({ n: count() }).from(teams).where(eq(teams.league, league)).get()?.n ?? 0;
}

/** Refresh a league's teams: names, logos, and which teams still exist. */
export async function syncTeamList(adapter: LeagueAdapter): Promise<void> {
	let leagueTeams: LeagueTeam[];
	try {
		leagueTeams = await adapter.fetchTeams();
	} catch (err) {
		// A league with a built-in list falls back to it only when nothing is
		// stored, so a cold database still gets the league's teams. Over stored
		// teams it would be a downgrade: the built-in list has no French names and
		// can't know about a relocation, and writing it would replace the live
		// data with it, purge every page that changed, and mark it fresh for a day.
		const fallback = adapter.fallbackTeams?.();
		if (!fallback || storedTeamCount(adapter.id) > 0) {
			markFailed(teamListKey(adapter.id));
			reportError({
				source: 'sync',
				message: `Failed to fetch ${adapter.id} team list; keeping existing teams`,
				stack: stackOf(err) ?? messageOf(err),
				route: syncScope('teams', adapter.id),
				error: err
			});
			return;
		}
		// The cause travels in the stack, so every cause folds into one alert.
		reportError({
			source: 'sync',
			message: `${adapter.id} team list unavailable; using the built-in list`,
			stack: stackOf(err) ?? messageOf(err),
			route: syncScope('teams', adapter.id),
			error: err
		});
		leagueTeams = fallback;
	}
	if (leagueTeams.length === 0) {
		// Don't wipe the league over a flaky/empty response.
		markFailed(teamListKey(adapter.id));
		reportError({
			source: 'sync',
			message: `${adapter.id} returned no teams; skipping sync`,
			route: syncScope('teams', adapter.id)
		});
		return;
	}

	const activeIds = leagueTeams.map((t) => teamDbId(adapter.id, t.code));

	// A list that would cost the league more than half its teams is refused the
	// same way: it is far likelier a partial response than a real contraction,
	// and trusting it deletes the missing teams and their players, then marks
	// the result fresh for a day while their pages 404.
	//
	// "More than half" so that a real contraction still goes through, even in an
	// eight-team league, and a first sync is never held up: with nothing stored
	// there is nothing to lose. The NHL's static fallback is always the whole
	// league, so it passes; a partial live list is what gets stopped here.
	// Distinct codes are counted, so a list can't make up its length by
	// repeating a team.
	//
	// Nothing lifts a refusal on its own. If a league really did lose most of
	// its teams at once, their rows have to be removed by hand.
	//
	// Rosters have no equivalent on purpose: one legitimately shrinks by more
	// than half when training camp ends.
	const stored = storedTeamCount(adapter.id);
	const listed = new Set(activeIds).size;
	if (listed * 2 < stored) {
		markFailed(teamListKey(adapter.id));
		// The counts go in the stack, not the message: the message is part of the
		// fingerprint, and a list that comes back a different length each time
		// would otherwise raise a new alert each time.
		reportError({
			source: 'sync',
			message: `${adapter.id} team list lost more than half its teams; keeping existing teams`,
			stack: `stored teams: ${stored}\nlisted teams: ${listed} (${leagueTeams.map((t) => t.code).join(', ')})`,
			route: syncScope('teams', adapter.id)
		});
		return;
	}

	// Measured before the write, which is what erases the difference.
	const listChanges = teamListChanges(adapter.id, leagueTeams);

	writeOrMarkFailed(teamListKey(adapter.id), () =>
		getDb().transaction((tx) => {
			for (const team of leagueTeams) {
				tx.insert(teams)
					.values({
						id: teamDbId(adapter.id, team.code),
						league: adapter.id,
						name: team.name,
						nameFr: team.nameFr ?? null,
						abbreviation: team.code,
						logoUrl: team.logoUrl
					})
					.onConflictDoUpdate({
						target: teams.id,
						set: { name: team.name, nameFr: team.nameFr ?? null, logoUrl: team.logoUrl }
					})
					.run();
			}

			// Remove teams (relocations, contractions) no longer reported by the
			// league. This is the only place teams are deleted — a single failed
			// roster request is far likelier to be a blip than a real removal.
			tx.delete(players)
				.where(and(eq(players.league, adapter.id), notInArray(players.teamId, activeIds)))
				.run();
			tx.delete(teams)
				.where(and(eq(teams.league, adapter.id), notInArray(teams.id, activeIds)))
				.run();
		})
	);

	markSynced(teamListKey(adapter.id));

	if (listChanges.added || listChanges.changed.length > 0) purgeChanged(listChanges.changed);
}

/** Refresh one team's roster. */
export async function syncRoster(adapter: LeagueAdapter, team: LeagueTeam): Promise<void> {
	const dbId = teamDbId(adapter.id, team.code);
	const key = rosterKey(adapter.id, team.code);

	let result = await adapter.fetchRoster(team);
	// Worth one more attempt, after the league's own retry delay when it gave
	// one, unless that delay is longer than is worth holding the sync for.
	if (
		!result.ok &&
		result.reason === 'transient' &&
		(result.retryAfter ?? RETRY_DELAY) <= MAX_RETRY_DELAY
	) {
		await sleep(result.retryAfter ?? RETRY_DELAY);
		result = await adapter.fetchRoster(team);
	}
	// A rate limit is the league's, not this team's: every roster request to it
	// waits until it lifts (see `leaguePaused`).
	if (!result.ok && result.reason === 'transient' && result.retryAfter !== undefined) {
		pauseLeague(adapter.id, result.retryAfter);
	}
	// An empty roster is a failure too, the same way syncTeamList treats an empty
	// team list. A real team always has players, and the likelier cause is a feed
	// that hasn't been filled in yet: new HockeyTech seasons open with only
	// coaching staff listed. Trusting it would delete the whole team and then
	// mark the empty result fresh for 12 hours.
	const reason = !result.ok ? result.reason : result.players.length === 0 ? 'empty' : null;
	if (!result.ok || reason) {
		// Backoff is per team, not per league: one team's roster 404ing shouldn't
		// stop the other hundred from refreshing. Only a blip climbs from the
		// short delays; asking again soon won't change a missing team, a feed
		// in another shape, or a roster the league hasn't filled in.
		markFailed(key, reason !== 'transient');
		// Alerts, though, are scoped to the league — when an upstream goes down
		// every one of its teams fails the same way, and an outage reads better as
		// one problem with a high count than as a hundred separate ones.
		//
		// The message and route are what the alert is fingerprinted on, so they
		// carry only the league and the kind of failure. Which team, and what the
		// adapter saw, go in the stack: they are what a reader needs, and putting
		// them in the message would split one outage into an alert per team.
		const detail = !result.ok ? result.detail : undefined;
		reportError({
			source: 'sync',
			message: `Roster sync failed for ${adapter.id} (${reason}); keeping existing players`,
			stack: detail ? `team: ${dbId}\n${detail}` : `team: ${dbId}`,
			route: syncScope('roster', adapter.id)
		});
		return;
	}

	const rosterPlayers = result.players;
	const rosterIds = rosterPlayers.map((p) => p.id);
	// Measured before the write, which is what erases the difference.
	const changedTeams = rosterChanges(adapter.id, dbId, rosterPlayers);

	// Most syncs find the roster as it was. Every row already matches then (a
	// player stored under another team would have counted as a change), so only
	// the time it was checked needs writing.
	if (changedTeams.length === 0) {
		writeOrMarkFailed(key, () =>
			getDb().update(teams).set({ rosterSyncedAt: Date.now() }).where(eq(teams.id, dbId)).run()
		);
		clearFailure(key);
		return;
	}

	writeOrMarkFailed(key, () =>
		getDb().transaction((tx) => {
			for (const p of rosterPlayers) {
				// Players without a sweater number are still stored (with a null
				// number); the game treats them as already-identified.
				tx.insert(players)
					.values({
						league: adapter.id,
						id: p.id,
						teamId: dbId,
						firstName: p.firstName,
						lastName: p.lastName,
						sweaterNumber: p.sweaterNumber,
						positionCode: p.positionCode,
						headshotUrl: p.headshotUrl
					})
					.onConflictDoUpdate({
						target: [players.league, players.id],
						set: {
							teamId: dbId,
							firstName: p.firstName,
							lastName: p.lastName,
							sweaterNumber: p.sweaterNumber,
							positionCode: p.positionCode,
							headshotUrl: p.headshotUrl
						}
					})
					.run();
			}

			// Remove players who are no longer on this team's roster (trades, waivers,
			// call-ups/downs). Scoped to teamId so a player who moved to another team
			// isn't deleted here — their new team's sync owns them.
			tx.delete(players)
				.where(
					rosterIds.length > 0
						? and(eq(players.teamId, dbId), notInArray(players.id, rosterIds))
						: eq(players.teamId, dbId)
				)
				.run();

			tx.update(teams).set({ rosterSyncedAt: Date.now() }).where(eq(teams.id, dbId)).run();
		})
	);

	// Outside the transaction: the roster is what mattered, and a failed bit of
	// bookkeeping shouldn't roll back a successful sync.
	clearFailure(key);

	if (changedTeams.length > 0) purgeChanged(changedTeams);
}

function teamRow(dbId: string) {
	return getDb().select().from(teams).where(eq(teams.id, dbId)).get();
}

function toLeagueTeam(row: NonNullable<ReturnType<typeof teamRow>>): LeagueTeam {
	return {
		code: row.abbreviation,
		name: row.name,
		nameFr: row.nameFr ?? undefined,
		logoUrl: row.logoUrl
	};
}

/**
 * Make sure every league has a list of teams to show. Leagues that already have
 * teams refresh in the background; only a league with nothing to render is
 * waited on.
 */
export async function ensureTeams(): Promise<void> {
	const db = getDb();
	const known = new Set(
		db
			.select({ league: teams.league })
			.from(teams)
			.all()
			.map((t) => t.league)
	);
	const state = new Map(
		db
			.select()
			.from(syncState)
			.all()
			.map((s) => [s.key, s])
	);

	const blocking: Promise<void>[] = [];
	for (const adapter of ADAPTERS) {
		const key = teamListKey(adapter.id);
		if (isFresh(state.get(key)?.syncedAt, TEAM_LIST_TTL)) continue;
		// A league that just failed is left alone until its backoff expires. This
		// is also what stops a cold database plus a failing upstream from making
		// every home-page request wait the full blocking timeout: no job is
		// started, so there is nothing to block on.
		if (backingOff(state.get(key))) continue;

		const job = syncTeamListOnce(adapter);
		if (!known.has(adapter.id)) blocking.push(job);
	}

	if (blocking.length > 0)
		await withTimeout(
			Promise.all(blocking).then(() => {}),
			BLOCKING_TIMEOUT
		);
}

/**
 * Look up a team, loading the league's teams first if we've never seen it — a
 * deep link into a cold database, say. Cheap enough to wait on: it's what the
 * page needs before it can render anything at all.
 */
export async function ensureTeam(league: LeagueId, code: string) {
	const adapter = ADAPTERS_BY_ID[league];

	const dbId = teamDbId(league, code);
	const row = teamRow(dbId);
	if (row) return row;

	// Unknown code with a fresh team list means the team doesn't exist — don't
	// ask the league again. Without this check every request for a bogus code
	// (a typo'd link, a scanner) would trigger another round of upstream
	// fetches; once() only coalesces the concurrent ones.
	const state = getDb()
		.select()
		.from(syncState)
		.where(eq(syncState.key, teamListKey(league)))
		.get();
	if (isFresh(state?.syncedAt, TEAM_LIST_TTL)) return undefined;
	// Nor while the league is backing off — otherwise a deep link into a cold
	// database during an outage waits the full blocking timeout, every time.
	if (backingOff(state)) return undefined;

	await withTimeout(syncTeamListOnce(adapter), BLOCKING_TIMEOUT);
	return teamRow(dbId);
}

/**
 * A team's roster, refreshed first if it's gone stale. The page streams this in
 * rather than waiting on it, so a refresh costs a spinner in the roster area
 * instead of a blank page — and the game always starts from current data
 * instead of swapping players out from under someone mid-round.
 *
 * If the league can't be reached in time, whatever's in the database is served
 * instead; the next visit tries again, since only a successful sync is recorded.
 */
export async function loadRoster(league: LeagueId, code: string): Promise<Player[]> {
	const dbId = teamDbId(league, code);
	const adapter = ADAPTERS_BY_ID[league];
	const row = teamRow(dbId);

	const stale = row && isRosterStale(row);
	// The most exposed path of the three, and the reason the backoff is checked:
	// without it a team whose roster can't be fetched would block for up to 8s
	// on *every* visit — and the sitemap invites a crawler to walk every team
	// page in turn.
	if (stale && !leaguePaused(league) && !backingOff(failureState(rosterKey(league, code)))) {
		await withTimeout(syncRosterOnce(adapter, toLeagueTeam(row)), BLOCKING_TIMEOUT);
	}

	// In the game's own order, not the one the rows were stored in: that is the
	// league feed's, which for some leagues is by sweater number.
	return rosterOrder(getDb().select().from(players).where(eq(players.teamId, dbId)).all());
}

/**
 * Whether the database holds any players for a team right now, before any
 * refresh. The page uses this to decide its caching headers, which have to be
 * sent before the streamed roster resolves.
 */
export function hasStoredRoster(league: LeagueId, code: string): boolean {
	return hasPlayers(teamDbId(league, code));
}

function hasPlayers(dbId: string): boolean {
	return (
		getDb()
			.select({ id: players.id })
			.from(players)
			.where(eq(players.teamId, dbId))
			.limit(1)
			.get() !== undefined
	);
}

/**
 * Whether a team's roster is due a refresh: past its TTL, never synced, or
 * holding no players. The on-demand path, the sweep and the admin page's stale
 * count all ask this, so they cannot disagree about which teams are stale.
 *
 * A team with no players counts as stale however recently it synced.
 * `syncRoster` never records an empty roster as fresh, so a recent timestamp
 * over no players was not written by it, and trusting that timestamp would
 * leave the team's page empty until the TTL ran out.
 */
export function isRosterStale(team: { id: string; rosterSyncedAt: number | null }): boolean {
	const { rosterSyncedAt } = team;
	return (
		rosterSyncedAt === null ||
		!isFresh(rosterSyncedAt, rosterTtl(team.id, rosterSyncedAt)) ||
		!hasPlayers(team.id)
	);
}

export interface RosterFreshness {
	teams: number;
	/** Teams the next sweep would refresh: see `isRosterStale`. */
	stale: number;
	/** Teams whose roster has never once been stored. */
	neverSynced: number;
	/**
	 * When the least recently synced roster was synced, among those that have
	 * been; null when none has. It says nothing about the never-synced ones,
	 * which is why `neverSynced` is reported beside it.
	 */
	oldestSyncedAt: number | null;
}

/** How fresh a set of teams' rosters are: what the status report and the admin page show. */
export function rosterFreshness(
	rows: readonly { id: string; rosterSyncedAt: number | null }[]
): RosterFreshness {
	let oldestSyncedAt: number | null = null;
	let neverSynced = 0;
	for (const { rosterSyncedAt } of rows) {
		if (rosterSyncedAt === null) neverSynced++;
		else if (oldestSyncedAt === null || rosterSyncedAt < oldestSyncedAt)
			oldestSyncedAt = rosterSyncedAt;
	}
	return {
		teams: rows.length,
		stale: rows.filter(isRosterStale).length,
		neverSynced,
		oldestSyncedAt
	};
}

/**
 * One step of a sweep or full sync: refresh a roster and say whether it failed.
 * A failure is read back from its backoff record, which `syncRoster` writes
 * whatever went wrong, so a sync this joined part-way through counts too.
 */
async function walkRoster(
	adapter: LeagueAdapter,
	row: NonNullable<ReturnType<typeof teamRow>>
): Promise<boolean> {
	const startedAt = Date.now();
	await syncRosterOnce(adapter, toLeagueTeam(row));
	const failedAt = failureState(rosterKey(adapter.id, row.abbreviation))?.failedAt;
	return failedAt != null && failedAt >= startedAt;
}

/**
 * Whether a walk should leave a league now: it is rate limited, or its last
 * few teams all failed (see `LEAGUE_FAILURE_LIMIT`). Logs why, once.
 */
function leaveLeague(league: LeagueId, failuresInARow: number): boolean {
	if (leaguePaused(league)) {
		console.warn(`[sync] ${league} is rate limited; leaving its rosters for later`);
		return true;
	}
	if (failuresInARow >= LEAGUE_FAILURE_LIMIT) {
		console.warn(
			`[sync] ${league}: ${failuresInARow} rosters failed in a row; leaving the rest for later`
		);
		return true;
	}
	return false;
}

/**
 * Refresh everything, ignoring TTLs: what the admin page's "Resync all rosters"
 * runs. Started through `syncRostersOnce`, which keeps it to one run at a time.
 */
async function syncRosters(): Promise<void> {
	for (const adapter of ADAPTERS) {
		console.log(`Syncing ${adapter.id.toUpperCase()} rosters...`);
		await syncTeamListOnce(adapter);

		const leagueTeams = getDb().select().from(teams).where(eq(teams.league, adapter.id)).all();
		let failuresInARow = 0;
		for (const [i, row] of leagueTeams.entries()) {
			if (leaveLeague(adapter.id, failuresInARow)) break;
			if (i > 0) await sleep(FULL_SYNC_DELAY);
			failuresInARow = (await walkRoster(adapter, row)) ? failuresInARow + 1 : 0;
		}
		console.log(`${adapter.id.toUpperCase()} roster sync complete`);
	}
}

let fullSync: Promise<void> | null = null;
let fullSyncStartedAt: number | null = null;

/**
 * Refresh whatever has gone stale, and nothing else. The on-demand path only
 * refreshes a team when someone opens it, so a team nobody visits for a week
 * keeps a week-old roster, and the first visitor after a trade deadline pays
 * for the fetch. This walks everything past its TTL instead, at the same
 * polite pace as a full sync, so the on-demand path becomes the exception.
 *
 * Shares `once()` with the on-demand path, so a visitor opening a team the
 * sweep is mid-way through joins that fetch rather than starting a second.
 */
export async function syncStale(): Promise<void> {
	// A manual resync is already walking every team; nothing to add.
	if (fullSync) return;

	let first = true;
	for (const adapter of ADAPTERS) {
		const listKey = teamListKey(adapter.id);
		const listState = getDb().select().from(syncState).where(eq(syncState.key, listKey)).get();
		if (!isFresh(listState?.syncedAt, TEAM_LIST_TTL) && !backingOff(listState)) {
			await syncTeamListOnce(adapter);
		}

		const rows = getDb().select().from(teams).where(eq(teams.league, adapter.id)).all();
		let failuresInARow = 0;
		for (const row of rows) {
			// Checked at every team, not just at the start: a resync started part-way
			// through covers the rest, and two walkers would double the pace.
			if (fullSync) return;
			if (!isRosterStale(row)) continue;
			if (backingOff(failureState(rosterKey(adapter.id, row.abbreviation)))) continue;
			if (leaveLeague(adapter.id, failuresInARow)) break;
			if (!first) await sleep(FULL_SYNC_DELAY);
			first = false;
			failuresInARow = (await walkRoster(adapter, row)) ? failuresInARow + 1 : 0;
		}
	}
}

let sweep: NodeJS.Timeout | null = null;

/**
 * Run `syncStale` on a timer for the life of the process. Chained timeouts
 * rather than an interval, so a slow sweep can't overlap the next one. Only
 * worth calling on a machine that stays up: `min_machines_running = 1` is what
 * makes this fire at all, since a stopped machine has no timers.
 *
 * The timer is unref'd so it never keeps a process alive that would otherwise
 * exit — the build, a test run, a dev server being shut down.
 */
export function startSweeps(): void {
	if (sweep) return;
	const run = () => {
		syncStale()
			.catch((err: unknown) => {
				reportError({
					source: 'sync',
					message: `Sweep failed: ${messageOf(err)}`,
					stack: stackOf(err),
					route: 'sync:sweep',
					error: err
				});
			})
			.finally(() => {
				sweep = setTimeout(run, SWEEP_INTERVAL).unref();
			});
	};
	sweep = setTimeout(run, SWEEP_INITIAL_DELAY).unref();
}

/**
 * Whether a full sync is in flight, and since when. The admin page uses the
 * start time to work out how far along it is: a team counts as done once its
 * `rosterSyncedAt` is newer than the run that's asking.
 */
export function fullSyncStatus(): { running: boolean; startedAt: number | null } {
	return { running: fullSync !== null, startedAt: fullSyncStartedAt };
}

/**
 * Run a full sync, coalescing concurrent callers onto a single run. Returns
 * whether this call started a new sync or joined one already in progress.
 *
 * `done` never rejects. The admin action that starts a sync doesn't wait for
 * it, and a rejection nobody is listening for takes the whole process down.
 * The individual syncs report their own failures; what can still throw here is
 * the walk itself, reading the database between them.
 */
export function syncRostersOnce(): { started: boolean; done: Promise<void> } {
	if (fullSync) return { started: false, done: fullSync };
	fullSyncStartedAt = Date.now();
	fullSync = syncRosters()
		.catch((err: unknown) => {
			reportError({
				source: 'sync',
				message: `Full sync failed: ${messageOf(err)}`,
				stack: stackOf(err),
				route: 'sync:full',
				error: err
			});
		})
		.finally(() => {
			fullSync = null;
		});
	return { started: true, done: fullSync };
}
