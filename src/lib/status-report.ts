/**
 * The shape of `/api/status`, shared by the code that builds it
 * (src/lib/server/status.ts) and the code that reads it
 * (cloudflare/uptime-worker.ts), so a field renamed on one side fails to
 * compile on the other instead of reading as an outage at the next probe.
 *
 * Kept free of imports so the Worker's bundle takes in nothing but this file.
 */

/**
 * What the uptime probe reads (cloudflare/uptime-worker.ts): the facts about
 * this machine that `/api/health` cannot give it, because that one only proves
 * the database can be read.
 *
 * Anyone can ask for this, so it holds nothing worth keeping from them: sizes,
 * ages and yes/no answers. No paths, no error text, no addresses, nothing about
 * visitors. Why a check failed goes to the server's log instead.
 *
 * Facts, not verdicts. A check's `ok` says that it ran and that the thing it
 * touches works; whether 9% free disk or a 14-hour-old roster is a problem is
 * the probe's decision, so that the thresholds live in one place.
 */
export interface StatusReport {
	/** Every check ran and passed. */
	ok: boolean;
	/** When this report was built, epoch ms. */
	at: number;
	/** SvelteKit's build id — by default the time of the build, not a commit. */
	build: string;
	process: {
		/** Epoch ms, fixed for the life of the process: a new value means a restart. */
		bootedAt: number;
		uptimeSeconds: number;
		/**
		 * Memory the process holds (resident set), and the part of the JS heap in
		 * use, in bytes. What to watch on a 256MB machine with swap behind it.
		 */
		rssBytes: number;
		heapUsedBytes: number;
	};
	checks: {
		database: Check<object>;
		write: Check<object>;
		disk: Check<DiskUsage>;
		rosters: Check<RosterAges>;
		alerts: Check<AlertDelivery>;
	};
}

export type Check<T> = ({ ok: true } & T) | { ok: false };

/** All null when the database is in memory and so has no volume to fill. */
export interface DiskUsage {
	freeBytes: number | null;
	totalBytes: number | null;
	freePercent: number | null;
	databaseBytes: number | null;
}

export interface RosterAges {
	teams: number;
	/** Teams the next sweep would refresh, by the sync layer's own rule. */
	stale: number;
	/**
	 * Teams whose roster has never been stored. They have no age, so
	 * `oldestAgeSeconds` cannot see them: a team whose feed has refused it
	 * since the day it was added shows up only here.
	 */
	neverSynced: number;
	/** Age of the least recently synced roster; null when none has synced yet. */
	oldestAgeSeconds: number | null;
	/** How old a roster may get before the sweep refreshes it. */
	ttlSeconds: number;
}

export interface AlertDelivery {
	configured: boolean;
	/** The last post to the webhook since boot; null when there has been none. */
	lastPostOk: boolean | null;
	lastPostAgeSeconds: number | null;
}

/** The checks a report carries, in the order the probe reports them. */
export const STATUS_CHECKS = ['database', 'write', 'disk', 'rosters', 'alerts'] as const;

// Fails to compile when a check is added to the report and not to the list, or
// the other way round.
type Missing = Exclude<keyof StatusReport['checks'], (typeof STATUS_CHECKS)[number]>;
type Extra = Exclude<(typeof STATUS_CHECKS)[number], keyof StatusReport['checks']>;
const listsEveryCheck: [Missing, Extra] extends [never, never] ? true : never = true;
void listsEveryCheck;

/**
 * A report as a reader receives it: from over the network, and from whichever
 * build is running, which may be older or newer than the reader. The field
 * names are `StatusReport`'s, so the compiler checks every one the reader
 * touches, but any of them may be missing and no value is trusted until it has
 * been checked. `ok` keeps its literal type, so once a check's `ok` has been
 * compared with `true`, the fields in hand are those of a check that passed.
 */
export type Reported<T> = T extends object
	? { [K in keyof T]?: K extends 'ok' ? T[K] : Reported<T[K]> }
	: unknown;
