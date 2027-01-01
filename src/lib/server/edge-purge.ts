import { dev, version } from '$app/env';
import { CLOUDFLARE_PURGE_TOKEN, CLOUDFLARE_ZONE_ID, FLY_APP_NAME } from '$app/env/private';
import { eq, like } from 'drizzle-orm';
import { PAGE_TAG } from '#lib/edge-cache.ts';
import { reportError } from '#lib/server/alerts.ts';
import { getDb } from '#lib/server/db/index.ts';
import { syncState } from '#lib/server/db/schema.ts';
import { PURGED_BUILD_PREFIX, purgedBuildKey } from '#lib/server/db/sync-keys.ts';

/**
 * Taking pages out of the Cloudflare Worker's cache when what they show has
 * changed, so they can be kept there for hours (`PAGE_CACHE` in
 * request-policy.ts) instead of minutes.
 *
 * The Worker tags every page it stores (#lib/edge-cache.ts). A roster sync that
 * changes a team names that team's tag and the home page's; the first boot of a
 * new build names every page's. The tags are sent to Cloudflare's purge API,
 * which removes the entries from every data centre at once. `cache.delete` in
 * the Worker could not: it reaches only the data centre it runs in.
 *
 * Tags are gathered for `PURGE_DELAY_MS` and sent together. Cloudflare allows
 * five tag purges a minute, and a sweep that changes forty teams over a few
 * minutes would otherwise want forty. The wait does a second job: a page the
 * origin rendered from the old roster, just before the sync wrote the new
 * one, is stored by the Worker within moments, and a purge sent at once could
 * arrive ahead of it and leave that copy behind for the whole twelve hours.
 *
 * A purge that fails is reported. A refusal (a wrong or revoked token, a wrong
 * zone) is not retried, since the next try would be refused the same way, and
 * the pages it named go stale until they expire. Anything else (Cloudflare
 * unreachable, rate-limited, erroring) keeps its tags and tries again, waiting
 * twice as long each time up to an hour.
 */

/** How long tags wait for company before they are sent. */
export const PURGE_DELAY_MS = 30_000;

/** The ceiling on the wait between retries. */
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

/** Cloudflare's limit on tags in one purge request. */
const MAX_TAGS_PER_REQUEST = 100;

/** A purge request that hasn't answered in this long is treated as failed. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Same for every failure, so a run of them is one alert with a count. */
const ALERT_ROUTE = 'edge:purge';

/** Module scope is per process, and the app is one process on one machine. */
const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let consecutiveFailures = 0;
/** Set at boot when this build's pages have not been purged yet. */
let buildPurgeDue = false;

/**
 * The Fly app that serves numbrrs.app: `app` in fly.toml. Only it purges.
 *
 * The purge secrets are enough to empty the real site's cache from anywhere,
 * and a server that holds them but syncs into a database of its own would do
 * that over changes the real site never made: a local `node build` or e2e run
 * with them exported in the shell, or a staging app given a copy. Fly sets
 * `FLY_APP_NAME` on its machines, so only production can match.
 */
export const PRODUCTION_FLY_APP = 'numbrrs';

/** Why purges cannot be sent, for the boot output; null when they can. */
function purgeBlocker(): string | null {
	if (FLY_APP_NAME !== PRODUCTION_FLY_APP) {
		return `not running as the Fly app ${PRODUCTION_FLY_APP}: this server purges nothing`;
	}
	if (!(CLOUDFLARE_PURGE_TOKEN && CLOUDFLARE_ZONE_ID)) {
		return 'CLOUDFLARE_PURGE_TOKEN or CLOUDFLARE_ZONE_ID is unset: pages stay at the edge for up to 12 hours after they change';
	}
	return null;
}

/** Whether purges can be sent at all: on production, with both values set. */
export function purgeConfigured(): boolean {
	return purgeBlocker() === null;
}

/**
 * Ask for pages to be taken out of the edge cache, by tag. Returns at once; the
 * request goes out with whatever else arrives in the next `PURGE_DELAY_MS`.
 *
 * Not in dev: a dev server syncs into a local database, and a purge from it
 * would empty the real site's cache over changes the real site never made.
 */
export function queuePurge(tags: Iterable<string>): void {
	if (dev || !purgeConfigured()) return;
	for (const tag of tags) pending.add(tag);
	schedule(PURGE_DELAY_MS);
}

/**
 * Purge every page once per build, on the first boot that runs it. Pages the
 * edge holds from the previous build name its script files, which this one no
 * longer serves; left there for twelve hours, they would load a page that
 * can't start.
 *
 * Recorded in the database once Cloudflare has accepted it, so a crash or a
 * secret change that restarts the same build doesn't purge again.
 *
 * Sent twice. Once at boot, since every second the old pages stay is a second
 * a visitor can be handed one; with one machine on a volume, the old build's
 * machine has stopped before this one starts, so nothing can put one back.
 * And again with the next batch, `PURGE_DELAY_MS` later, for a deploy that
 * ever overlaps: a second machine still on the old build could store a page
 * of its own after the first purge.
 */
export function purgeAfterDeploy(): void {
	if (dev) return;
	const blocker = purgeBlocker();
	if (blocker) {
		// A supported state, not a fault, so a line in the boot output rather than
		// an alert: it is where anyone wondering why the edge is stale would look.
		console.log(`[edge-purge] ${blocker}`);
		return;
	}
	const done = getDb()
		.select({ key: syncState.key })
		.from(syncState)
		.where(eq(syncState.key, purgedBuildKey(version)))
		.get();
	if (done) return;
	buildPurgeDue = true;
	pending.add(PAGE_TAG);
	// Takes the tag off `pending` before its first await, so the queue below
	// starts a batch of its own.
	void flushPurges();
	queuePurge([PAGE_TAG]);
}

function schedule(delayMs: number): void {
	if (timer !== null || pending.size === 0) return;
	timer = setTimeout(() => {
		timer = null;
		void flushPurges();
	}, delayMs);
	// A purge still waiting is no reason to keep a stopping process alive. Its
	// tags are lost with it, and the pages they named expire on their own.
	timer.unref?.();
}

/**
 * Send everything gathered so far. Exported for tests; the timer is what calls
 * it otherwise. Never throws.
 */
export async function flushPurges(): Promise<void> {
	if (timer !== null) {
		clearTimeout(timer);
		timer = null;
	}
	if (pending.size === 0) return;

	// Every page carries the page tag, so purging it covers every other tag too.
	const tags = pending.has(PAGE_TAG) ? [PAGE_TAG] : [...pending];
	pending.clear();

	for (let start = 0; start < tags.length; start += MAX_TAGS_PER_REQUEST) {
		const batch = tags.slice(start, start + MAX_TAGS_PER_REQUEST);
		const outcome = await send(batch);
		if (outcome === 'refused') {
			// The rest would be refused the same way. Their pages expire on their own.
			consecutiveFailures = 0;
			return;
		}
		if (outcome === 'retry') {
			for (const tag of tags.slice(start)) pending.add(tag);
			consecutiveFailures++;
			schedule(Math.min(PURGE_DELAY_MS * 2 ** consecutiveFailures, MAX_RETRY_DELAY_MS));
			return;
		}
	}

	consecutiveFailures = 0;
	if (buildPurgeDue && tags.includes(PAGE_TAG)) recordBuildPurged();
}

type Outcome = 'ok' | 'retry' | 'refused';

async function send(tags: string[]): Promise<Outcome> {
	const endpoint = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(CLOUDFLARE_ZONE_ID ?? '')}/purge_cache`;

	let response: Response;
	try {
		response = await fetch(endpoint, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${CLOUDFLARE_PURGE_TOKEN}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify({ tags }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch (err) {
		reportError({
			source: 'server',
			message: 'Edge cache purge could not reach Cloudflare; will retry',
			stack: `tags: ${tags.join(', ')}`,
			route: ALERT_ROUTE,
			error: err
		});
		return 'retry';
	}

	let body: unknown = null;
	try {
		body = await response.json();
	} catch {
		// Not JSON: judged on the status alone below.
	}
	const accepted =
		response.ok &&
		typeof body === 'object' &&
		body !== null &&
		'success' in body &&
		body.success === true;
	if (accepted) return 'ok';

	// Rate-limited or failing on Cloudflare's side is worth another try. Any other
	// refusal is about the request (the token, the zone) and would be refused again.
	const transient = response.status === 429 || response.status >= 500;
	reportError({
		source: 'server',
		message: transient
			? 'Edge cache purge failed on Cloudflare’s side; will retry'
			: 'Edge cache purge refused: check CLOUDFLARE_PURGE_TOKEN and CLOUDFLARE_ZONE_ID. The pages it named stay cached until they expire',
		// The status and Cloudflare's own errors go in the stack, not the message,
		// which is part of the fingerprint.
		stack: [`status: ${response.status}`, `tags: ${tags.join(', ')}`, describeErrors(body)]
			.filter(Boolean)
			.join('\n'),
		route: ALERT_ROUTE
	});
	return transient ? 'retry' : 'refused';
}

/** Cloudflare's `errors` array, as `code: message` lines. */
function describeErrors(body: unknown): string {
	if (typeof body !== 'object' || body === null || !('errors' in body)) return '';
	const { errors } = body;
	if (!Array.isArray(errors)) return '';
	return errors
		.map((e: unknown) => {
			if (typeof e !== 'object' || e === null) return '';
			const { code, message } = e as { code?: unknown; message?: unknown };
			return `${String(code ?? '')}: ${String(message ?? '')}`;
		})
		.filter(Boolean)
		.join('\n');
}

function recordBuildPurged(): void {
	buildPurgeDue = false;
	try {
		getDb().transaction((tx) => {
			tx.delete(syncState)
				.where(like(syncState.key, `${PURGED_BUILD_PREFIX}%`))
				.run();
			tx.insert(syncState)
				.values({ key: purgedBuildKey(version), syncedAt: Date.now() })
				.run();
		});
	} catch (err) {
		// The purge itself went through. Unrecorded, the next restart of this
		// build purges once more, which costs a few cache misses.
		console.error('[edge-purge] could not record this build’s purge', err);
	}
}
