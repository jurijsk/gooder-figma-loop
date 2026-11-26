/**
 * `figma-loop pull` — refresh `figma_dump.json` from Figma without the plugin, through any agent connected to Figma's MCP server.
 *
 * Figma's remote MCP server admits only allowlisted clients, so this program cannot call it; an agent can. The command therefore runs in rounds: each run either finishes, or writes a snippet and
 * tells the agent to pass it to the MCP tool `use_figma`, save the result to a given file, and run the command again. The snippet (plugin/pull-entry.ts, bundled to dist/pull-snippet.js) builds the
 * dump inside Figma and returns only the sections whose hash differs from the local dump's, in chunks under the tool's 20 KB result limit. Every chunk carries a checksum computed in Figma, so a copy
 * the agent saved through the model is verified before it is used.
 *
 * State between rounds lives in `<temp dir>/figma-loop-pull/` and is removed when the pull finishes.
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { contentHashOf, hashOf } from './dump-hash.js';
import { defaultDesignTokensPath, figmaLoopTempDir, type DesignTokens } from './design-tokens.js';
import { kebabToSnake } from './naming.js';
import { PULL_PROTOCOL, SECTIONS, fromItems, sectionHashes, sectionValue, type PullRequest, type PullResponse, type SectionName, type SectionSummary } from './pull-protocol.js';
import { emitTokensCss } from './raw-css-emitter.js';

/** `use_figma` accepts at most this many characters of code. */
const CODE_MAX_CHARS = 50_000;
/** An unfinished pull older than this is abandoned rather than resumed. */
const STATE_MAX_AGE_MS = 60 * 60 * 1000;
const SNIPPET_GLOBAL = '__figmaLoopPull';

export interface PullOptions {
	/** File key given on the command line (`--file` or a URL). Differing from an unfinished pull's key starts a new pull. */
	fileKey?: string;
	/** File key from the environment, used only when starting a pull. */
	defaultFileKey?: string;
	/** File name from a URL; used only when no earlier dump supplies one. */
	fileName?: string;
	/** Also rewrite this raw-CSS mirror (`emitTokensCss`) when the dump changes. */
	rawCss?: string;
	restart?: boolean;
	/** How to run this command again, quoted in the next-step text. */
	rerun: string;
	/** Loads the bundled snippet; defaults to dist/pull-snippet.js beside this module. */
	loadSnippet?: () => Promise<string>;
	now?: () => Date;
}

interface PullState {
	version: 1;
	startedAt: string;
	fileKey: string;
	fileName: string;
	rawCss?: string;
	/** `hashOf` the local dump when the pull started, or null without one. The dump must not change while the pull runs. */
	baseHash: string | null;
	known: Partial<Record<SectionName, string>>;
	/** The round whose result is awaited. */
	round: number;
	/** Figma's section hashes, from the first result. */
	sections?: Record<SectionName, SectionSummary>;
	/** Chunks received so far: section → chunk index → items. */
	received: Partial<Record<SectionName, Record<string, unknown[]>>>;
}

interface LocalDump {
	json: DesignTokens;
	raw: string;
}

type Log = (line: string) => void;

export function pullDir(): string {
	return join(figmaLoopTempDir(), 'figma-loop-pull');
}

export async function runPull(opts: PullOptions, log: Log): Promise<number> {
	const now = opts.now ?? (() => new Date());
	let state = opts.restart ? undefined : await readState();
	if (state) {
		const expired = now().getTime() - Date.parse(state.startedAt) > STATE_MAX_AGE_MS;
		const otherFile = opts.fileKey !== undefined && opts.fileKey !== state.fileKey;
		if (expired || otherFile) {
			log('An earlier pull was left unfinished; starting a new one.');
			state = undefined;
		}
	}
	if (!state) return start(opts, log, now);
	if (opts.rawCss) state.rawCss = opts.rawCss;
	return proceed(state, opts, log, now);
}

async function start(opts: PullOptions, log: Log, now: () => Date, carry?: PullState): Promise<number> {
	const old = await readLocalDump();
	const fileKey = carry?.fileKey ?? opts.fileKey ?? opts.defaultFileKey;
	if (!fileKey) {
		log('ERROR: no Figma file key. Pass the file URL (`pull <url>`) or `--file <key>`, or set FIGMA_FILE_KEY.');
		return 1;
	}
	const fileName = carry?.fileName ?? old?.json.source?.fileName ?? opts.fileName ?? fileKey;
	const state: PullState = {
		version: 1,
		startedAt: now().toISOString(),
		fileKey,
		fileName,
		baseHash: old ? hashOf(old.json) : null,
		known: old ? sectionHashes(old.json) : {},
		round: 1,
		received: {},
	};
	const rawCss = carry?.rawCss ?? opts.rawCss;
	if (rawCss) state.rawCss = rawCss;
	await rm(pullDir(), { recursive: true, force: true });
	await mkdir(pullDir(), { recursive: true });
	return nextRound(state, { protocol: PULL_PROTOCOL, fileName, known: state.known }, opts, log);
}

async function proceed(state: PullState, opts: PullOptions, log: Log, now: () => Date): Promise<number> {
	const resultPath = join(pullDir(), `result-${state.round}.json`);
	if (!existsSync(resultPath)) {
		if (!existsSync(requestPath(state.round))) return start(opts, log, now, state);
		printNextStep(state, (await readFile(requestPath(state.round), 'utf8')).length, opts, log);
		return 0;
	}

	const text = await readFile(resultPath, 'utf8');
	const response = parsePullResult(text);
	if (!response) {
		log(`ERROR: ${rel(resultPath)} holds no figma-loop result. It starts with:`);
		log(`  ${text.trim().slice(0, 300).replace(/\s+/g, ' ')}`);
		log(`If use_figma reported an error, fix its cause, call it again with the same code, save the new result to ${rel(resultPath)}, and run \`${opts.rerun}\` again.`);
		return 1;
	}
	const corrupt = response.parts.filter((p) => hashOf(p.data) !== p.sha);
	if (corrupt.length) {
		log(`ERROR: ${rel(resultPath)} differs from what Figma sent: ${corrupt.length} of ${response.parts.length} parts fail their checksum.`);
		log(`Save the tool's result again exactly as returned (or call use_figma again with the same code), then run \`${opts.rerun}\` again.`);
		return 1;
	}

	const changedSince = response.stale ?? (state.sections ? SECTIONS.filter((s) => state.sections![s].hash !== response.sections[s].hash) : []);
	if (changedSince.length) {
		log(`Figma changed during the pull (${changedSince.join(', ')}); starting over.`);
		return start(opts, log, now, state);
	}
	state.sections ??= response.sections;

	for (const part of response.parts) {
		(state.received[part.section] ??= {})[String(part.chunk)] = part.data;
	}
	const missing = missingChunks(state);
	if (missing.length === 0) return finish(state, opts, log, now);

	state.round++;
	return nextRound(
		state,
		{
			protocol: PULL_PROTOCOL,
			fileName: state.fileName,
			known: state.known,
			want: missing.map((m) => ({ section: m.section, hash: state.sections![m.section].hash, chunks: m.chunks })),
		},
		opts,
		log,
	);
}

function changedSections(state: PullState): SectionName[] {
	return SECTIONS.filter((s) => state.sections![s].hash !== state.known[s]);
}

function missingChunks(state: PullState): { section: SectionName; chunks: number[] }[] {
	const out: { section: SectionName; chunks: number[] }[] = [];
	for (const s of changedSections(state)) {
		const have = state.received[s] ?? {};
		const chunks: number[] = [];
		for (let i = 0; i < state.sections![s].chunks; i++) if (!(String(i) in have)) chunks.push(i);
		if (chunks.length) out.push({ section: s, chunks });
	}
	return out;
}

async function nextRound(state: PullState, request: PullRequest, opts: PullOptions, log: Log): Promise<number> {
	const snippet = await (opts.loadSnippet ?? loadBundledSnippet)();
	const code = `${snippet}\nreturn await ${SNIPPET_GLOBAL}.run(${JSON.stringify(request)});\n`;
	if (code.length > CODE_MAX_CHARS) {
		log(`ERROR: the snippet is ${code.length} characters; use_figma accepts at most ${CODE_MAX_CHARS}.`);
		return 1;
	}
	await writeFile(requestPath(state.round), code);
	await writeState(state);
	printNextStep(state, code.length, opts, log);
	return 0;
}

function printNextStep(state: PullState, codeLength: number, opts: PullOptions, log: Log): void {
	const resultPath = join(pullDir(), `result-${state.round}.json`);
	log(`NEXT STEP (round ${state.round}): call the Figma MCP tool \`use_figma\` with`);
	log(`  fileKey:     ${state.fileKey}`);
	log(`  description: figma-loop pull, round ${state.round} (read-only)`);
	log(`  code:        the full contents of ${rel(requestPath(state.round))} (${(codeLength / 1024).toFixed(1)} KB), unchanged`);
	log(`Save the tool's result, unchanged, to ${rel(resultPath)} — or, if the tool reports an error, its error text.`);
	log(`Then run \`${opts.rerun}\` again.`);
}

async function finish(state: PullState, opts: PullOptions, log: Log, now: () => Date): Promise<number> {
	const old = await readLocalDump();
	if ((old ? hashOf(old.json) : null) !== state.baseHash) {
		log(`${rel(defaultDesignTokensPath())} changed while the pull ran; starting over.`);
		return start(opts, log, now, state);
	}

	const changed = changedSections(state);
	const values = {} as Record<SectionName, unknown>;
	for (const s of SECTIONS) {
		if (!changed.includes(s)) {
			values[s] = sectionValue(old!.json, s);
			continue;
		}
		const chunks = state.received[s]!;
		const items = Array.from({ length: state.sections![s].chunks }, (_, i) => chunks[String(i)]!).flat();
		values[s] = fromItems(s, items);
		if (hashOf(values[s]) !== state.sections![s].hash) {
			log(`ERROR: the ${s} assembled from the saved results do not match Figma's hash; starting over.`);
			return start(opts, log, now, state);
		}
	}

	const renamed = old !== undefined && old.json.source?.fileName !== state.fileName;
	const dumpPath = defaultDesignTokensPath();
	if (changed.length === 0 && !renamed) {
		log(`DONE: ${rel(dumpPath)} is up to date with Figma (content hash ${old!.json._contentHash ?? contentHashOf(old!.json)}).`);
		if (state.rawCss) log(`  ${rel(state.rawCss)}: ${(await syncRawCss(state.rawCss, old!.json)) ? 'rewritten to match the dump' : 'unchanged'}`);
		await rm(pullDir(), { recursive: true, force: true });
		return 0;
	}

	const json: DesignTokens = {
		_generatedAt: now().toISOString(),
		source: { fileName: state.fileName },
		collections: values.collections as DesignTokens['collections'],
		variables: values.variables as DesignTokens['variables'],
		styles: values.styles as DesignTokens['styles'],
		components: values.components as DesignTokens['components'],
	};
	if (values.unresolved) json._unresolved = values.unresolved as DesignTokens['_unresolved'];
	json._contentHash = contentHashOf(json);
	await writeFile(dumpPath, JSON.stringify(json, null, indentOf(old?.raw)) + '\n');

	log(`DONE: ${rel(dumpPath)} updated from Figma (content hash ${old?.json._contentHash ?? 'none'} → ${json._contentHash}).`);
	for (const line of describeChanges(old?.json, json, changed)) log(`  ${line}`);
	if (state.rawCss) log(`  ${rel(state.rawCss)}: ${(await syncRawCss(state.rawCss, json)) ? 'rewritten' : 'unchanged'}`);
	for (const line of warnings(json)) log(line);
	await rm(pullDir(), { recursive: true, force: true });
	return 0;
}

/** Rewrite the raw-CSS mirror when it differs from what the dump emits. Returns whether it was written. */
async function syncRawCss(path: string, json: DesignTokens): Promise<boolean> {
	const css = emitTokensCss(json);
	const existing = existsSync(path) ? await readFile(path, 'utf8') : undefined;
	if (existing === css) return false;
	await writeFile(path, css);
	return true;
}

function describeChanges(before: DesignTokens | undefined, after: DesignTokens, changed: SectionName[]): string[] {
	const lines: string[] = [];
	for (const s of changed) {
		if (s === 'collections' || s === 'variables' || s === 'styles') {
			type Entries = Record<string, { figmaName?: string; name?: string }>;
			const a = (before?.[s] ?? {}) as Entries;
			const b = after[s] as Entries;
			// Variables are named by `figmaName`, styles by `name`, collections by their key.
			const name = (map: Entries, key: string) => map[key]?.figmaName ?? map[key]?.name ?? key;
			const added = Object.keys(b).filter((k) => !(k in a));
			const removed = Object.keys(a).filter((k) => !(k in b));
			const edited = Object.keys(b).filter((k) => k in a && hashOf(a[k]) !== hashOf(b[k]));
			const parts = [
				added.length ? `${added.length} added (${listNames(added.map((k) => name(b, k)))})` : '',
				removed.length ? `${removed.length} removed (${listNames(removed.map((k) => name(a, k)))})` : '',
				edited.length ? `${edited.length} changed (${listNames(edited.map((k) => name(b, k)))})` : '',
			].filter(Boolean);
			lines.push(`${s}: ${parts.join(', ')}`);
		} else if (s === 'components') {
			const a = new Map((before?.components ?? []).map((c) => [c.id, c]));
			const b = after.components ?? [];
			const added = b.filter((c) => !a.has(c.id)).map((c) => c.name);
			const removedCount = a.size - b.filter((c) => a.has(c.id)).length;
			lines.push(
				`components: ${b.length} (${[added.length ? `${added.length} added: ${listNames(added)}` : '', removedCount ? `${removedCount} removed` : '', !added.length && !removedCount ? 'renamed or reordered' : ''].filter(Boolean).join(', ')})`,
			);
		} else {
			const u = after._unresolved;
			lines.push(`unresolved bindings: ${u ? u.variables.length + u.styles.length : 0}`);
		}
	}
	return lines;
}

function listNames(names: string[], max = 8): string {
	return names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')}, …`;
}

function warnings(json: DesignTokens): string[] {
	const lines: string[] = [];
	const kebab = Object.values(json.variables)
		.map((v) => v.figmaName)
		.filter((name) => kebabToSnake(name.trim().replace(/^base_/, '')).wasFixed);
	if (kebab.length) lines.push(`Warning: ${kebab.length} variable names use '-', which must be '_' (rename in Figma): ${listNames(kebab)}`);
	const u = json._unresolved;
	const dangling = u ? u.variables.length + u.styles.length : 0;
	if (dangling) lines.push(`Warning: ${dangling} bindings point at deleted variables or styles (listed in _unresolved; lint reports them).`);
	return lines;
}

/**
 * Find the pull response in whatever the agent saved: the bare JSON, the JSON as a string, an MCP tool result (`{ content: [{ type: 'text', text }] }`), or the JSON embedded in surrounding text.
 * Returns undefined when there is none.
 */
export function parsePullResult(text: string): PullResponse | undefined {
	const trimmed = text.replace(/^﻿/, '').trim();
	const found = unwrap(tryParse(trimmed), 0);
	if (found) return found;
	const start = trimmed.search(/\{\s*"figmaLoopPull"/);
	if (start < 0) return undefined;
	for (let end = trimmed.lastIndexOf('}'); end > start; end = trimmed.lastIndexOf('}', end - 1)) {
		const candidate = unwrap(tryParse(trimmed.slice(start, end + 1)), 0);
		if (candidate) return candidate;
	}
	return undefined;
}

function tryParse(s: string): unknown {
	try {
		return JSON.parse(s);
	} catch {
		return undefined;
	}
}

function unwrap(value: unknown, depth: number): PullResponse | undefined {
	if (depth > 4 || value === null || value === undefined) return undefined;
	if (typeof value === 'string') return unwrap(tryParse(value), depth + 1);
	if (Array.isArray(value)) {
		for (const item of value) {
			const found = unwrap(item, depth + 1);
			if (found) return found;
		}
		return undefined;
	}
	if (typeof value !== 'object') return undefined;
	const obj = value as Record<string, unknown>;
	if (obj.figmaLoopPull === PULL_PROTOCOL && isResponseShape(obj)) return obj as unknown as PullResponse;
	for (const key of ['content', 'text', 'result', 'structuredContent']) {
		if (key in obj) {
			const found = unwrap(obj[key], depth + 1);
			if (found) return found;
		}
	}
	return undefined;
}

function isResponseShape(obj: Record<string, unknown>): boolean {
	const sections = obj.sections as Record<string, { hash?: unknown; chunks?: unknown }> | undefined;
	return (
		typeof sections === 'object' &&
		sections !== null &&
		SECTIONS.every((s) => typeof sections[s]?.hash === 'string' && typeof sections[s]?.chunks === 'number') &&
		Array.isArray(obj.parts) &&
		Array.isArray(obj.pending)
	);
}

async function readLocalDump(): Promise<LocalDump | undefined> {
	const path = defaultDesignTokensPath();
	if (!existsSync(path)) return undefined;
	const raw = await readFile(path, 'utf8');
	const json = JSON.parse(raw) as DesignTokens & { _stub?: boolean };
	return json._stub ? undefined : { json, raw };
}

/** Keep the dump's existing indentation, so a pull does not reformat the whole file; tabs (as the plugin writes) otherwise. */
function indentOf(raw: string | undefined): string {
	return raw?.match(/\n([ \t]+)"/)?.[1] ?? '\t';
}

function requestPath(round: number): string {
	return join(pullDir(), `request-${round}.js`);
}

async function readState(): Promise<PullState | undefined> {
	const path = join(pullDir(), 'state.json');
	if (!existsSync(path)) return undefined;
	const state = tryParse(await readFile(path, 'utf8')) as PullState | undefined;
	return state?.version === 1 ? state : undefined;
}

async function writeState(state: PullState): Promise<void> {
	await writeFile(join(pullDir(), 'state.json'), JSON.stringify(state));
}

async function loadBundledSnippet(): Promise<string> {
	const url = new URL('./pull-snippet.js', import.meta.url);
	try {
		return await readFile(url, 'utf8');
	} catch {
		throw new Error(`The pull snippet is not built (${url.pathname}). Run \`npm run build --workspace figma-loop\`.`);
	}
}

function rel(path: string): string {
	return relative(process.cwd(), path).replace(/\\/g, '/');
}
