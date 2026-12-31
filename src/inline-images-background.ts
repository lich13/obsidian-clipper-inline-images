// Background side of this fork. Kept out of background.ts so that upstream
// releases can be merged without conflicts.
import browser from 'webextension-polyfill';
import { fetchWithPageReferer } from './utils/referer-fetch';
import { fetchImageDataUri, ImageFetchResult } from './utils/image-data-uri';

type EnsureContentScriptLoaded = (tabId: number) => Promise<void>;

export function initializeInlineImages(ensureContentScriptLoaded: EnsureContentScriptLoaded): void {
	browser.runtime.onMessage.addListener((request: unknown, sender: browser.Runtime.MessageSender) => {
		const { action, url, referrerUrl, tabId } = (request ?? {}) as {
			action?: string; url: string; referrerUrl?: string; tabId?: number;
		};
		if (action !== 'fetchImageAsDataUri') return;
		return fetchImageAsDataUri(ensureContentScriptLoaded, url, referrerUrl, tabId || sender.tab?.id);
	});

	reloadIfUpdatedOnDisk().catch(error => {
		console.warn('[Obsidian Clipper] Failed to check for an updated build:', error);
	});
}

// An unpacked extension keeps running its old background script after dist/ is
// replaced. Compare versions whenever the background starts, and reload if needed.
async function reloadIfUpdatedOnDisk(): Promise<void> {
	const response = await fetch(browser.runtime.getURL('manifest.json'));
	const { version } = await response.json();
	if (version && version !== browser.runtime.getManifest().version) {
		browser.runtime.reload();
	}
}

async function fetchImageAsDataUri(
	ensureContentScriptLoaded: EnsureContentScriptLoaded,
	url: string,
	referrerUrl?: string,
	tabId?: number
): Promise<ImageFetchResult> {
	const fromBackground = () => fetchImageDataUri(signal => fetchWithPageReferer(url, referrerUrl, { signal }));
	const fromPage = () => fetchImageAsDataUriFromPage(ensureContentScriptLoaded, url, tabId);

	// The page can read its own images straight from the HTTP cache. Images on
	// other hosts usually fail CORS there, so those go through the background first.
	const [first, second] = isSameOrigin(url, referrerUrl)
		? [fromPage, fromBackground]
		: [fromBackground, fromPage];

	const result = await first();
	// A host that hangs for one route will hang for the other, so do not wait twice.
	if (result.success || result.timedOut) return result;

	const fallback = await second();
	return fallback.success ? fallback : result;
}

function isSameOrigin(url: string, pageUrl?: string): boolean {
	try {
		return new URL(url).origin === new URL(pageUrl || '').origin;
	} catch {
		return false;
	}
}

async function fetchImageAsDataUriFromPage(
	ensureContentScriptLoaded: EnsureContentScriptLoaded,
	url: string,
	tabId?: number
): Promise<ImageFetchResult> {
	if (!tabId) {
		return { success: false, error: 'No source tab for page image fetch' };
	}

	try {
		await ensureContentScriptLoaded(tabId);
		const response = await browser.tabs.sendMessage(tabId, {
			action: 'fetchImageAsDataUriFromPage',
			url
		}) as ImageFetchResult;
		return response || { success: false, error: 'Empty page image fetch response' };
	} catch (error) {
		return { success: false, error: error instanceof Error ? error.message : String(error) };
	}
}
