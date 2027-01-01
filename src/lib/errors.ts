/**
 * Turning whatever was thrown into text. A `catch` can receive anything — an
 * Error, a string, null, an object whose own `toString` throws — and these run
 * inside error handlers, where a second throw would lose the first. Kept free
 * of imports so the browser, the server and the Workers can all use it.
 */

/** The message of an Error, or its name if the message is empty; anything else as text. */
export function messageOf(value: unknown): string {
	if (value instanceof Error) return value.message || value.name;
	try {
		return String(value);
	} catch {
		return 'unprintable value';
	}
}

/** The stack of an Error; null for anything else, which has none. */
export function stackOf(value: unknown): string | null {
	return value instanceof Error && typeof value.stack === 'string' ? value.stack : null;
}
