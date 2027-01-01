import { statSync, statfsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { version } from '$app/env';
import { webhookHealth } from '#lib/server/alerts.ts';
import { databasePath, getDb } from '#lib/server/db/index.ts';
import { syncState, teams } from '#lib/server/db/schema.ts';
import { WRITE_PROBE_KEY } from '#lib/server/db/sync-keys.ts';
import { ROSTER_TTL, ROSTER_TTL_SPREAD, rosterFreshness } from '#lib/server/leagues/index.ts';
import type {
	AlertDelivery,
	Check,
	DiskUsage,
	RosterAges,
	StatusReport
} from '#lib/status-report.ts';

/**
 * Whole seconds, so that it comes out the same however long after boot this
 * module is first loaded. The probe counts a change in it as a restart.
 * Rounded down: rounding to the nearest second could put the boot up to half a
 * second in the future.
 */
const BOOTED_AT = Math.floor((Date.now() - process.uptime() * 1000) / 1000) * 1000;

/**
 * How long a report is reused. The endpoint is public, exempt from the
 * per-address limit, and writes to the database, so without this anyone could
 * turn requests into writes at whatever rate they liked. The probe asks every
 * five minutes and never notices.
 */
const REUSE_MS = 10_000;

function check<T extends object>(name: string, run: () => T): Check<T> {
	try {
		return { ok: true, ...run() };
	} catch (err) {
		// Here and not in the response: the text of a database or filesystem
		// error names paths.
		console.error(`[status] ${name} check failed:`, err);
		return { ok: false };
	}
}

function readDatabase(): object {
	getDb().select({ key: syncState.key }).from(syncState).limit(1).all();
	return {};
}

/**
 * A committed write, because nothing short of one notices a database that has
 * stopped taking them: a read-only remount or a corrupt page leaves every read
 * working. It rewrites a single fixed row, so however often it runs the
 * database is one row bigger than it would otherwise be and no more.
 *
 * It does not prove there is room left. SQLite reuses the space its log
 * already holds, so a small write can succeed on a volume with nothing free;
 * the disk check is what measures that.
 */
function writeDatabase(now: number): object {
	getDb()
		.insert(syncState)
		.values({ key: WRITE_PROBE_KEY, syncedAt: now, failedAt: null, failureCount: 0 })
		.onConflictDoUpdate({ target: syncState.key, set: { syncedAt: now } })
		.run();
	return {};
}

function diskUsage(path: string): DiskUsage {
	if (path === ':memory:') {
		return { freeBytes: null, totalBytes: null, freePercent: null, databaseBytes: null };
	}
	const file = resolve(path);
	// `bavail` rather than `bfree`: what a process without root's reserve could
	// still write, which is the lower and safer of the two.
	const fs = statfsSync(dirname(file));
	const totalBytes = fs.blocks * fs.bsize;
	const freeBytes = fs.bavail * fs.bsize;
	return {
		freeBytes,
		totalBytes,
		freePercent: totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 1000) / 10 : null,
		databaseBytes: statSync(file).size
	};
}

/**
 * How stale the rosters are, which is the only outside view of whether the
 * hourly sweep is still running: once it stops, the oldest roster ages past
 * the TTL and keeps going, and a roster that never synced at all is counted
 * apart. The counts are `rosterFreshness`'s, the same the admin page shows.
 *
 * One read of `teams` and an indexed lookup per team, on tables of about a
 * hundred rows.
 */
function rosterAges(now: number): RosterAges {
	const rows = getDb()
		.select({ id: teams.id, rosterSyncedAt: teams.rosterSyncedAt })
		.from(teams)
		.all();
	const { oldestSyncedAt, ...counts } = rosterFreshness(rows);
	return {
		...counts,
		oldestAgeSeconds:
			oldestSyncedAt === null ? null : Math.max(0, Math.round((now - oldestSyncedAt) / 1000)),
		// The longest a roster stays fresh, so the latest any one falls due.
		ttlSeconds: (ROSTER_TTL + ROSTER_TTL_SPREAD) / 1000
	};
}

function alertDelivery(now: number): AlertDelivery {
	const { configured, last } = webhookHealth();
	return {
		configured,
		lastPostOk: last ? last.ok : null,
		lastPostAgeSeconds: last ? Math.max(0, Math.round((now - last.at) / 1000)) : null
	};
}

/**
 * Build a report from scratch. Each check stands alone: one that throws is
 * reported as failed and the rest still answer, since the moment something is
 * broken is exactly when this endpoint has to keep talking.
 */
export function buildStatus(now: number, path?: string): StatusReport {
	const checks: StatusReport['checks'] = {
		database: check('database', readDatabase),
		write: check('write', () => writeDatabase(now)),
		// The path is resolved inside the check, because a build with no
		// DATABASE_URL throws there.
		disk: check('disk', () => diskUsage(path ?? databasePath())),
		rosters: check('rosters', () => rosterAges(now)),
		alerts: check('alerts', () => alertDelivery(now))
	};
	return {
		ok: Object.values(checks).every((result) => result.ok),
		at: now,
		build: version,
		process: {
			bootedAt: BOOTED_AT,
			uptimeSeconds: Math.max(0, Math.round((now - BOOTED_AT) / 1000)),
			...memoryInUse()
		},
		checks
	};
}

function memoryInUse(): Pick<StatusReport['process'], 'rssBytes' | 'heapUsedBytes'> {
	const { rss, heapUsed } = process.memoryUsage();
	return { rssBytes: rss, heapUsedBytes: heapUsed };
}

let latest: StatusReport | undefined;

/** The report to serve: the last one built, if it is recent enough. */
export function currentStatus(now = Date.now()): StatusReport {
	// A clock that has gone backwards makes the stored report look like it is
	// from the future; rebuilding is the answer that cannot serve it forever.
	if (!latest || now - latest.at >= REUSE_MS || now < latest.at) latest = buildStatus(now);
	return latest;
}
