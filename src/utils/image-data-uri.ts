export interface ImageFetchResult {
	success: boolean;
	dataUri?: string;
	error?: string;
	timedOut?: boolean;
}

const IMAGE_FETCH_TIMEOUT_MS = 20_000;

/**
 * Runs an image request and encodes its body as a data URI.
 * Never rejects, so the result can be sent back as a message response.
 */
export async function fetchImageDataUri(
	request: (signal: AbortSignal) => Promise<Response>
): Promise<ImageFetchResult> {
	try {
		const response = await request(AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS));
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}

		const mimeType = getImageMimeType(response.headers.get('content-type') || '', response.url);
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.length === 0) {
			throw new Error('Empty image response');
		}

		return { success: true, dataUri: `data:${mimeType};base64,${toBase64(bytes)}` };
	} catch (error) {
		const { name, message } = error as Error;
		return { success: false, error: message, ...(name === 'TimeoutError' && { timedOut: true }) };
	}
}

function getImageMimeType(contentType: string, url: string): string {
	const type = contentType.split(';')[0].trim().toLowerCase();
	if (type.startsWith('image/')) return type;

	// Login walls and hotlink blocks often answer 200 with a page instead of the image.
	if (type.includes('html') || type.includes('json')) {
		throw new Error(`Not an image: ${type}`);
	}

	const extension = url.split(/[?#]/)[0].toLowerCase().match(/\.(png|webp|gif|svg|avif)$/)?.[1];
	if (extension === 'svg') return 'image/svg+xml';
	return `image/${extension || 'jpeg'}`;
}

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunkSize = 0x1000;
	for (let index = 0; index < bytes.length; index += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
	}
	return btoa(binary);
}
