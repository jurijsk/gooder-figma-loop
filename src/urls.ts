/**
 * Parse Figma URLs copied from the browser / Figma app into a `fileKey` and (optionally) a list of node ids, so the CLI can accept a URL as a single trailing positional in place of `--file` +
 * `--ids`.
 *
 * Supported URL shapes: https://www.figma.com/design/:fileKey/:fileName?node-id=:id https://www.figma.com/design/:fileKey/branch/:branchKey/:fileName?node-id=:id
 * https://www.figma.com/file/:fileKey/... (legacy /file/ path) https://www.figma.com/board/:fileKey/... (FigJam) https://www.figma.com/make/:fileKey/... (Figma Make)
 *
 * The `node-id` query parameter uses dash form (`87-3137`) in URLs; we normalize to colon form (`87:3137`) for the REST API. Multiple ids in a single URL are supported via comma-separated
 * `node-id=a,b`.
 */

import { normalizeNodeId } from './naming.js';

export type FigmaUrlKind = 'design' | 'file' | 'board' | 'make';

export interface ParsedFigmaUrl {
	fileKey: string;
	nodeIds: string[];
	kind: FigmaUrlKind;
	branchKey?: string;
	fileName?: string;
}

export function isFigmaUrl(input: string): boolean {
	try {
		const u = new URL(input);
		return /(^|\.)figma\.com$/i.test(u.hostname);
	} catch {
		return false;
	}
}

export function parseFigmaUrl(input: string): ParsedFigmaUrl | null {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return null;
	}
	if (!/(^|\.)figma\.com$/i.test(url.hostname)) return null;

	const parts = url.pathname.split('/').filter(Boolean);
	if (parts.length < 2) return null;
	const kindRaw = parts[0]!.toLowerCase();
	if (kindRaw !== 'design' && kindRaw !== 'file' && kindRaw !== 'board' && kindRaw !== 'make') return null;

	let fileKey = parts[1]!;
	let branchKey: string | undefined;
	let nameIdx = 2;
	// /design/:fileKey/branch/:branchKey/:fileName — branch key supersedes file key.
	if (parts[2] === 'branch' && parts[3]) {
		branchKey = parts[3];
		fileKey = parts[3]!;
		nameIdx = 4;
	}
	const fileName = parts[nameIdx];

	const nodeRaw = url.searchParams.get('node-id') ?? url.searchParams.get('nodeId');
	const nodeIds = nodeRaw
		? nodeRaw
				.split(',')
				.map((s) => normalizeNodeId(s.trim()))
				.filter(Boolean)
		: [];

	return { fileKey, nodeIds, kind: kindRaw, branchKey, fileName };
}

const ID_RE = /^[IL]?-?\d+[:-]-?\d+(?:;[IL]?-?\d+[:-]-?\d+)*$/;

/** Detect whether a string looks like one or more Figma node ids, comma-separated. Accepts both `a:b` and `a-b` forms. `I108:2937;84:29448` style nested ids are also accepted as a single token. */
export function looksLikeNodeIds(input: string): boolean {
	const tokens = input
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return tokens.length > 0 && tokens.every((t) => ID_RE.test(t));
}
