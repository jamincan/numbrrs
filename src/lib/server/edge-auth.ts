import { EDGE_TOKEN } from '$app/env/private';
import { tokenMatches } from '#lib/server/tokens.ts';

function bearerToken(request: Request): string | null {
	const header = request.headers.get('authorization') ?? '';
	const [scheme, token] = header.split(' ');
	return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/**
 * Whether a request carries the cache Worker's secret, for the endpoints only
 * it may post to (`/api/hit`, `/api/edge-error`). False whether no secret is
 * configured here or the one sent is wrong, so a caller can't tell the two
 * apart.
 */
export function fromEdgeWorker(request: Request): boolean {
	const token = bearerToken(request);
	return Boolean(EDGE_TOKEN && token && tokenMatches(token, EDGE_TOKEN));
}
