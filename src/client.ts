import { FigmaApiError, withRetry, type RetryOptions } from './errors.js';
import type {
	GetFileResponse,
	GetFileNodesResponse,
	GetFileComponentsResponse,
	GetFileComponentSetsResponse,
	GetFileStylesResponse,
	GetLocalVariablesResponse,
	GetImagesResponse,
	GetCommentsResponse,
	PostCommentResponse,
	PostCommentRequestBody,
} from '@figma/rest-api-spec';

export interface RawResponseContext {
	path: string;
	url: string;
	data: unknown;
}

export interface FigmaClientOptions {
	token: string;
	fileKey?: string;
	baseUrl?: string;
	fetch?: typeof fetch;
	retry?: RetryOptions;
	onRawResponse?: (ctx: RawResponseContext) => void | Promise<void>;
}

export interface GetImagesOptions {
	format?: 'svg' | 'png' | 'jpg' | 'pdf';
	scale?: number;
	svgIncludeId?: boolean;
	svgSimplifyStroke?: boolean;
	useAbsoluteBounds?: boolean;
}

export interface GetFileOptions {
	ids?: string[];
	depth?: number;
	geometry?: 'paths';
}

export interface GetNodesOptions {
	depth?: number;
	geometry?: 'paths';
}

export interface PostCommentOptions {
	/** Id of the root comment to reply to. Figma refuses a reply to a reply. */
	replyTo?: string;
	fileKey?: string;
}

interface RequestInit {
	method?: 'GET' | 'POST' | 'DELETE';
	params?: URLSearchParams;
	body?: unknown;
}

export class FigmaClient {
	private readonly token: string;
	private readonly baseUrl: string;
	private readonly onRawResponse: ((ctx: RawResponseContext) => void | Promise<void>) | undefined;
	readonly fetchImpl: typeof fetch;
	readonly retry: RetryOptions;
	readonly fileKey: string | undefined;

	constructor(opts: FigmaClientOptions) {
		if (!opts.token) throw new Error('FigmaClient requires a token');
		this.token = opts.token;
		this.baseUrl = (opts.baseUrl ?? 'https://api.figma.com').replace(/\/$/, '');
		this.fetchImpl = opts.fetch ?? globalThis.fetch;
		this.retry = opts.retry ?? {};
		this.fileKey = opts.fileKey;
		this.onRawResponse = opts.onRawResponse;
	}

	async getFile(fileKey: string = this.requireFileKey(), opts: GetFileOptions = {}): Promise<GetFileResponse> {
		const params = new URLSearchParams();
		if (opts.ids?.length) params.set('ids', opts.ids.join(','));
		if (opts.depth !== undefined) params.set('depth', String(opts.depth));
		if (opts.geometry) params.set('geometry', opts.geometry);
		return this.request<GetFileResponse>(`/v1/files/${fileKey}`, params);
	}

	async getNodes(fileKey: string, ids: string[], opts?: GetNodesOptions): Promise<GetFileNodesResponse>;
	async getNodes(ids: string[], opts?: GetNodesOptions): Promise<GetFileNodesResponse>;
	async getNodes(fileKeyOrIds: string | string[], idsOrOpts?: string[] | GetNodesOptions, maybeOpts?: GetNodesOptions): Promise<GetFileNodesResponse> {
		let fileKey: string;
		let ids: string[];
		let opts: GetNodesOptions;
		if (Array.isArray(fileKeyOrIds)) {
			fileKey = this.requireFileKey();
			ids = fileKeyOrIds;
			opts = (idsOrOpts as GetNodesOptions) ?? {};
		} else {
			fileKey = fileKeyOrIds;
			ids = idsOrOpts as string[];
			opts = maybeOpts ?? {};
		}
		if (!ids.length) throw new Error('getNodes requires at least one id');
		const params = new URLSearchParams({ ids: ids.join(',') });
		if (opts.depth !== undefined) params.set('depth', String(opts.depth));
		if (opts.geometry) params.set('geometry', opts.geometry);
		return this.request<GetFileNodesResponse>(`/v1/files/${fileKey}/nodes`, params);
	}

	getComponents(fileKey: string = this.requireFileKey()): Promise<GetFileComponentsResponse> {
		return this.request<GetFileComponentsResponse>(`/v1/files/${fileKey}/components`);
	}

	getComponentSets(fileKey: string = this.requireFileKey()): Promise<GetFileComponentSetsResponse> {
		return this.request<GetFileComponentSetsResponse>(`/v1/files/${fileKey}/component_sets`);
	}

	getStyles(fileKey: string = this.requireFileKey()): Promise<GetFileStylesResponse> {
		return this.request<GetFileStylesResponse>(`/v1/files/${fileKey}/styles`);
	}

	getLocalVariables(fileKey: string = this.requireFileKey()): Promise<GetLocalVariablesResponse> {
		return this.request<GetLocalVariablesResponse>(`/v1/files/${fileKey}/variables/local`);
	}

	async getImageUrls(fileKey: string, ids: string[], opts?: GetImagesOptions): Promise<GetImagesResponse>;
	async getImageUrls(ids: string[], opts?: GetImagesOptions): Promise<GetImagesResponse>;
	async getImageUrls(fileKeyOrIds: string | string[], idsOrOpts?: string[] | GetImagesOptions, maybeOpts?: GetImagesOptions): Promise<GetImagesResponse> {
		let fileKey: string;
		let ids: string[];
		let opts: GetImagesOptions;
		if (Array.isArray(fileKeyOrIds)) {
			fileKey = this.requireFileKey();
			ids = fileKeyOrIds;
			opts = (idsOrOpts as GetImagesOptions) ?? {};
		} else {
			fileKey = fileKeyOrIds;
			ids = idsOrOpts as string[];
			opts = maybeOpts ?? {};
		}
		if (!ids.length) throw new Error('getImageUrls requires at least one id');
		const params = new URLSearchParams({ ids: ids.join(',') });
		params.set('format', opts.format ?? 'svg');
		if (opts.scale !== undefined) params.set('scale', String(opts.scale));
		if (opts.svgIncludeId !== undefined) params.set('svg_include_id', String(opts.svgIncludeId));
		if (opts.svgSimplifyStroke !== undefined) params.set('svg_simplify_stroke', String(opts.svgSimplifyStroke));
		if (opts.useAbsoluteBounds !== undefined) params.set('use_absolute_bounds', String(opts.useAbsoluteBounds));
		return this.request<GetImagesResponse>(`/v1/images/${fileKey}`, params);
	}

	getComments(fileKey: string = this.requireFileKey()): Promise<GetCommentsResponse> {
		return this.request<GetCommentsResponse>(`/v1/files/${fileKey}/comments`);
	}

	postComment(message: string, opts: PostCommentOptions = {}): Promise<PostCommentResponse> {
		if (!message.trim()) throw new Error('postComment requires a message');
		const fileKey = opts.fileKey ?? this.requireFileKey();
		const body: PostCommentRequestBody = { message };
		if (opts.replyTo) body.comment_id = opts.replyTo;
		return this.request<PostCommentResponse>(`/v1/files/${fileKey}/comments`, { method: 'POST', body });
	}

	async deleteComment(commentId: string, fileKey: string = this.requireFileKey()): Promise<void> {
		await this.request(`/v1/files/${fileKey}/comments/${encodeURIComponent(commentId)}`, { method: 'DELETE' });
	}

	/** `emoji` is a shortcode such as `:white_check_mark:` or `:+1:`. */
	async postCommentReaction(commentId: string, emoji: string, fileKey: string = this.requireFileKey()): Promise<void> {
		await this.request(`/v1/files/${fileKey}/comments/${encodeURIComponent(commentId)}/reactions`, { method: 'POST', body: { emoji } });
	}

	async deleteCommentReaction(commentId: string, emoji: string, fileKey: string = this.requireFileKey()): Promise<void> {
		await this.request(`/v1/files/${fileKey}/comments/${encodeURIComponent(commentId)}/reactions`, {
			method: 'DELETE',
			params: new URLSearchParams({ emoji }),
		});
	}

	private requireFileKey(): string {
		if (!this.fileKey) throw new Error('fileKey not configured on client; pass one to the method');
		return this.fileKey;
	}

	private async request<T>(path: string, paramsOrInit?: URLSearchParams | RequestInit): Promise<T> {
		const init: RequestInit = paramsOrInit instanceof URLSearchParams ? { params: paramsOrInit } : (paramsOrInit ?? {});
		const method = init.method ?? 'GET';
		const params = init.params;
		const qs = params && params.toString() ? `?${params.toString()}` : '';
		const url = `${this.baseUrl}${path}${qs}`;
		const headers: Record<string, string> = { 'X-Figma-Token': this.token, Accept: 'application/json' };
		if (init.body !== undefined) headers['Content-Type'] = 'application/json';
		// A write that failed with a 5xx may still have landed, so only a 429 (refused before it ran) is retried.
		const retry = method === 'GET' ? this.retry : { ...this.retry, retriable: (status: number) => status === 429 };
		const data = await withRetry(async () => {
			const res = await this.fetchImpl(url, {
				method,
				headers,
				body: init.body === undefined ? undefined : JSON.stringify(init.body),
			});
			if (!res.ok) {
				const body = await res.text().catch(() => '');
				throw new FigmaApiError(url, res.status, body);
			}
			if (method === 'GET') return (await res.json()) as T;
			const text = await res.text();
			return (text ? JSON.parse(text) : undefined) as T;
		}, retry);
		if (this.onRawResponse) {
			await this.onRawResponse({ path, url, data });
		}
		return data;
	}
}

export function createFigmaClient(opts: FigmaClientOptions): FigmaClient {
	return new FigmaClient(opts);
}
