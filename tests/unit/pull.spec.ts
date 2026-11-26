import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentHashOf } from '../../src/dump-hash.js';
import { chunkItems, respond, type PullRequest } from '../../src/pull-protocol.js';
import { parsePullResult, pullDir, runPull, type PullOptions } from '../../src/pull.js';
import type { DesignTokens } from '../../src/design-tokens.js';

// The whole exchange runs without Figma: `respond` is the same function the snippet calls inside
// Figma, so feeding it the request the CLI wrote and saving its answer is what an agent does.

function dump(extraStyles: Record<string, unknown> = {}): DesignTokens {
	const json: DesignTokens = {
		_generatedAt: '2026-01-01T00:00:00.000Z',
		source: { fileName: 'Example' },
		collections: { global_colors: { defaultMode: 'default', modes: ['default'] } },
		variables: {
			'VariableID:1:1': { figmaName: 'base_red', type: 'COLOR', collection: 'global_colors', valuesByMode: { default: '#e9483d' } },
			'VariableID:1:2': { figmaName: 'brand_primary', type: 'COLOR', collection: 'global_colors', valuesByMode: { default: { alias: 'VariableID:1:1' } } },
		},
		styles: {
			'S:aaa': { name: 'accent', type: 'PAINT', payload: { paints: [{ type: 'SOLID', visible: true, opacity: 1, blendMode: 'NORMAL', color: { r: 1, g: 0, b: 0 } }] } },
			...(extraStyles as DesignTokens['styles']),
		},
		components: [{ id: '1:5', name: 'Button', type: 'set', remote: false, key: 'k1' }],
	};
	json._contentHash = contentHashOf(json);
	return json;
}

const UI_HINT = { 'S:bbb': { name: 'ui_hint', type: 'PAINT', payload: { paints: [] } } };

/** About 40 KB of styles: more than one 12 KB chunk, and more than one 18 KB response. */
const MANY = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`S:x${i}`, { name: `style_${i}`, type: 'PAINT', payload: { paints: [] }, description: 'x'.repeat(1000) }]));

let tempDir: string;
let lines: string[];
const savedEnv = process.env.FIGMA_LOOP_TEMP_DIR;

const options = (extra: Partial<PullOptions> = {}): PullOptions => ({
	defaultFileKey: 'FILEKEY',
	rerun: 'npm run figma -- pull',
	loadSnippet: async () => '/* snippet */',
	...extra,
});
const pull = (extra: Partial<PullOptions> = {}) => runPull(options(extra), (l) => lines.push(l));
const dumpPath = () => join(tempDir, 'figma_dump.json');
const writeDump = (json: DesignTokens, indent: string | number = '\t') => writeFileSync(dumpPath(), JSON.stringify(json, null, indent) + '\n');

/** Play the agent and Figma for the round the CLI is waiting on. */
function answer(figmaDump: DesignTokens, tweak: (r: PullRequest) => PullRequest = (r) => r, save: (json: string) => string = (s) => s): void {
	const state = JSON.parse(readFileSync(join(pullDir(), 'state.json'), 'utf8')) as { round: number };
	const code = readFileSync(join(pullDir(), `request-${state.round}.js`), 'utf8');
	const request = JSON.parse(/__figmaLoopPull\.run\((.*)\);\s*$/s.exec(code)![1]!) as PullRequest;
	const response = respond(JSON.parse(JSON.stringify(figmaDump)), tweak(request));
	writeFileSync(join(pullDir(), `result-${state.round}.json`), save(JSON.stringify(response, null, 2)));
}

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), 'figma-loop-pull-'));
	process.env.FIGMA_LOOP_TEMP_DIR = tempDir;
	lines = [];
});

afterEach(() => {
	process.env.FIGMA_LOOP_TEMP_DIR = savedEnv;
	rmSync(tempDir, { recursive: true, force: true });
});

describe('pull', () => {
	it('fetches only what changed and writes the dump', async () => {
		writeDump(dump());
		const figma = dump(UI_HINT);

		expect(await pull()).toBe(0);
		expect(lines[0]).toMatch(/^NEXT STEP \(round 1\)/);
		expect(lines.join('\n')).toContain('fileKey:     FILEKEY');

		answer(figma, (r) => {
			// Only `styles` differs, so every other section is known and stays home.
			expect(Object.keys(r.known).sort()).toEqual(['collections', 'components', 'styles', 'unresolved', 'variables']);
			return r;
		});
		lines = [];
		expect(await pull()).toBe(0);
		expect(lines[0]).toMatch(/^DONE: .*updated from Figma/);
		expect(lines.join('\n')).toContain('styles: 1 added (ui_hint)');

		const written = JSON.parse(readFileSync(dumpPath(), 'utf8')) as DesignTokens;
		expect(written._contentHash).toBe(figma._contentHash);
		expect(written.styles).toEqual(figma.styles);
		expect(existsSync(pullDir())).toBe(false);
	});

	it('reports an unchanged file as up to date and leaves the dump alone', async () => {
		writeDump(dump());
		const before = readFileSync(dumpPath(), 'utf8');
		await pull();
		answer(dump());
		lines = [];
		expect(await pull()).toBe(0);
		expect(lines[0]).toMatch(/^DONE: .*is up to date with Figma/);
		expect(readFileSync(dumpPath(), 'utf8')).toBe(before);
	});

	it('spreads a large change over several rounds', async () => {
		writeDump(dump());
		const figma = dump(MANY);

		await pull();
		let rounds = 0;
		while (lines.at(-1)?.startsWith('Then run') && rounds < 30) {
			answer(figma);
			lines = [];
			expect(await pull()).toBe(0);
			rounds++;
		}
		expect(rounds).toBeGreaterThan(1);
		expect(lines[0]).toMatch(/^DONE/);
		expect((JSON.parse(readFileSync(dumpPath(), 'utf8')) as DesignTokens)._contentHash).toBe(figma._contentHash);
	});

	it('rejects a saved result that differs from what Figma sent', async () => {
		writeDump(dump());
		await pull();
		answer(dump(UI_HINT), undefined, (s) => s.replace('ui_hint', 'ui_hunt'));
		lines = [];
		expect(await pull()).toBe(1);
		expect(lines[0]).toMatch(/fail their checksum/);
	});

	it('starts over when Figma changes between rounds', async () => {
		writeDump(dump());
		await pull();
		answer(dump(MANY));
		lines = [];
		await pull();
		expect(lines[0]).toMatch(/^NEXT STEP \(round 2\)/);

		answer(dump({ ...MANY, ...UI_HINT }));
		lines = [];
		expect(await pull()).toBe(0);
		expect(lines[0]).toMatch(/Figma changed during the pull \(styles\); starting over/);
		expect(lines[1]).toMatch(/^NEXT STEP \(round 1\)/);
	});

	it('builds a first dump from nothing, in tabs, with the raw CSS', async () => {
		const rawCss = join(tempDir, 'design_tokens_raw.css');
		await pull({ fileName: 'Example', rawCss });
		answer(dump());
		lines = [];
		expect(await pull()).toBe(0);
		const text = readFileSync(dumpPath(), 'utf8');
		expect(text).toMatch(/^\{\n\t"_generatedAt"/);
		expect((JSON.parse(text) as DesignTokens)._contentHash).toBe(dump()._contentHash);
		expect(readFileSync(rawCss, 'utf8')).toContain('--base_red');
	});

	it("keeps the dump's own indentation", async () => {
		writeDump(dump(), 2);
		await pull();
		answer(dump(UI_HINT));
		await pull();
		expect(readFileSync(dumpPath(), 'utf8')).toMatch(/^\{\n {2}"_generatedAt"/);
	});

	it('repeats the next step while the result is not saved yet', async () => {
		writeDump(dump());
		await pull();
		lines = [];
		expect(await pull()).toBe(0);
		expect(lines[0]).toMatch(/^NEXT STEP \(round 1\)/);
	});
});

describe('parsePullResult', () => {
	const response = respond(dump(), { protocol: 1, fileName: 'Example', known: {} });
	const json = JSON.stringify(response);

	it('reads the bare JSON, pretty-printed or not', () => {
		expect(parsePullResult(json)).toEqual(response);
		expect(parsePullResult(JSON.stringify(response, null, 2))).toEqual(response);
	});

	it('reads the JSON as a string, or inside an MCP tool result', () => {
		expect(parsePullResult(JSON.stringify(json))).toEqual(response);
		expect(parsePullResult(JSON.stringify({ content: [{ type: 'text', text: json }] }))).toEqual(response);
	});

	it('finds the JSON inside surrounding text', () => {
		expect(parsePullResult(`Tool result:\n${json}\nDone.`)).toEqual(response);
	});

	it('returns undefined when there is no result', () => {
		expect(parsePullResult('Error: file could not be accessed')).toBeUndefined();
	});
});

describe('chunkItems', () => {
	it('always yields at least one chunk, and keeps the order', () => {
		expect(chunkItems([])).toEqual([[]]);
		const items = Array.from({ length: 10 }, (_, i) => ({ i, pad: 'x'.repeat(50) }));
		const chunks = chunkItems(items, 200);
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.flat()).toEqual(items);
	});
});
