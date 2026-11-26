import { describe, expect, it, vi } from 'vitest';
import { FigmaClient, createFigmaClient } from '../../src/client.js';
import { FigmaApiError } from '../../src/errors.js';

function mockResponse(body: unknown, init: { ok?: boolean; status?: number; text?: string } = {}): Response {
	const ok = init.ok ?? true;
	const status = init.status ?? 200;
	return {
		ok,
		status,
		json: async () => body,
		text: async () => init.text ?? JSON.stringify(body),
	} as unknown as Response;
}

function makeClient(fetchImpl: typeof fetch, fileKey = 'FILE') {
	return new FigmaClient({
		token: 'TKN',
		fileKey,
		fetch: fetchImpl,
		retry: { maxAttempts: 2, baseDelayMs: 1, sleep: () => Promise.resolve() },
	});
}

describe('FigmaClient construction', () => {
	it('throws without a token', () => {
		expect(() => new FigmaClient({ token: '' })).toThrow(/token/i);
	});

	it('createFigmaClient is a thin factory', () => {
		const c = createFigmaClient({ token: 'x' });
		expect(c).toBeInstanceOf(FigmaClient);
	});
});

describe('FigmaClient.getFile', () => {
	it('hits /v1/files/:key and sends the token header', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ document: { id: '0:0', name: 'root', type: 'DOCUMENT' } }));
		const client = makeClient(fetchImpl);
		await client.getFile();
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe('https://api.figma.com/v1/files/FILE');
		expect(init.headers['X-Figma-Token']).toBe('TKN');
	});

	it('appends ids and depth as query params', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({}));
		await makeClient(fetchImpl).getFile(undefined, { ids: ['750:2556', '87:3137'], depth: 2 });
		const [url] = fetchImpl.mock.calls[0];
		expect(url).toMatch(/ids=750%3A2556%2C87%3A3137/);
		expect(url).toMatch(/depth=2/);
	});

	it('requires a fileKey when none was configured', async () => {
		const fetchImpl = vi.fn();
		const client = new FigmaClient({ token: 't', fetch: fetchImpl });
		await expect(client.getFile()).rejects.toThrow(/fileKey/);
	});
});

describe('FigmaClient.getNodes', () => {
	it('accepts (ids) shorthand when fileKey is configured', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ nodes: {} }));
		await makeClient(fetchImpl).getNodes(['750:2556']);
		const [url] = fetchImpl.mock.calls[0];
		expect(url).toMatch(/\/v1\/files\/FILE\/nodes\?ids=750%3A2556/);
	});

	it('accepts explicit (fileKey, ids)', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ nodes: {} }));
		await makeClient(fetchImpl).getNodes('OTHER', ['1:2']);
		const [url] = fetchImpl.mock.calls[0];
		expect(url).toContain('/v1/files/OTHER/nodes');
	});

	it('rejects an empty id list', async () => {
		const fetchImpl = vi.fn();
		await expect(makeClient(fetchImpl).getNodes([])).rejects.toThrow(/at least one/);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});

describe('FigmaClient.getImageUrls', () => {
	it('defaults to svg format and passes scale', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ err: null, images: { '1:2': 'https://cdn/x.svg' } }));
		await makeClient(fetchImpl).getImageUrls(['1:2'], { scale: 2 });
		const [url] = fetchImpl.mock.calls[0];
		expect(url).toMatch(/\/v1\/images\/FILE/);
		expect(url).toMatch(/format=svg/);
		expect(url).toMatch(/scale=2/);
	});

	it('supports alternate formats', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ err: null, images: {} }));
		await makeClient(fetchImpl).getImageUrls(['1:2'], { format: 'png' });
		const [url] = fetchImpl.mock.calls[0];
		expect(url).toMatch(/format=png/);
	});
});

describe('FigmaClient error handling', () => {
	it('throws a FigmaApiError for non-ok responses', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({}, { ok: false, status: 403, text: 'forbidden' }));
		const client = new FigmaClient({ token: 't', fileKey: 'F', fetch: fetchImpl, retry: { maxAttempts: 1 } });
		await expect(client.getFile()).rejects.toBeInstanceOf(FigmaApiError);
	});

	it('retries retriable 5xx once per retry setting', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(mockResponse({}, { ok: false, status: 500, text: '' }))
			.mockResolvedValueOnce(mockResponse({ document: {} }));
		const client = makeClient(fetchImpl);
		await client.getFile();
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});
});

describe('FigmaClient.onRawResponse hook', () => {
	it('fires after each successful request with path, url and parsed data', async () => {
		const body = { document: { id: '0:0', name: 'root', type: 'DOCUMENT' } };
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse(body));
		const hook = vi.fn();
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl, onRawResponse: hook });
		await client.getFile();
		expect(hook).toHaveBeenCalledTimes(1);
		const ctx = hook.mock.calls[0][0];
		expect(ctx.path).toBe('/v1/files/FILE');
		expect(ctx.url).toContain('/v1/files/FILE');
		expect(ctx.data).toEqual(body);
	});

	it('does not fire on a failed request', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({}, { ok: false, status: 403, text: 'forbidden' }));
		const hook = vi.fn();
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl, onRawResponse: hook, retry: { maxAttempts: 1 } });
		await expect(client.getFile()).rejects.toBeInstanceOf(FigmaApiError);
		expect(hook).not.toHaveBeenCalled();
	});
});

describe('FigmaClient catalog endpoints', () => {
	it('calls the variables/local endpoint', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ meta: { variables: {}, variableCollections: {} } }));
		await makeClient(fetchImpl).getLocalVariables();
		expect(fetchImpl.mock.calls[0][0]).toContain('/v1/files/FILE/variables/local');
	});

	it('calls components, component_sets, styles', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ meta: {} }));
		const client = makeClient(fetchImpl);
		await client.getComponents();
		await client.getComponentSets();
		await client.getStyles();
		const urls = fetchImpl.mock.calls.map((c: any) => c[0] as string);
		expect(urls[0]).toContain('/components');
		expect(urls[1]).toContain('/component_sets');
		expect(urls[2]).toContain('/styles');
	});
});

describe('FigmaClient comments', () => {
	it('reads the file comments', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ comments: [] }));
		await makeClient(fetchImpl).getComments();
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe('https://api.figma.com/v1/files/FILE/comments');
		expect(init.method).toBe('GET');
	});

	it('posts a reply as JSON with the root comment id', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ id: '99' }));
		const posted = await makeClient(fetchImpl).postComment('Done.', { replyTo: '42' });
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe('https://api.figma.com/v1/files/FILE/comments');
		expect(init.method).toBe('POST');
		expect(init.headers['Content-Type']).toBe('application/json');
		expect(JSON.parse(init.body)).toEqual({ message: 'Done.', comment_id: '42' });
		expect(posted.id).toBe('99');
	});

	it('refuses an empty message before calling Figma', () => {
		const fetchImpl = vi.fn();
		expect(() => makeClient(fetchImpl).postComment('  ')).toThrow(/message/);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('adds and removes a reaction', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse(undefined, { text: '' }));
		const client = makeClient(fetchImpl);
		await client.postCommentReaction('42', ':white_check_mark:');
		await client.deleteCommentReaction('42', ':white_check_mark:');
		const [postUrl, postInit] = fetchImpl.mock.calls[0];
		expect(postUrl).toBe('https://api.figma.com/v1/files/FILE/comments/42/reactions');
		expect(JSON.parse(postInit.body)).toEqual({ emoji: ':white_check_mark:' });
		const [deleteUrl, deleteInit] = fetchImpl.mock.calls[1];
		expect(deleteInit.method).toBe('DELETE');
		expect(deleteUrl).toBe('https://api.figma.com/v1/files/FILE/comments/42/reactions?emoji=%3Awhite_check_mark%3A');
	});

	it('deletes a comment', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({ status: 200, error: false }));
		await makeClient(fetchImpl).deleteComment('42');
		const [url, init] = fetchImpl.mock.calls[0];
		expect(url).toBe('https://api.figma.com/v1/files/FILE/comments/42');
		expect(init.method).toBe('DELETE');
	});
});

/** A write that failed with a 5xx may have landed anyway, and a second attempt would post the reply twice. A 429 is refused before Figma runs the request, so that one is safe to repeat. */
describe('FigmaClient write retries', () => {
	it('does not repeat a POST that failed with a 5xx', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(mockResponse({}, { ok: false, status: 502, text: '' }));
		await expect(makeClient(fetchImpl).postComment('Done.', { replyTo: '42' })).rejects.toBeInstanceOf(FigmaApiError);
		expect(fetchImpl).toHaveBeenCalledTimes(1);
	});

	it('repeats a POST that was rate-limited', async () => {
		const fetchImpl = vi
			.fn()
			.mockResolvedValueOnce(mockResponse({}, { ok: false, status: 429, text: '' }))
			.mockResolvedValueOnce(mockResponse({ id: '99' }));
		await makeClient(fetchImpl).postComment('Done.', { replyTo: '42' });
		expect(fetchImpl).toHaveBeenCalledTimes(2);
	});
});
