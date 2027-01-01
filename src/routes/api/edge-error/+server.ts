import { z } from 'zod';
import { MAX_EDGE_ERROR_BODY } from '#lib/edge-errors.ts';
import { reportError } from '#lib/server/alerts.ts';
import { fromEdgeWorker } from '#lib/server/edge-auth.ts';
import { readJsonBody } from '#lib/server/request-body.ts';
import type { RequestHandler } from './$types';

/**
 * Where the cache Worker reports an exception of its own (see
 * #lib/edge-errors.ts). Recorded as source `edge`, so it shows on `/admin` and
 * is alerted on like any other error, within a budget of its own.
 *
 * Only the Worker may post here, which is what makes its text trustworthy
 * enough to record without the "unauthenticated" flag a browser's report
 * carries. How often it posts is the Worker's to limit, and the alert
 * cooldowns and budget are what stop a flood of them reaching the channel.
 */

/**
 * Only the message is required. A stack or path of the wrong type is dropped
 * rather than refused: the report is still worth having without it.
 */
const reportSchema = z.object({
	message: z.string().trim().min(1),
	stack: z.string().nullable().catch(null),
	path: z.string().nullable().catch(null)
});

/** No body and never stored: there is nothing to say and nobody to cache it for. */
function answer(status: number): Response {
	return new Response(null, { status, headers: { 'cache-control': 'no-store' } });
}

export const POST: RequestHandler = async ({ request }) => {
	// Before the body is looked at: an unauthenticated caller gets to make this
	// server do nothing at all.
	if (!fromEdgeWorker(request)) return answer(401);

	const body = await readJsonBody(request, MAX_EDGE_ERROR_BODY);
	if (!body.ok) return answer(body.status);
	const report = reportSchema.safeParse(body.value);
	if (!report.success) return answer(400);

	const { message, stack, path } = report.data;
	reportError({ source: 'edge', message, stack, route: path ? `edge:${path}` : 'edge' });
	return answer(204);
};
