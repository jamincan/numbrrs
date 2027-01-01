/**
 * How long to leave a failing sync alone. Kept separate from the sync layer
 * because the policy is pure arithmetic: the schedule can be tested without a
 * database, an adapter or a clock.
 *
 * The problem it solves: freshness is only recorded on success, so without
 * failure tracking a league that is down looks exactly like one that has never
 * been synced, and gets asked again on every request — roughly six attempts a
 * minute per failing league, forever. `once()` bounds how many run at a time
 * but not how often they repeat.
 */

/**
 * Doubling from one minute, capped at six hours: 1, 2, 4, … 128, 256, 360, 360…
 *
 * The first delay is deliberately short. Most failures are blips, and a minute
 * is long enough to stop hammering an upstream while short enough that someone
 * reloading just after an outage ends isn't told to come back much later.
 *
 * The cap has to sit well above the hourly sweep's interval. Below it, every
 * failing key's window has always closed by the next sweep, and an outage is
 * asked about every hour for as long as it lasts, once per team. At six hours
 * a key that keeps failing is tried about seven times in its first six hours
 * and four times a day after that.
 */
const BACKOFF_BASE_MS = 60_000;
export const BACKOFF_MAX_MS = 6 * 60 * 60_000;

/**
 * The shortest streak whose delay is the cap. A failure that asking again
 * won't fix (a team the league says has no roster, a feed whose shape has
 * changed) starts its streak here rather than at one, so it is tried four
 * times a day from the start instead of climbing through the short delays
 * meant for blips.
 */
export const PERMANENT_FAILURE_COUNT = Math.ceil(Math.log2(BACKOFF_MAX_MS / BACKOFF_BASE_MS)) + 1;

export interface FailureState {
	/** When the most recent consecutive failure happened, or null if none has. */
	failedAt: number | null;
	/** How many consecutive failures. Zero once anything succeeds. */
	failureCount: number;
}

/** How long to wait after the nth consecutive failure. */
export function backoffDelay(failureCount: number): number {
	if (failureCount < 1) return 0;
	// 2 ** a large count is Infinity, which Math.min caps — nothing to guard.
	return Math.min(BACKOFF_BASE_MS * 2 ** (failureCount - 1), BACKOFF_MAX_MS);
}

/**
 * Whether a key is still inside the window from its last failure, and should be
 * left alone rather than retried.
 */
export function inBackoff(state: FailureState | undefined | null, now: number): boolean {
	if (!state?.failedAt || state.failureCount < 1) return false;
	return now < state.failedAt + backoffDelay(state.failureCount);
}
