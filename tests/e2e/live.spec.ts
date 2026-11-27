import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFigmaClient, exportNodesAsSvg, FigmaApiError } from '../../src/index.js';

// The live tests run against a Figma file the token can open: its key, a top-level frame and an icon component in it.
const token = process.env.FIGMA_LOOP_TOKEN;
const fileKey = process.env.FIGMA_LOOP_LIVE_FILE_KEY;
const FRAME_NODE_ID = process.env.FIGMA_LOOP_LIVE_FRAME_ID ?? '';
const ICON_NODE_ID = process.env.FIGMA_LOOP_LIVE_ICON_ID ?? '';
const configured = Boolean(token && fileKey && FRAME_NODE_ID && ICON_NODE_ID);

describe.skipIf(!configured)('gooder-figma-loop e2e (hits live Figma REST API)', () => {
	const client = createFigmaClient({ token: token!, fileKey: fileKey! });

	let workDir: string;

	beforeEach(async () => {
		workDir = await mkdtemp(join(tmpdir(), 'figma-loop-e2e-'));
	});

	afterEach(async () => {
		await rm(workDir, { recursive: true, force: true });
	});

	it('getFile({ depth: 1 }) returns a document node', async () => {
		const resp = await client.getFile(undefined, { depth: 1 });
		expect(resp.name).toBeTypeOf('string');
		expect(resp.name.length).toBeGreaterThan(0);
		expect(resp.document.id).toBe('0:0');
		expect(resp.document.type).toBe('DOCUMENT');
	});

	it('getNodes returns the requested subtree with a name and type', async () => {
		const resp = await client.getNodes([FRAME_NODE_ID]);
		const entry = resp.nodes[FRAME_NODE_ID];
		expect(entry).not.toBeNull();
		expect(entry?.document.id).toBe(FRAME_NODE_ID);
		expect(entry?.document.name).toBeTypeOf('string');
	});

	it('getImageUrls returns a non-null SVG url for a known node', async () => {
		const resp = await client.getImageUrls([ICON_NODE_ID]);
		expect(resp.err).toBeNull();
		expect(resp.images[ICON_NODE_ID]).toMatch(/^https?:\/\//);
	});

	it('exportNodesAsSvg downloads a real SVG into the target dir', async () => {
		const results = await exportNodesAsSvg(client, [ICON_NODE_ID], workDir);
		expect(results).toHaveLength(1);
		expect(results[0]!.path).toMatch(/\.svg$/);
		const svg = await readFile(results[0]!.path, 'utf8');
		expect(svg.startsWith('<svg')).toBe(true);
		expect(svg).toMatch(/<path/);
	});

	it('returns null in the images map for an unknown node id', async () => {
		const resp = await client.getImageUrls(['0:999999999']);
		expect(resp.err).toBeNull();
		expect(resp.images['0:999999999']).toBeNull();
	});

	it('exportNodesAsSvg rejects when Figma returns null for a node id', async () => {
		await expect(exportNodesAsSvg(client, ['0:999999999'], workDir, { nameFn: () => 'ghost' })).rejects.toThrow(/did not return/);
	});

	it('rejects with FigmaApiError for a bad file key', async () => {
		const bogus = createFigmaClient({ token: token!, fileKey: 'definitely-not-a-real-file-key' });
		await expect(bogus.getFile(undefined, { depth: 1 })).rejects.toBeInstanceOf(FigmaApiError);
	});

	it('getComponents returns a catalog with meta.components', async () => {
		const resp = await client.getComponents();
		expect(resp.meta).toBeDefined();
		expect(Array.isArray(resp.meta.components)).toBe(true);
	});
});

describe.skipIf(configured)('gooder-figma-loop e2e (skipped — no env)', () => {
	it('skipped because FIGMA_LOOP_TOKEN, FIGMA_LOOP_LIVE_FILE_KEY, FIGMA_LOOP_LIVE_FRAME_ID or FIGMA_LOOP_LIVE_ICON_ID is not set', () => {
		expect(true).toBe(true);
	});
});
