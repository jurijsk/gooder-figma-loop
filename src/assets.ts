import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import { FigmaApiError, withRetry, type RetryOptions } from './errors.js';
import type { FigmaClient, GetImagesOptions } from './client.js';
import { resolveExportName, slugifyIconName } from './naming.js';
import { transformSvg, type TransformMode, type TransformOptions } from './transform-svg.js';

export interface DownloadOptions {
	fetch?: typeof fetch;
	retry?: RetryOptions;
}

export async function downloadAssetToBuffer(url: string, opts: DownloadOptions = {}): Promise<Buffer> {
	const fetchImpl = opts.fetch ?? globalThis.fetch;
	return withRetry(async () => {
		const res = await fetchImpl(url);
		if (!res.ok) {
			const body = await res.text().catch(() => '');
			throw new FigmaApiError(url, res.status, body);
		}
		return Buffer.from(await res.arrayBuffer());
	}, opts.retry ?? {});
}

export async function downloadAsset(url: string, dest: string, opts: DownloadOptions = {}): Promise<void> {
	await mkdir(dirname(dest), { recursive: true });
	const buffer = await downloadAssetToBuffer(url, opts);
	await writeFile(dest, buffer);
}

export interface ExportSvgOptions extends GetImagesOptions {
	fileKey?: string;
	nameFn?: (id: string) => Promise<string> | string;
	ext?: string;
	download?: DownloadOptions;
	/** Post-process each SVG with `transformSvg`. Pass a mode string for defaults, or full options. Required data (node tree + styles) is fetched automatically. */
	transform?: TransformMode | TransformOptions;
}

export interface ExportSvgResult {
	id: string;
	name: string;
	path: string;
	url: string;
	changes?: string[];
	warnings?: string[];
}

export async function exportNodesAsSvg(client: FigmaClient, ids: string[], destDir: string, opts: ExportSvgOptions = {}): Promise<ExportSvgResult[]> {
	if (!ids.length) return [];
	const fileKey = opts.fileKey ?? client.fileKey;
	if (!fileKey) throw new Error('exportNodesAsSvg requires a fileKey (on client or in opts)');

	const ext = opts.ext ?? opts.format ?? 'svg';
	const imageResp = await client.getImageUrls(fileKey, ids, { format: 'svg', ...opts });
	if (imageResp.err) throw new Error(`Figma images render error: ${imageResp.err}`);

	const transformOpts = normalizeTransformOption(opts.transform);
	const needsNodes = transformOpts !== null || opts.nameFn === undefined;
	const nodesResp: GetFileNodesResponse | undefined = needsNodes ? await client.getNodes(fileKey, ids) : undefined;

	await mkdir(destDir, { recursive: true });
	const download: DownloadOptions = {
		fetch: opts.download?.fetch ?? client.fetchImpl,
		retry: opts.download?.retry ?? client.retry,
	};

	const results: ExportSvgResult[] = [];
	for (const id of ids) {
		const url = imageResp.images[id];
		if (!url) throw new Error(`Figma did not return a rendered URL for node ${id}`);

		const rawName = opts.nameFn ? await opts.nameFn(id) : resolveExportName(nodesResp?.nodes[id]);
		const slug = slugifyIconName(rawName);
		const path = join(destDir, `${slug}.${ext}`);

		const buffer = await downloadAssetToBuffer(url, download);
		let svg = buffer.toString('utf8');
		let changes: string[] | undefined;
		let warnings: string[] | undefined;

		if (transformOpts) {
			const entry = nodesResp?.nodes[id];
			if (!entry) throw new Error(`node ${id} missing from nodes response; cannot transform`);
			const result = transformSvg(svg, { node: entry.document, styles: entry.styles as Record<string, { name: string; styleType?: string }> | undefined }, transformOpts);
			svg = result.svg;
			changes = result.changes;
			warnings = result.warnings;
		}

		await writeFile(path, svg, 'utf8');
		results.push({ id, name: slug, path, url, changes, warnings });
	}
	return results;
}

function normalizeTransformOption(input: ExportSvgOptions['transform']): TransformOptions | null {
	if (input === undefined || input === null) return null;
	if (input === 'off') return null;
	if (typeof input === 'string') return { mode: input };
	return input;
}
