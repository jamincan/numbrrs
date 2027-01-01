/**
 * Posting to the Discord webhook, for the app's alerts
 * (src/lib/server/alerts.ts) and the uptime Worker
 * (cloudflare/uptime-worker.ts). What each says is its own; the rules that
 * keep any message safe to post live here, once:
 *
 * - no message can ping anyone, whatever text ends up in it;
 * - text from elsewhere can't close a code span or block early and have the
 *   rest rendered as Markdown;
 * - the webhook URL, which is a credential, never reaches a log.
 *
 * Imports only #lib/errors, so the Worker's bundle takes in nothing else.
 */
import { messageOf } from './errors.ts';

/**
 * Close to a backtick but not one Discord's Markdown reads as a code
 * delimiter. Text that came from outside (a browser's error report, a page
 * title) can carry backticks, and one of those could otherwise close the span
 * it was put in.
 */
export const BACKTICK_LOOKALIKE = 'ˋ';

export function neutralizeBackticks(value: string): string {
	return value.replaceAll('`', BACKTICK_LOOKALIKE);
}

/** The request body for a message: `allowed_mentions` is Discord's documented way to ping nobody. */
export function discordBody(content: string): string {
	return JSON.stringify({ content, allowed_mentions: { parse: [] } });
}

export interface PostResult {
	ok: boolean;
	/** `HTTP 204`, or why the request failed, with the webhook taken out. */
	detail: string;
}

/**
 * An error as one short line. Node's network errors often say nothing in
 * `message` and put what happened in `code` (ECONNREFUSED), or in a `cause`.
 */
function describe(err: unknown): string {
	const code =
		err instanceof Error && 'code' in err && typeof err.code === 'string' ? err.code : '';
	const own = err instanceof Error ? err.message || code || err.name : messageOf(err);
	const cause = err instanceof Error ? err.cause : undefined;
	return cause === undefined || cause === null ? own : `${own} — caused by: ${describe(cause)}`;
}

/** Post a message and say whether Discord took it. Never throws. */
export async function postToDiscord(
	fetcher: (url: string, init: RequestInit) => Promise<Response>,
	webhook: string,
	content: string,
	timeoutMs: number
): Promise<PostResult> {
	try {
		const response = await fetcher(webhook, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: discordBody(content),
			signal: AbortSignal.timeout(timeoutMs)
		});
		await response.body?.cancel();
		return { ok: response.ok, detail: `HTTP ${response.status}` };
	} catch (err) {
		// Some fetch errors quote the address they failed on.
		const detail = describe(err).replace(/\s+/g, ' ').replaceAll(webhook, '<webhook>');
		return { ok: false, detail: detail.slice(0, 200) };
	}
}
