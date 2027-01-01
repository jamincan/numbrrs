import { describe, expect, it } from 'vitest';
import { readJsonBody } from './request-body.ts';

const URL_ = 'https://numbrrs.app/api/test';

/** A request whose body arrives in these chunks, with no declared length. */
function chunked(...chunks: string[]): Request {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		}
	});
	return new Request(URL_, { method: 'POST', body, duplex: 'half' } as RequestInit);
}

function post(body: string, headers: Record<string, string> = {}): Request {
	return new Request(URL_, { method: 'POST', body, headers });
}

describe('readJsonBody', () => {
	it('reads a JSON body within the cap', async () => {
		expect(await readJsonBody(post('{"message":"boom"}'), 100)).toEqual({
			ok: true,
			value: { message: 'boom' }
		});
	});

	it('reads a body that arrives in pieces', async () => {
		expect(await readJsonBody(chunked('{"mess', 'age":', '"boom"}'), 100)).toEqual({
			ok: true,
			value: { message: 'boom' }
		});
	});

	it('refuses a declared length over the cap without reading', async () => {
		const request = post('{}', { 'content-length': '101' });

		expect(await readJsonBody(request, 100)).toEqual({ ok: false, status: 413 });
		expect(request.bodyUsed).toBe(false);
	});

	it('refuses a body with no declared length once it passes the cap', async () => {
		const request = chunked('[', '1,'.repeat(40), '1,'.repeat(40), '1]');

		expect(await readJsonBody(request, 100)).toEqual({ ok: false, status: 413 });
	});

	it('counts bytes, not characters', async () => {
		// 30 characters, 90 bytes in UTF-8.
		const text = `"${'é'.repeat(30)}"`;
		const within = new TextEncoder().encode(text).byteLength;

		expect(await readJsonBody(chunked(text), within)).toMatchObject({ ok: true });
		expect(await readJsonBody(chunked(text), within - 1)).toEqual({ ok: false, status: 413 });
	});

	it('decodes a character split across two chunks', async () => {
		const bytes = new TextEncoder().encode('"é"');
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(bytes.slice(0, 2));
				controller.enqueue(bytes.slice(2));
				controller.close();
			}
		});
		const request = new Request(URL_, { method: 'POST', body, duplex: 'half' } as RequestInit);

		expect(await readJsonBody(request, 100)).toEqual({ ok: true, value: 'é' });
	});

	it.each([['not json'], [''], ['{"unterminated"']])('answers 400 to %j', async (body) => {
		expect(await readJsonBody(post(body), 100)).toEqual({ ok: false, status: 400 });
	});

	it('answers 400 to a request with no body at all', async () => {
		expect(await readJsonBody(new Request(URL_, { method: 'POST' }), 100)).toEqual({
			ok: false,
			status: 400
		});
	});
});
