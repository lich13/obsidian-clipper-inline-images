import browser from './browser-polyfill';
import { ImageFetchResult } from './image-data-uri';

export interface InlineRemoteImagesStats {
	found: number;
	converted: number;
	errors: { url: string; message: string }[];
}

export interface InlineRemoteImagesResult {
	markdown: string;
	stats: InlineRemoteImagesStats;
}

export interface ImageFetchContext {
	referrerUrl?: string;
	tabId?: number;
}

/** Resolves an image URL to a data URI, or rejects if it cannot be downloaded. */
export type ImageDownloader = (url: string) => Promise<string>;

interface ImageMatch {
	start: number;
	end: number;
	url: string;
	toReplacement: (dataUri: string) => string;
}

const MAX_PARALLEL_DOWNLOADS = 6;

// Fenced blocks (an unclosed one runs to the end of the note) and code spans.
const CODE_RE = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(`{3,}(?=[^`\n]*$)|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\1[`~]*[ \t]*$|(?![\s\S]))|(?<![\\`])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\2(?!`)/gm;
// Alt text and URLs may each contain one level of balanced brackets.
const MARKDOWN_IMAGE_RE = /!\[((?:\\.|\[[^[\]\n]*\]|(?!\n[ \t]*\n)[^[\]\\])*)\]\s*\(\s*(?:<(https?:\/\/[^>\n]+)>|(https?:\/\/(?:[^()\s]|\([^()\s]*\))+))(?:\s+("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'))?\s*\)/gi;
// Quoted attribute values are skipped as a whole, so text inside them is never taken for an attribute.
const HTML_IMAGE_RE = /(<img\b(?:[^>"']|"[^"]*"|'[^']*')*?\ssrc\s*=\s*)(["'])(https?:\/\/[^"']+)\2((?:[^>"']|"[^"]*"|'[^']*')*>)/gi;

/**
 * Creates a downloader that fetches each URL once and limits how many run in parallel.
 * Failures are forgotten, so asking for the same URL again retries it.
 */
export function createImageDownloader(
	context: ImageFetchContext,
	fetchImage: (url: string, context: ImageFetchContext) => Promise<string> = fetchImageViaBackground
): ImageDownloader {
	const downloads = new Map<string, Promise<string>>();
	const waiting: (() => void)[] = [];
	let active = 0;

	const run = async (url: string): Promise<string> => {
		if (active < MAX_PARALLEL_DOWNLOADS) {
			active += 1;
		} else {
			// The finishing download hands its slot over, so `active` stays unchanged.
			await new Promise<void>(resolve => waiting.push(resolve));
		}

		try {
			return await fetchImage(url, context);
		} finally {
			const next = waiting.shift();
			if (next) {
				next();
			} else {
				active -= 1;
			}
		}
	};

	return (url) => {
		let download = downloads.get(url);
		if (!download) {
			download = run(url);
			downloads.set(url, download);
			download.catch(() => downloads.delete(url));
		}
		return download;
	};
}

/** Starts downloading the images in the background so that a later inlining finds them ready. */
export function prefetchRemoteImages(markdown: string, download: ImageDownloader): void {
	for (const { url } of findRemoteImages(markdown)) {
		download(url).catch(() => { /* Reported when the note is saved, after a retry. */ });
	}
}

/** Replaces remote images with data URIs. Images that cannot be downloaded keep their URL. */
export async function inlineRemoteImages(
	markdown: string,
	download: ImageDownloader,
	onProgress?: (done: number, total: number) => void
): Promise<InlineRemoteImagesResult> {
	const images = findRemoteImages(markdown);
	const urls = new Set(images.map(image => image.url));
	const dataUris = new Map<string, string>();
	const stats: InlineRemoteImagesStats = { found: images.length, converted: 0, errors: [] };
	let done = 0;
	if (urls.size > 0) onProgress?.(done, urls.size);

	await Promise.all(Array.from(urls, async (url) => {
		try {
			dataUris.set(url, await download(url));
		} catch (error) {
			stats.errors.push({ url, message: error instanceof Error ? error.message : String(error) });
		}
		done += 1;
		onProgress?.(done, urls.size);
	}));

	if (stats.errors.length > 0) {
		console.warn('[Obsidian Clipper] Some images could not be inlined:', stats.errors);
	}

	const parts: string[] = [];
	let cursor = 0;
	for (const image of images) {
		const dataUri = dataUris.get(image.url);
		if (!dataUri || image.start < cursor) continue;

		parts.push(markdown.slice(cursor, image.start), image.toReplacement(dataUri));
		cursor = image.end;
		stats.converted += 1;
	}
	parts.push(markdown.slice(cursor));

	return { markdown: parts.join(''), stats };
}

function findRemoteImages(markdown: string): ImageMatch[] {
	const images: ImageMatch[] = [];

	for (const match of markdown.matchAll(MARKDOWN_IMAGE_RE)) {
		const [raw, alt, bracketedUrl, plainUrl, title] = match;
		images.push({
			start: match.index,
			end: match.index + raw.length,
			url: bracketedUrl || plainUrl,
			toReplacement: (dataUri) => `![${alt}](${dataUri}${title ? ` ${title}` : ''})`
		});
	}

	// Raw <img> tags sit inside HTML blocks such as tables with merged cells, where
	// Markdown is not rendered, so swap the source in place instead of the whole tag.
	for (const match of markdown.matchAll(HTML_IMAGE_RE)) {
		const [raw, beforeSrc, quote, url, afterSrc] = match;
		images.push({
			start: match.index,
			end: match.index + raw.length,
			url: url.replace(/&amp;/g, '&'),
			toReplacement: (dataUri) =>
				removeSrcset(beforeSrc) + quote + dataUri + quote + removeSrcset(afterSrc)
		});
	}

	if (images.length === 0) return images;

	const codeRanges = Array.from(markdown.matchAll(CODE_RE), match => ({
		start: match.index,
		end: match.index + match[0].length
	}));
	return images
		.filter(image => !codeRanges.some(code => image.start >= code.start && image.start < code.end))
		.sort((a, b) => a.start - b.start);
}

// A remaining srcset would take precedence over the inlined src.
function removeSrcset(attributes: string): string {
	return attributes.replace(/\ssrcset\s*=\s*(?:"[^"]*"|'[^']*')/gi, '');
}

async function fetchImageViaBackground(url: string, context: ImageFetchContext): Promise<string> {
	const response = await browser.runtime.sendMessage({
		action: 'fetchImageAsDataUri',
		url,
		referrerUrl: context.referrerUrl,
		tabId: context.tabId
	}) as ImageFetchResult | undefined;

	if (!response?.success || !response.dataUri) {
		throw new Error(response?.error || 'Empty image fetch response');
	}
	return response.dataUri;
}
