import { describe, expect, test } from 'vitest';
import { fetchImageDataUri } from './image-data-uri';

function imageResponse(body: string, contentType: string, url = 'https://example.com/a'): Response {
	const response = new Response(body, { headers: { 'content-type': contentType } });
	Object.defineProperty(response, 'url', { value: url });
	return response;
}

describe('fetchImageDataUri', () => {
	test.each([
		['image/webp; charset=binary', 'https://example.com/a', 'image/webp'],
		['application/octet-stream', 'https://example.com/a.PNG?x=1', 'image/png'],
		['text/plain', 'https://example.com/a.svg', 'image/svg+xml'],
		['application/octet-stream', 'https://example.com/a', 'image/jpeg']
	])('encodes %s from %s as %s', async (contentType, url, mimeType) => {
		expect(await fetchImageDataUri(async () => imageResponse('ABC', contentType, url)))
			.toEqual({ success: true, dataUri: `data:${mimeType};base64,QUJD` });
	});

	test.each([
		['an error status', async () => new Response('', { status: 403 }), 'HTTP 403'],
		['a web page', async () => imageResponse('<html>', 'text/html; charset=utf-8', 'https://example.com/a.png'), 'Not an image: text/html'],
		['an error document', async () => imageResponse('{}', 'application/problem+json'), 'Not an image: application/problem+json'],
		['an empty body', async () => imageResponse('', 'image/png'), 'Empty image response'],
		['a network failure', async () => { throw new Error('network failed'); }, 'network failed']
	])('reports %s as a failure', async (_name, request, error) => {
		expect(await fetchImageDataUri(request)).toEqual({ success: false, error });
	});

	test('marks timeouts so that callers can stop waiting', async () => {
		expect(await fetchImageDataUri(async () => { throw new DOMException('signal timed out', 'TimeoutError'); }))
			.toEqual({ success: false, error: 'signal timed out', timedOut: true });
	});
});
