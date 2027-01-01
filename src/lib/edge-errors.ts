/**
 * What the cache Worker and the origin have to agree on for the Worker to
 * report its own exceptions, which would otherwise never be seen: the Worker
 * answers a request it fails on by passing it to the origin, so a visitor
 * notices nothing and the only trace is in Cloudflare's dashboard. Reported,
 * they land in the origin's `errors` table as source `edge`, beside the
 * server's own, on `/admin` and in the alert channel.
 *
 * Imported by cloudflare/locale-cache-worker.ts and
 * src/routes/api/edge-error/+server.ts. Kept free of imports so the Worker's
 * bundle takes in nothing but this file.
 */

/** Where the Worker sends a report. Signed with `EDGE_TOKEN`, like the hit reports. */
export const EDGE_ERROR_PATH = '/api/edge-error';

/** One exception, as the Worker saw it. */
export interface EdgeError {
	/** The error's name and message, e.g. `TypeError: x is undefined`. */
	message: string;
	stack: string | null;
	/** The path of the request the Worker was handling, without its query string. */
	path: string | null;
}

/**
 * Caps on each field, applied by the Worker before it sends. The origin
 * refuses a body past `MAX_EDGE_ERROR_BODY`, and cuts what it stores further.
 */
export const MAX_EDGE_ERROR_MESSAGE = 500;
export const MAX_EDGE_ERROR_STACK = 4000;
export const MAX_EDGE_ERROR_PATH = 600;
export const MAX_EDGE_ERROR_BODY = 8 * 1024;
