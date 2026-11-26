import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadAsset, exportNodesAsSvg } from '../../src/assets.js';
import { FigmaClient } from '../../src/client.js';

function svgBlob(body: string) {
	return {
		ok: true,
		status: 200,
		arrayBuffer: async () => new TextEncoder().encode(body).buffer,
		text: async () => body,
	} as unknown as Response;
}

function jsonOk(body: unknown) {
	return {
		ok: true,
		status: 200,
		json: async () => body,
		text: async () => JSON.stringify(body),
	} as unknown as Response;
}

let workDir: string;

beforeEach(async () => {
	workDir = await mkdtemp(join(tmpdir(), 'figma-loop-'));
});

afterEach(async () => {
	await rm(workDir, { recursive: true, force: true });
});

describe('downloadAsset', () => {
	it('writes the fetched bytes to disk, creating parent dirs', async () => {
		const fetchImpl = vi.fn().mockResolvedValue(svgBlob('<svg>hi</svg>'));
		const dest = join(workDir, 'a', 'b', 'icon.svg');
		await downloadAsset('https://cdn/x.svg', dest, { fetch: fetchImpl });
		const contents = await readFile(dest, 'utf8');
		expect(contents).toBe('<svg>hi</svg>');
	});
});

describe('exportNodesAsSvg', () => {
	it('resolves names from node metadata and writes slugified files', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) {
				return Promise.resolve(jsonOk({ err: null, images: { '87:3137': 'https://cdn/logo.svg' } }));
			}
			if (url.includes('/v1/files/FILE/nodes')) {
				return Promise.resolve(jsonOk({ nodes: { '87:3137': { document: { id: '87:3137', name: 'Logo Symbol', type: 'VECTOR' } } } }));
			}
			if (url.startsWith('https://cdn/')) {
				return Promise.resolve(svgBlob('<svg>LOGO</svg>'));
			}
			throw new Error(`unexpected url ${url}`);
		});

		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		const results = await exportNodesAsSvg(client, ['87:3137'], workDir);

		expect(results).toHaveLength(1);
		expect(results[0].name).toBe('logo-symbol');
		expect(results[0].path).toMatch(/logo-symbol\.svg$/);
		const written = await readFile(results[0].path, 'utf8');
		expect(written).toBe('<svg>LOGO</svg>');
	});

	it('names COMPONENT variants as `{setName}-{variant}` using component + componentSets metadata', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) {
				return Promise.resolve(jsonOk({ err: null, images: { '87:3137': 'https://cdn/logo.svg' } }));
			}
			if (url.includes('/v1/files/FILE/nodes')) {
				return Promise.resolve(
					jsonOk({
						nodes: {
							'87:3137': {
								document: { id: '87:3137', name: 'style=outline', type: 'COMPONENT' },
								components: { '87:3137': { componentSetId: '87:3138' } },
								componentSets: { '87:3138': { name: 'logo-symbol' } },
							},
						},
					}),
				);
			}
			if (url.startsWith('https://cdn/')) return Promise.resolve(svgBlob('<svg/>'));
			throw new Error(`unexpected url ${url}`);
		});
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		const results = await exportNodesAsSvg(client, ['87:3137'], workDir);
		expect(results[0].name).toBe('logo-symbol-outline');
		expect(results[0].path).toMatch(/logo-symbol-outline\.svg$/);
	});

	it('honors a custom nameFn and skips the node lookup', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) {
				return Promise.resolve(jsonOk({ err: null, images: { '1:2': 'https://cdn/x.svg' } }));
			}
			if (url.startsWith('https://cdn/')) return Promise.resolve(svgBlob('<svg/>'));
			throw new Error(`unexpected url ${url}`);
		});
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		await exportNodesAsSvg(client, ['1:2'], workDir, { nameFn: () => 'view-escape' });
		const files = await readdir(workDir);
		expect(files).toContain('view-escape.svg');
	});

	it('throws when Figma returns no image for an id', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) return Promise.resolve(jsonOk({ err: null, images: { '1:2': null } }));
			throw new Error(`unexpected url ${url}`);
		});
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		await expect(exportNodesAsSvg(client, ['1:2'], workDir, { nameFn: () => 'x' })).rejects.toThrow(/did not return/);
	});

	it('returns an empty array for an empty id list without calling fetch', async () => {
		const fetchImpl = vi.fn();
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		const res = await exportNodesAsSvg(client, [], workDir);
		expect(res).toEqual([]);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it('with transform="auto", rewrites the SVG before writing (monotone + bound color)', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) {
				return Promise.resolve(jsonOk({ err: null, images: { '87:3137': 'https://cdn/logo.svg' } }));
			}
			if (url.includes('/v1/files/FILE/nodes')) {
				return Promise.resolve(
					jsonOk({
						nodes: {
							'87:3137': {
								document: {
									id: '87:3137',
									name: 'logo',
									type: 'COMPONENT',
									children: [
										{
											id: '87:3136',
											type: 'VECTOR',
											fills: [],
											strokes: [
												{
													type: 'SOLID',
													color: { r: 0.9137, g: 0.2823, b: 0.2392 },
													boundVariables: { color: { id: 'VariableID:44:95' } },
												},
											],
										},
									],
								},
								styles: {},
							},
						},
					}),
				);
			}
			if (url.startsWith('https://cdn/')) {
				return Promise.resolve(svgBlob('<svg width="7" height="14" viewBox="0 0 7 14" fill="none"><path stroke="#E9483D"/></svg>'));
			}
			throw new Error(`unexpected url ${url}`);
		});

		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		const [result] = await exportNodesAsSvg(client, ['87:3137'], workDir, { transform: 'auto' });

		const written = await readFile(result!.path, 'utf8');
		expect(written).toContain('stroke="currentColor"');
		expect(written).not.toContain('#E9483D');
		expect(written).not.toMatch(/<svg[^>]*\bwidth=/);
		expect(result!.changes?.length).toBeGreaterThan(0);
	});

	it('warns and substitutes currentColor when a " | tech" style is encountered (default rejectStrategy=warn — export succeeds)', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) return Promise.resolve(jsonOk({ err: null, images: { 'X:1': 'https://cdn/p.svg' } }));
			if (url.includes('/v1/files/FILE/nodes')) {
				return Promise.resolve(
					jsonOk({
						nodes: {
							'X:1': {
								document: {
									id: 'X:1',
									name: 'p',
									type: 'COMPONENT',
									children: [
										{
											id: 'X:2',
											type: 'VECTOR',
											fills: [{ type: 'SOLID', color: { r: 0.93, g: 0.13, b: 1 } }],
											strokes: [],
											styles: { fill: 'S:1' },
										},
									],
								},
								styles: { 'S:1': { name: 'placeholder | tech' } },
							},
						},
					}),
				);
			}
			if (url.startsWith('https://cdn/')) return Promise.resolve(svgBlob('<svg viewBox="0 0 20 20"><path fill="#ED21FF"/></svg>'));
			throw new Error(`unexpected url ${url}`);
		});
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		const [result] = await exportNodesAsSvg(client, ['X:1'], workDir, { transform: 'auto' });
		const written = await readFile(result!.path, 'utf8');
		expect(written).toContain('fill="currentColor"');
		expect(written).not.toContain('#ED21FF');
		expect(result!.warnings ?? []).toEqual(expect.arrayContaining([expect.stringMatching(/placeholder.*tech.*design-time placeholder/)]));
	});

	it('throws from inside exportNodesAsSvg when rejectStrategy is "throw" (CI-gate mode)', async () => {
		const fetchImpl = vi.fn().mockImplementation((url: string) => {
			if (url.includes('/v1/images/')) return Promise.resolve(jsonOk({ err: null, images: { 'X:1': 'https://cdn/p.svg' } }));
			if (url.includes('/v1/files/FILE/nodes')) {
				return Promise.resolve(
					jsonOk({
						nodes: {
							'X:1': {
								document: {
									id: 'X:1',
									name: 'p',
									type: 'COMPONENT',
									children: [
										{
											id: 'X:2',
											type: 'VECTOR',
											fills: [{ type: 'SOLID', color: { r: 0.93, g: 0.13, b: 1 } }],
											strokes: [],
											styles: { fill: 'S:1' },
										},
									],
								},
								styles: { 'S:1': { name: 'placeholder | tech' } },
							},
						},
					}),
				);
			}
			if (url.startsWith('https://cdn/')) return Promise.resolve(svgBlob('<svg viewBox="0 0 20 20"><path fill="#ED21FF"/></svg>'));
			throw new Error(`unexpected url ${url}`);
		});
		const client = new FigmaClient({ token: 't', fileKey: 'FILE', fetch: fetchImpl });
		await expect(exportNodesAsSvg(client, ['X:1'], workDir, { transform: { mode: 'auto', rejectStrategy: 'throw' } })).rejects.toThrow(/design-time placeholder/);
	});
});
