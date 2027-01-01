import { timingSafeEqual } from 'node:crypto';

// Checking the shared secrets this server is given: ADMIN_TOKEN, typed into
// /admin's login form, and EDGE_TOKEN, sent by the cache Worker.

/**
 * Constant-time comparison, so response timing doesn't leak how much of a
 * guessed token matched. Lengths must match for timingSafeEqual; comparing
 * them first leaks only the token's length, which isn't a secret worth keeping.
 */
export function tokenMatches(provided: string, expected: string): boolean {
	const a = Buffer.from(provided);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Shorter than this and the token is within reach of guessing. The documented
 * way to make one (`openssl rand -hex 32`) gives 64 characters.
 */
export const MIN_TOKEN_LENGTH = 32;

/**
 * What to say at boot about a secret that is set but too short, or null if
 * there is nothing to say: `ADMIN_TOKEN`, and `EDGE_TOKEN`, which is as easy to
 * guess at, since a refusal costs the guesser nothing. A warning rather than a
 * refusal: locking the owner out of their own dashboard, or the edge out of
 * reporting, over a weak token would be a worse outage than the token.
 */
export function weakTokenWarning(
	token: string | undefined,
	name: 'ADMIN_TOKEN' | 'EDGE_TOKEN' = 'ADMIN_TOKEN'
): string | null {
	if (!token || token.length >= MIN_TOKEN_LENGTH) return null;
	const scope = name === 'ADMIN_TOKEN' ? 'admin' : 'edge';
	return `[${scope}] ${name} is ${token.length} characters; use at least ${MIN_TOKEN_LENGTH} (openssl rand -hex 32)`;
}
