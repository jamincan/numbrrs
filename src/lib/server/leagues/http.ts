/**
 * Cap on any single request to a league API. Without it, an upstream that
 * accepts the connection but never responds would leave a sync job in flight
 * forever — and every later visitor would join that hung job instead of
 * starting a fresh one, serving stale data until the process restarts.
 */
const FETCH_TIMEOUT = 10_000;

/**
 * Cap on a feed response's size. The largest real one, a league's standings,
 * is a few hundred kilobytes, so this is several times that. A body with no
 * cap is read whole into a machine with 256 MB, then parsed into something
 * larger still: one misbehaving or hijacked feed would crash the server, and
 * go on crashing it at every sweep.
 */
export const MAX_FEED_BYTES = 2 * 1024 * 1024;

/**
 * Who is asking, sent with every feed request. These are other people's APIs
 * used without an arrangement; a named client with a way back to the site can
 * be contacted about its traffic, where an anonymous one can only be blocked.
 */
export const USER_AGENT = 'numbrrs/1.0 (+https://numbrrs.app)';

export function fetchWithTimeout(url: string): Promise<Response> {
	return fetch(url, {
		headers: { 'user-agent': USER_AGENT },
		signal: AbortSignal.timeout(FETCH_TIMEOUT)
	});
}

/**
 * A feed response's body parsed as JSON, read no further than `MAX_FEED_BYTES`.
 * Throws past the cap, which the sync layer treats as any other feed failure.
 *
 * Decoded as it arrives, so the raw bytes and the text are never both held
 * whole. A declared length over the cap is refused before anything is read;
 * it is only a lower bound for a compressed response, whose decoded size is
 * what the running count measures.
 */
export async function readJson(response: Response): Promise<unknown> {
	const declared = Number(response.headers.get('content-length'));
	if (declared > MAX_FEED_BYTES) {
		await response.body?.cancel();
		throw new Error(`response declares ${declared} bytes, over the ${MAX_FEED_BYTES} limit`);
	}
	if (!response.body) return JSON.parse('');

	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = '';
	let bytes = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > MAX_FEED_BYTES) {
			await reader.cancel();
			throw new Error(`response is over the ${MAX_FEED_BYTES}-byte limit`);
		}
		text += decoder.decode(value, { stream: true });
	}
	return JSON.parse(text + decoder.decode());
}

/** What a 429 with no usable Retry-After is taken to mean. */
const DEFAULT_RETRY_AFTER_MS = 60_000;

/** e.g. `Sat, 21 Nov 2026 12:00:30 GMT` */
const HTTP_DATE = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * A Retry-After header as a delay in milliseconds. The header is either a
 * number of seconds or an HTTP date, and reading a date as a number gives NaN —
 * which a timer treats as zero, turning "wait" into "retry immediately".
 */
export function retryAfterMs(header: string | null, now = Date.now()): number {
	const value = header?.trim() ?? '';
	if (/^\d+$/.test(value)) return Number(value) * 1000;

	// Only the one date format HTTP still sends. Date.parse on its own is far
	// too generous: it reads "-5" as a day in May 2001.
	if (!HTTP_DATE.test(value)) return DEFAULT_RETRY_AFTER_MS;
	const until = Date.parse(value);
	return Number.isFinite(until) ? Math.max(0, until - now) : DEFAULT_RETRY_AFTER_MS;
}

/**
 * A feed that answered with something other than success. Carries what the
 * sync layer acts on: the status, and for a 429 how long the league asked to
 * be left alone. See `rosterFailure` in validate.ts for what each one means.
 */
export class FeedHttpError extends Error {
	readonly status: number;
	readonly retryAfter: number | undefined;

	constructor(what: string, status: number, retryAfter?: number) {
		super(
			retryAfter === undefined
				? `${what} returned ${status}`
				: `${what} returned ${status} (retry after ${Math.round(retryAfter / 1000)}s)`
		);
		this.name = 'FeedHttpError';
		this.status = status;
		this.retryAfter = retryAfter;
	}
}

/** Throws `FeedHttpError` for any response that isn't a success; `what` names the request. */
export function checkStatus(response: Response, what: string): void {
	if (response.ok) return;
	const retryAfter =
		response.status === 429 ? retryAfterMs(response.headers.get('retry-after')) : undefined;
	throw new FeedHttpError(what, response.status, retryAfter);
}
