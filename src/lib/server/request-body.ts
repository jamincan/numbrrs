/** What reading a request's JSON body came to: the value, or the status to refuse it with. */
export type JsonBody = { ok: true; value: unknown } | { ok: false; status: 400 | 413 };

/**
 * A POST endpoint's JSON body, read no further than `maxBytes`.
 *
 * A declared length over the cap is refused before anything is read. A body
 * without one (a chunked request) is read as it arrives and dropped the moment
 * it passes the cap, so refusing an oversized report never costs more than the
 * cap itself to find out. Counted in bytes, as they arrive, not characters.
 *
 * Never throws: a body that is not JSON is a 400 the caller sends back, not a
 * fault of the server's own for `handleError` to record.
 */
export async function readJsonBody(request: Request, maxBytes: number): Promise<JsonBody> {
	const declared = Number(request.headers.get('content-length'));
	// Left unread, not cancelled: the server discards it with the request.
	if (declared > maxBytes) return { ok: false, status: 413 };

	let text = '';
	if (request.body) {
		const reader = request.body.getReader();
		const decoder = new TextDecoder();
		let bytes = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				bytes += value.byteLength;
				if (bytes > maxBytes) {
					await reader.cancel();
					return { ok: false, status: 413 };
				}
				text += decoder.decode(value, { stream: true });
			}
		} catch {
			// The client went away mid-body. What arrived is not a report.
			return { ok: false, status: 400 };
		}
		text += decoder.decode();
	}

	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400 };
	}
}
