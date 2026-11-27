// The exchange between `gooder-figma-loop pull` (Node) and the snippet it hands to an agent, which runs it
// through Figma's MCP tool `use_figma`. The snippet builds the whole dump inside Figma, then answers
// with only the sections whose hash differs from the local dump's, cut into chunks that fit the
// tool's 20 KB result limit. Bundled into that snippet, so no Node or Figma APIs here.

import { hashOf } from './dump-hash.js';

export const PULL_PROTOCOL = 1;

/** The parts of figma_dump.json that are fingerprinted and sent separately. `source` is not one: the CLI supplies the file name. */
export const SECTIONS = ['collections', 'variables', 'styles', 'components', 'unresolved'] as const;
export type SectionName = (typeof SECTIONS)[number];

/** `use_figma` rejects results over 20480 bytes; the rest of this budget is headroom for the response's own fields. */
export const DEFAULT_RESPONSE_BUDGET = 18_000;
const CHUNK_BYTES = 12_000;

export interface PullRequest {
	protocol: typeof PULL_PROTOCOL;
	/** `figma.root.name` reads "Document" under `use_figma`, so the name comes from the CLI. */
	fileName: string;
	/** Section hashes of the local dump. A section whose hash still matches is not sent. */
	known: Partial<Record<SectionName, string>>;
	/** Later rounds: the chunks still missing, each with the section hash it was cut from. */
	want?: { section: SectionName; hash: string; chunks: number[] }[];
	budget?: number;
}

export interface SectionSummary {
	hash: string;
	chunks: number;
}

export interface PullPart {
	section: SectionName;
	chunk: number;
	/** Items of the section: `[key, value]` entries for objects, elements for `components`, the whole value for `unresolved`. */
	data: unknown[];
	/** `hashOf(data)`, computed in Figma, so a copy the agent saved can be checked character for character. */
	sha: string;
}

export interface PullResponse {
	/** First key on purpose: `parsePullResult` finds the response by it inside whatever the agent saved. */
	figmaLoopPull: typeof PULL_PROTOCOL;
	sections: Record<SectionName, SectionSummary>;
	parts: PullPart[];
	/** Chunks that were due but did not fit this response. */
	pending: { section: SectionName; chunks: number[] }[];
	/** Sections whose hash changed since a `want` was planned — Figma was edited mid-pull. */
	stale?: SectionName[];
}

interface DumpLike {
	collections: Record<string, unknown>;
	variables: Record<string, unknown>;
	styles: Record<string, unknown>;
	components?: unknown[];
	_unresolved?: unknown;
}

export function sectionValue(json: DumpLike, section: SectionName): unknown {
	switch (section) {
		case 'components':
			return json.components ?? [];
		case 'unresolved':
			return json._unresolved ?? null;
		default:
			return json[section] ?? {};
	}
}

export function sectionHashes(json: DumpLike): Record<SectionName, string> {
	const out = {} as Record<SectionName, string>;
	for (const s of SECTIONS) out[s] = hashOf(sectionValue(json, s));
	return out;
}

export function itemsOf(section: SectionName, value: unknown): unknown[] {
	if (section === 'unresolved') return [value];
	if (Array.isArray(value)) return value;
	return Object.entries(value as Record<string, unknown>);
}

/** Inverse of `itemsOf`. */
export function fromItems(section: SectionName, items: unknown[]): unknown {
	if (section === 'unresolved') return items[0] ?? null;
	if (section === 'components') return items;
	return Object.fromEntries(items as [string, unknown][]);
}

/** UTF-8 byte length without `TextEncoder`, which the `use_figma` runtime may not have. */
export function utf8Length(s: string): number {
	let n = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x80) n += 1;
		else if (c < 0x800) n += 2;
		else if (c >= 0xd800 && c <= 0xdbff) {
			n += 4;
			i++;
		} else n += 3;
	}
	return n;
}

/** Greedy, order-preserving cut. Deterministic for the same data, so a later round can ask for chunk n and get the same slice. Always at least one chunk, so an empty section still arrives. */
export function chunkItems(items: unknown[], maxBytes = CHUNK_BYTES): unknown[][] {
	const chunks: unknown[][] = [[]];
	let size = 0;
	for (const item of items) {
		const itemSize = utf8Length(JSON.stringify(item));
		const current = chunks[chunks.length - 1]!;
		if (current.length > 0 && size + itemSize > maxBytes) {
			chunks.push([item]);
			size = itemSize;
		} else {
			current.push(item);
			size += itemSize;
		}
	}
	return chunks;
}

/** Figma side: answer a request from a freshly built dump. Pure, so the whole exchange can be tested without Figma. */
export function respond(json: DumpLike, request: PullRequest): PullResponse {
	const budget = request.budget ?? DEFAULT_RESPONSE_BUDGET;
	const sections = {} as Record<SectionName, SectionSummary>;
	const chunksBySection = {} as Record<SectionName, unknown[][]>;
	for (const s of SECTIONS) {
		const value = sectionValue(json, s);
		chunksBySection[s] = chunkItems(itemsOf(s, value));
		sections[s] = { hash: hashOf(value), chunks: chunksBySection[s].length };
	}

	const due: { section: SectionName; chunks: number[] }[] = [];
	const stale: SectionName[] = [];
	if (request.want) {
		for (const w of request.want) {
			if (sections[w.section].hash !== w.hash) stale.push(w.section);
			else due.push({ section: w.section, chunks: w.chunks });
		}
	} else {
		for (const s of SECTIONS) {
			if (request.known[s] !== sections[s].hash) due.push({ section: s, chunks: chunksBySection[s].map((_, i) => i) });
		}
	}

	const response: PullResponse = { figmaLoopPull: PULL_PROTOCOL, sections, parts: [], pending: [] };
	if (stale.length) {
		response.stale = stale;
		return response;
	}

	let used = utf8Length(JSON.stringify(response)) + 200;
	for (const d of due) {
		const left: number[] = [];
		for (const chunk of d.chunks) {
			const data = chunksBySection[d.section][chunk];
			if (!data) continue;
			const part: PullPart = { section: d.section, chunk, data, sha: hashOf(data) };
			const size = utf8Length(JSON.stringify(part)) + 1;
			// The first part always goes, so a single oversized chunk still makes progress.
			if (response.parts.length === 0 || used + size <= budget) {
				response.parts.push(part);
				used += size;
			} else {
				left.push(chunk);
			}
		}
		if (left.length) response.pending.push({ section: d.section, chunks: left });
	}
	return response;
}
