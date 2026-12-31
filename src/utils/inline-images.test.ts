import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createImageDownloader, inlineRemoteImages, prefetchRemoteImages } from './inline-images';

const dataUri = 'data:image/png;base64,QUJD';
const download = async () => dataUri;

describe('inlineRemoteImages', () => {
	beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
	afterEach(() => { vi.restoreAllMocks(); });

	test.each([
		['plain image', 'before ![Alt](https://example.com/a.png) after', `before ![Alt](${dataUri}) after`],
		['title', '![Alt](https://example.com/a.png "Title")', `![Alt](${dataUri} "Title")`],
		['angle-bracket URL', '![](<https://example.com/a image.png>)', `![](${dataUri})`],
		['whitespace before the URL group', '![]\n(https://example.com/a.png)', `![](${dataUri})`],
		['parentheses in the URL', '![](https://example.com/a_(1).png) (note)', `![](${dataUri}) (note)`],
		['brackets in the alt text', '![[1] Alt](https://example.com/a.png)', `![[1] Alt](${dataUri})`],
		['line break in the alt text', '![one\ntwo](https://example.com/a.png)', `![one\ntwo](${dataUri})`],
		['image inside a link', '[![](https://example.com/a.png)](https://example.com)', `[![](${dataUri})](https://example.com)`]
	])('converts a markdown image: %s', async (_name, markdown, expected) => {
		const result = await inlineRemoteImages(markdown, download);

		expect(result.markdown).toBe(expected);
		expect(result.stats).toEqual({ found: 1, converted: 1, errors: [] });
	});

	test('swaps the source of raw img tags in place', async () => {
		const urls: string[] = [];
		const result = await inlineRemoteImages(
			'<td><img data-src="https://example.com/lazy.png" srcset="https://example.com/2x.png 2x" src="https://example.com/a.png?w=1&amp;h=2" width="40"></td>',
			async (url) => { urls.push(url); return dataUri; }
		);

		expect(urls).toEqual(['https://example.com/a.png?w=1&h=2']);
		expect(result.markdown).toBe(`<td><img data-src="https://example.com/lazy.png" src="${dataUri}" width="40"></td>`);
	});

	test('ignores attribute-like text inside quoted attributes', async () => {
		const result = await inlineRemoteImages(
			`<img alt="a > b src='https://example.com/x.png'" src="https://example.com/a.png">`, download);

		expect(result.markdown).toBe(`<img alt="a > b src='https://example.com/x.png'" src="${dataUri}">`);
	});

	test.each([
		['fenced block', '```md\n![](https://example.com/a.png)\n```'],
		['fenced block in a quote', '> ~~~\n> ![](https://example.com/a.png)\n> ~~~'],
		['fence characters inside a block', '~~~\n~~~more text\n![](https://example.com/a.png)\n~~~'],
		['fenced block in a list', '- ```\n  ![](https://example.com/a.png)\n  ```'],
		['code span', 'Write `![](https://example.com/a.png)` here'],
		['data URI', '![](data:image/png;base64,AAAA)'],
		['local path', '![](Images/local.png)']
	])('leaves other content alone: %s', async (_name, markdown) => {
		const result = await inlineRemoteImages(`${markdown}\n\n![](https://example.com/b.png)`, download);

		expect(result.markdown).toBe(`${markdown}\n\n![](${dataUri})`);
	});

	test('keeps the URL of images that fail and still converts the others', async () => {
		const progress: string[] = [];
		const result = await inlineRemoteImages(
			'![](https://example.com/missing.png)\n![](https://example.com/a.png)\n![](https://example.com/a.png)',
			async (url) => {
				if (url.includes('missing')) throw new Error('HTTP 404');
				return dataUri;
			},
			(done, total) => progress.push(`${done}/${total}`)
		);

		expect(result.markdown).toBe(`![](https://example.com/missing.png)\n![](${dataUri})\n![](${dataUri})`);
		expect(result.stats).toEqual({
			found: 3,
			converted: 2,
			errors: [{ url: 'https://example.com/missing.png', message: 'HTTP 404' }]
		});
		expect(progress).toEqual(['0/2', '1/2', '2/2']);
	});
});

describe('createImageDownloader', () => {
	test('passes the page context and reuses prefetched images', async () => {
		const context = { referrerUrl: 'https://sspai.com/post/109708', tabId: 42 };
		const fetchImage = vi.fn(async () => dataUri);
		const downloader = createImageDownloader(context, fetchImage);
		const markdown = '![](https://example.com/a.png)\n![](https://example.com/a.png)';

		prefetchRemoteImages(markdown, downloader);
		const result = await inlineRemoteImages(markdown, downloader);

		expect(fetchImage).toHaveBeenCalledTimes(1);
		expect(fetchImage).toHaveBeenCalledWith('https://example.com/a.png', context);
		expect(result.stats.converted).toBe(2);
	});

	test('retries an image that failed earlier', async () => {
		const fetchImage = vi.fn(async () => dataUri).mockRejectedValueOnce(new Error('offline'));
		const downloader = createImageDownloader({}, fetchImage);

		await expect(downloader('https://example.com/a.png')).rejects.toThrow('offline');
		await expect(downloader('https://example.com/a.png')).resolves.toBe(dataUri);
	});

	test('limits parallel downloads and finishes all of them, including after failures', async () => {
		let active = 0;
		let peak = 0;
		const downloader = createImageDownloader({}, async (url) => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise(resolve => setTimeout(resolve, 1));
			active -= 1;
			if (url.endsWith('3')) throw new Error('HTTP 500');
			return dataUri;
		});

		const results = await Promise.allSettled(
			Array.from({ length: 20 }, (_, index) => downloader(`https://example.com/${index}`))
		);

		expect(peak).toBe(6);
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(18);
	});
});
