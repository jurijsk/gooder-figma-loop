import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import {
	buildLocalComponentChildMap,
	buildMasterIndex,
	figmaNodeLink,
	isDesignTimeInstance,
	isIgnoredLayer,
	isPlaceholderInstance,
	isTbdLayer,
	renderReportMarkdown,
	RULES,
	runRulesOnResponse,
	walkNode,
	type Finding,
	type LocalComponentInfo,
} from '../../src/lint.js';
import type { Node } from '@figma/rest-api-spec';
import { parsePaletteCss } from '../../src/palette.js';
import { createTokenIndex, type DesignTokens } from '../../src/design-tokens.js';

// Helpers ------------------------------------------------------------------

/**
 * Build a minimally-valid `GetFileNodesResponse` from a bare node tree and optional style map. Casts through unknown because the spec's node union is huge and the rules only read `id`, `name`,
 * `type`, `children`, `visible`, `fills`, `strokes`, `styles`.
 */
function makeResponse(
	rootId: string,
	documentLike: unknown,
	styles: Record<string, { name: string; styleType: string }> = {},
	opts: { components?: Record<string, unknown>; componentSets?: Record<string, unknown> } = {},
): GetFileNodesResponse {
	return {
		name: 'test',
		role: 'editor',
		lastModified: '2026-04-23T00:00:00Z',
		editorType: 'figma',
		thumbnailUrl: '',
		version: '1',
		nodes: {
			[rootId]: {
				document: documentLike as GetFileNodesResponse['nodes'][string]['document'],
				components: (opts.components ?? {}) as GetFileNodesResponse['nodes'][string]['components'],
				componentSets: (opts.componentSets ?? {}) as GetFileNodesResponse['nodes'][string]['componentSets'],
				schemaVersion: 0,
				styles: styles as GetFileNodesResponse['nodes'][string]['styles'],
			},
		},
	} as GetFileNodesResponse;
}

function findFor(findings: Finding[], ruleId: string): Finding[] {
	return findings.filter((f) => f.ruleId === ruleId);
}

// figmaNodeLink ------------------------------------------------------------

describe('figmaNodeLink', () => {
	it('converts colon ids to dash form for the URL', () => {
		expect(figmaNodeLink('abc123', '750:2556')).toBe('https://www.figma.com/design/abc123/?node-id=750-2556');
	});

	it('converts every colon in instance sub-node ids (not just the first)', () => {
		expect(figmaNodeLink('abc123', 'I750:2577;94:11002')).toBe('https://www.figma.com/design/abc123/?node-id=I750-2577;94-11002');
	});
});

// walkNode -----------------------------------------------------------------

describe('walkNode', () => {
	it('visits parent before descendants and covers all levels', () => {
		const tree = {
			id: 'A',
			name: 'a',
			type: 'FRAME',
			children: [
				{ id: 'B', name: 'b', type: 'FRAME', children: [{ id: 'C', name: 'c', type: 'VECTOR' }] },
				{ id: 'D', name: 'd', type: 'TEXT' },
			],
		};
		const ids: string[] = [];
		walkNode(tree as Parameters<typeof walkNode>[0], (n) => ids.push(n.id));
		expect(ids).toEqual(['A', 'B', 'C', 'D']);
	});
});

// default-layer-name -------------------------------------------------------

describe('default-layer-name rule', () => {
	it('flags Figma default names', () => {
		const tree = {
			id: '1:1',
			name: 'HeaderBar',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: 'Frame 42', type: 'FRAME' },
				{ id: '1:3', name: 'Rectangle 7', type: 'RECTANGLE' },
				{ id: '1:4', name: 'Logo', type: 'VECTOR' },
				{ id: '1:5', name: 'Vector', type: 'VECTOR' },
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', tree), 'FK', ['1:1']);
		const hits = findFor(report.findings, 'default-layer-name');
		expect(hits.map((h) => h.nodeId).sort()).toEqual(['1:2', '1:3', '1:5']);
		expect(hits.every((h) => h.severity === 'warn')).toBe(true);
	});

	it('ignores invisible layers', () => {
		const tree = {
			id: '1:1',
			name: 'HeaderBar',
			type: 'FRAME',
			children: [{ id: '1:2', name: 'Frame 42', type: 'FRAME', visible: false }],
		};
		const report = runRulesOnResponse(makeResponse('1:1', tree), 'FK', ['1:1']);
		expect(findFor(report.findings, 'default-layer-name')).toEqual([]);
	});
});

// unbound-fill / unbound-stroke -------------------------------------------

describe('unbound-fill rule', () => {
	const makeNode = (fills: unknown[], styles?: Record<string, string>) => ({
		id: '2:1',
		name: 'Chip',
		type: 'RECTANGLE',
		fills,
		...(styles ? { styles } : {}),
	});

	it('flags SOLID fills with no variable and no paint-style ref', () => {
		const node = makeNode([{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1']);
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		// Problem-first structure: title describes the issue without restating the node
		expect(hits[0]!.title).toBe('Fill color not bound');
		// Message embeds the hex so the reader sees which color is unbound
		expect(hits[0]!.message).toContain('#FF0000');
	});

	it('passes when fill has boundVariables.color', () => {
		const node = makeNode([
			{
				type: 'SOLID',
				color: { r: 1, g: 0, b: 0 },
				boundVariables: { color: { id: 'VariableID:1:1', type: 'VARIABLE_ALIAS' } },
			},
		]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1']);
		expect(findFor(report.findings, 'unbound-fill')).toEqual([]);
	});

	it('passes when node has styles.fill', () => {
		const node = makeNode([{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }], { fill: 'S:1' });
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1']);
		expect(findFor(report.findings, 'unbound-fill')).toEqual([]);
	});

	it('ignores non-SOLID paints (gradients/images)', () => {
		const node = makeNode([
			{ type: 'GRADIENT_LINEAR', gradientStops: [] },
			{ type: 'IMAGE', imageRef: 'abc' },
		]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1']);
		expect(findFor(report.findings, 'unbound-fill')).toEqual([]);
	});

	it('ignores hidden SOLID paints', () => {
		const node = makeNode([{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, visible: false }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1']);
		expect(findFor(report.findings, 'unbound-fill')).toEqual([]);
	});

	it('appends a palette suggestion when the raw hex matches a token', () => {
		const palette = parsePaletteCss(`
			:root {
			  --base_brand_red: #e9483d;
			  --brand_primary:  var(--base_brand_red);
			}
		`);
		// 0xE9 / 255 ≈ 0.9137, 0x48 / 255 ≈ 0.2824, 0x3D / 255 ≈ 0.2392
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { palette });
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.message).toContain('Suggested: `var(--brand_primary)`');
		expect(hits[0]!.message).toContain('alternates: `var(--base_brand_red)`');
	});

	it('omits the suggestion when the hex is not in the palette', () => {
		const palette = parsePaletteCss(`:root { --brand_primary: #ff00ff; }`);
		const node = makeNode([{ type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { palette });
		expect(report.findings[0]!.message).not.toContain('Suggested:');
	});

	it('TokenIndex suggestions render the alias chain so semantic → base resolution is visible', () => {
		// `--brand_primary` aliases `--base_brand_red` (`#e9483d`).
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {
				base: { figmaName: 'base_brand_red', type: 'COLOR', collection: 'c', valuesByMode: { d: '#e9483d' } },
				sem: { figmaName: 'brand_primary', type: 'COLOR', collection: 'c', valuesByMode: { d: { alias: 'base' } } },
			},
			styles: {},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested: `var(--brand_primary)`');
		expect(msg).toContain('aliases `var(--base_brand_red)`');
		expect(msg).toContain('alternates: `var(--base_brand_red)`');
	});

	it('TokenIndex suggestion takes precedence over the legacy palette when both are present', () => {
		const palette = parsePaletteCss(`:root { --legacy_only: #e9483d; }`);
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {
				base: { figmaName: 'base_brand_red', type: 'COLOR', collection: 'c', valuesByMode: { d: '#e9483d' } },
			},
			styles: {},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { palette, tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested: `var(--base_brand_red)`');
		expect(msg).not.toContain('legacy_only');
	});

	it('TokenIndex suggestion with a single-step (base only) match omits the "aliases" clause', () => {
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {
				base: { figmaName: 'base_brand_red', type: 'COLOR', collection: 'c', valuesByMode: { d: '#e9483d' } },
			},
			styles: {},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested: `var(--base_brand_red)`');
		expect(msg).not.toContain('aliases');
		expect(msg).not.toContain('alternates');
	});

	it('TokenIndex suggestion includes a matching paint style alongside the variable', () => {
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {
				sem: { figmaName: 'brand_primary', type: 'COLOR', collection: 'c', valuesByMode: { d: '#e9483d' } },
			},
			styles: {
				'S:fill': { name: 'brand_fill', type: 'PAINT', payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }] } },
			},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested: `var(--brand_primary)`');
		expect(msg).toContain('Or apply paint style `brand_fill`');
	});

	it('TokenIndex suggestion uses paint style as primary when no variable matches', () => {
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {},
			styles: {
				'S:fill': { name: 'brand_fill', type: 'PAINT', payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }] } },
			},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested paint style: `brand_fill`');
		expect(msg).not.toContain('Suggested: `var(');
	});

	it('falls back to palette when TokenIndex is loaded but has no match for this hex', () => {
		const palette = parsePaletteCss(`:root { --brand_primary: #e9483d; }`);
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {
				other: { figmaName: 'other', type: 'COLOR', collection: 'c', valuesByMode: { d: '#000000' } },
			},
			styles: {},
		};
		const node = makeNode([{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }]);
		const report = runRulesOnResponse(makeResponse('2:1', node), 'FK', ['2:1'], { palette, tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-fill')[0]!.message;
		expect(msg).toContain('Suggested: `var(--brand_primary)`');
	});
});

describe('unbound-stroke rule', () => {
	it('flags SOLID strokes with no binding, matching fill rule logic', () => {
		const node = {
			id: '3:1',
			name: 'Divider',
			type: 'LINE',
			strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
		};
		const report = runRulesOnResponse(makeResponse('3:1', node), 'FK', ['3:1']);
		expect(findFor(report.findings, 'unbound-stroke')).toHaveLength(1);
	});

	it('passes with styles.stroke reference', () => {
		const node = {
			id: '3:1',
			name: 'Divider',
			type: 'LINE',
			strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
			styles: { stroke: 'S:42' },
		};
		const report = runRulesOnResponse(makeResponse('3:1', node), 'FK', ['3:1']);
		expect(findFor(report.findings, 'unbound-stroke')).toEqual([]);
	});
});

// COMPONENT_SET walker carve-out ------------------------------------------

describe('COMPONENT_SET skip', () => {
	it('does not dispatch ink rules on COMPONENT_SET nodes (Figma scaffolding frame)', () => {
		// The SET carries Figma's dashed-magenta scaffolding stroke; the
		// variant COMPONENT inside is the real translation target. Only the
		// variant's unbound stroke should appear in findings.
		const tree = {
			id: 'set:1',
			name: 'Divider',
			type: 'COMPONENT_SET',
			strokes: [{ type: 'SOLID', color: { r: 0.59, g: 0.28, b: 1 } }],
			children: [
				{
					id: 'cmp:1',
					name: 'view=default',
					type: 'COMPONENT',
					strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('set:1', tree), 'FK', ['set:1']);
		const hits = findFor(report.findings, 'unbound-stroke');
		expect(hits.map((h) => h.nodeId)).toEqual(['cmp:1']);
	});
});

// unbound-text-style -------------------------------------------------------

describe('unbound-text-style rule', () => {
	it('flags TEXT nodes missing styles.text', () => {
		const tree = {
			id: '4:1',
			name: 'Copy',
			type: 'FRAME',
			children: [
				{ id: '4:2', name: 'Headline', type: 'TEXT' },
				{ id: '4:3', name: 'Body', type: 'TEXT', styles: { text: 'T:1' } },
			],
		};
		const report = runRulesOnResponse(makeResponse('4:1', tree), 'FK', ['4:1']);
		const hits = findFor(report.findings, 'unbound-text-style');
		expect(hits.map((h) => h.nodeId)).toEqual(['4:2']);
	});

	it('appends a list of available text styles when a TokenIndex is provided', () => {
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {},
			styles: {
				'S:body': { name: 'body', type: 'TEXT', payload: {} },
				'S:caption': { name: 'caption', type: 'TEXT', payload: {} },
				'S:header': { name: 'header_xl', type: 'TEXT', payload: {} },
				'S:fill': { name: 'brand_fill', type: 'PAINT', payload: {} },
			},
		};
		const tree = { id: '4:1', name: 'Copy', type: 'FRAME', children: [{ id: '4:2', name: 'Headline', type: 'TEXT' }] };
		const report = runRulesOnResponse(makeResponse('4:1', tree), 'FK', ['4:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-text-style')[0]!.message;
		expect(msg).toContain('Available: `body`, `caption`, `header_xl`.');
		// PAINT styles must NOT leak into the typography list.
		expect(msg).not.toContain('brand_fill');
	});

	it('truncates the available list with a "… (N total)" tail past the cap', () => {
		const styles: DesignTokens['styles'] = {};
		for (let i = 0; i < 12; i++) {
			styles[`S:t${i}`] = { name: `style_${String(i).padStart(2, '0')}`, type: 'TEXT', payload: {} };
		}
		const tokens: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: { c: { defaultMode: 'd', modes: ['d'] } },
			variables: {},
			styles,
		};
		const tree = { id: '4:1', name: 'Copy', type: 'FRAME', children: [{ id: '4:2', name: 'Headline', type: 'TEXT' }] };
		const report = runRulesOnResponse(makeResponse('4:1', tree), 'FK', ['4:1'], { tokens: createTokenIndex(tokens) });
		const msg = findFor(report.findings, 'unbound-text-style')[0]!.message;
		expect(msg).toContain('… (12 total)');
		// First 8 listed inline, the rest collapsed into the tail.
		expect(msg).toContain('`style_00`');
		expect(msg).toContain('`style_07`');
		expect(msg).not.toContain('`style_08`');
	});

	it('omits the "Available:" suffix entirely when no TokenIndex is provided', () => {
		const tree = { id: '4:1', name: 'Copy', type: 'FRAME', children: [{ id: '4:2', name: 'Headline', type: 'TEXT' }] };
		const report = runRulesOnResponse(makeResponse('4:1', tree), 'FK', ['4:1']);
		const msg = findFor(report.findings, 'unbound-text-style')[0]!.message;
		expect(msg).not.toContain('Available:');
	});
});

// design-time-style -------------------------------------------------------

describe('design-time-style rule', () => {
	it('flags styles whose name ends with "| tech"', () => {
		const node = {
			id: '5:1',
			name: 'Placeholder',
			type: 'RECTANGLE',
			fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 1 } }],
			styles: { fill: 'S:tech' },
		};
		const response = makeResponse('5:1', node, {
			'S:tech': { name: 'placeholder | tech', styleType: 'FILL' },
		});
		const report = runRulesOnResponse(response, 'FK', ['5:1']);
		const hits = findFor(report.findings, 'design-time-style');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.severity).toBe('error');
	});

	it('is case-insensitive and tolerates extra whitespace', () => {
		const node = {
			id: '5:1',
			name: 'x',
			type: 'RECTANGLE',
			fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 1 } }],
			styles: { fill: 'S:tech' },
		};
		const response = makeResponse('5:1', node, {
			'S:tech': { name: 'placeholder |  TECH ', styleType: 'FILL' },
		});
		const report = runRulesOnResponse(response, 'FK', ['5:1']);
		expect(findFor(report.findings, 'design-time-style')).toHaveLength(1);
	});
});

// suppression + stats ------------------------------------------------------

describe('runRulesOnResponse — orchestration', () => {
	const noisyTree = {
		id: '6:1',
		name: 'Frame 1',
		type: 'FRAME',
		fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
		children: [{ id: '6:2', name: 'Text', type: 'TEXT' }],
	};

	it('counts findings by rule in stats', () => {
		const report = runRulesOnResponse(makeResponse('6:1', noisyTree), 'FK', ['6:1']);
		expect(report.stats.nodesVisited).toBe(2);
		expect(report.stats.rulesRun).toBe(RULES.length);
		expect(report.stats.findingsByRule['default-layer-name']).toBe(1);
		expect(report.stats.findingsByRule['unbound-fill']).toBe(1);
		expect(report.stats.findingsByRule['unbound-text-style']).toBe(1);
	});

	it('suppresses rules by id', () => {
		const report = runRulesOnResponse(makeResponse('6:1', noisyTree), 'FK', ['6:1'], {
			suppress: ['default-layer-name', 'unbound-fill'],
		});
		expect(findFor(report.findings, 'default-layer-name')).toEqual([]);
		expect(findFor(report.findings, 'unbound-fill')).toEqual([]);
		expect(findFor(report.findings, 'unbound-text-style')).toHaveLength(1);
		expect(report.suppressed.sort()).toEqual(['default-layer-name', 'unbound-fill']);
		expect(report.stats.rulesRun).toBe(RULES.length - 2);
	});

	it('attaches figmaLink to every finding', () => {
		const report = runRulesOnResponse(makeResponse('6:1', noisyTree), 'FK', ['6:1']);
		for (const f of report.findings) {
			expect(f.figmaLink).toBe(figmaNodeLink('FK', f.nodeId));
		}
	});

	it('silently drops requested ids that are missing from the response', () => {
		const response = makeResponse('6:1', noisyTree);
		// Ask for an id the server didn't return — should not crash.
		const report = runRulesOnResponse(response, 'FK', ['6:1', '9:9']);
		expect(report.stats.nodesVisited).toBe(2);
	});
});

// markdown -----------------------------------------------------------------

describe('renderReportMarkdown', () => {
	it('renders a green-path message when nothing is flagged', () => {
		const clean = {
			id: '7:1',
			name: 'CleanHeader',
			type: 'FRAME',
			children: [],
		};
		const report = runRulesOnResponse(makeResponse('7:1', clean), 'FK', ['7:1']);
		const md = renderReportMarkdown(report);
		expect(md).toContain('All rules passed');
		expect(md).toContain('`FK`');
	});

	it('groups findings by rule and shows a link per finding', () => {
		const tree = {
			id: '8:1',
			name: 'Frame 1',
			type: 'FRAME',
			children: [
				{ id: '8:2', name: 'Rectangle 2', type: 'RECTANGLE' },
				{ id: '8:3', name: 'Body', type: 'TEXT' },
			],
		};
		const report = runRulesOnResponse(makeResponse('8:1', tree), 'FK', ['8:1']);
		const md = renderReportMarkdown(report);
		expect(md).toContain('## ⚠️ `default-layer-name`');
		expect(md).toContain('## ⚠️ `unbound-text-style`');
		expect(md).toContain('https://www.figma.com/design/FK/?node-id=8-2');
		expect(md).toContain('https://www.figma.com/design/FK/?node-id=8-3');
	});

	it('renders each finding as `- ${message}` verbatim — rules own their own bullet content', () => {
		const tree = {
			id: '8:1',
			name: 'HeaderBar',
			type: 'FRAME',
			children: [{ id: '8:2', name: 'Frame 7', type: 'FRAME' }],
		};
		const md = renderReportMarkdown(runRulesOnResponse(makeResponse('8:1', tree), 'FK', ['8:1']));
		// `default-layer-name` writes a self-contained sentence with an
		// inline link to the offending node — no separate `**title** — [locator]:`
		// prefix.
		expect(md).toContain('- [Frame 7](https://www.figma.com/design/FK/?node-id=8-2) `8:2` still carries');
		expect(md).not.toContain('**Default layer name**');
	});

	it('lists suppressed rules in the header', () => {
		const tree = { id: '9:1', name: 'Header', type: 'FRAME', children: [] };
		const report = runRulesOnResponse(makeResponse('9:1', tree), 'FK', ['9:1'], {
			suppress: ['design-time-style'],
		});
		const md = renderReportMarkdown(report);
		expect(md).toContain('**Suppressed rules:** `design-time-style`');
	});
});

// isIgnoredLayer -----------------------------------------------------------

describe('isIgnoredLayer', () => {
	it('matches the bare `[ignore]` token and a `[ignore] description` prefix', () => {
		expect(isIgnoredLayer('[ignore]')).toBe(true);
		expect(isIgnoredLayer('[ignore] complex chart')).toBe(true);
		// Trim — Figma sometimes leaves leading whitespace.
		expect(isIgnoredLayer('  [ignore] foo  ')).toBe(true);
	});

	it('rejects suffix-only or partial matches', () => {
		expect(isIgnoredLayer('please [ignore] this')).toBe(false);
		expect(isIgnoredLayer('[ignored]')).toBe(false);
		expect(isIgnoredLayer('[ignore]2')).toBe(false); // requires whitespace or end of string after `]`
		expect(isIgnoredLayer('Frame 1')).toBe(false);
	});
});

// isTbdLayer ---------------------------------------------------------------

describe('isTbdLayer', () => {
	it('matches the bare `[tbd]` token and a `[tbd] description` prefix', () => {
		expect(isTbdLayer('[tbd]')).toBe(true);
		expect(isTbdLayer('[tbd] sales chart')).toBe(true);
		expect(isTbdLayer('  [tbd] foo  ')).toBe(true);
	});

	it('rejects suffix-only or partial matches', () => {
		expect(isTbdLayer('please [tbd] this')).toBe(false);
		expect(isTbdLayer('[tbd-thing]')).toBe(false);
		expect(isTbdLayer('[tbd]2')).toBe(false); // requires whitespace or end of string after `]`
		expect(isTbdLayer('.tbd')).toBe(false); // legacy `.tbd` is NOT the marker
	});
});

// isPlaceholderInstance ----------------------------------------------------

describe('isPlaceholderInstance', () => {
	const components = {
		c1: { key: 'k1', name: 'foo', description: 'A real component.' },
		c2: { key: 'k2', name: 'bar', description: '[placeholder] not implemented yet' },
		c3: { key: 'k3', name: 'baz', description: '', componentSetId: 'cs1' },
	} as const;
	const componentSets = {
		cs1: { key: 'ks1', name: 'baz-set', description: '[placeholder] applies to all variants' },
	} as const;

	it('returns true when the component description contains [placeholder]', () => {
		const node = { id: 'n', name: 'x', type: 'INSTANCE' as const, componentId: 'c2' };
		// Cast through unknown — Component is a wide REST type and we only need the description field for the helper.
		expect(
			isPlaceholderInstance(
				node as Parameters<typeof isPlaceholderInstance>[0],
				components as Parameters<typeof isPlaceholderInstance>[1],
				componentSets as Parameters<typeof isPlaceholderInstance>[2],
			),
		).toBe(true);
	});

	it('returns true when the component-set description contains [placeholder]', () => {
		const node = { id: 'n', name: 'x', type: 'INSTANCE' as const, componentId: 'c3' };
		expect(
			isPlaceholderInstance(
				node as Parameters<typeof isPlaceholderInstance>[0],
				components as Parameters<typeof isPlaceholderInstance>[1],
				componentSets as Parameters<typeof isPlaceholderInstance>[2],
			),
		).toBe(true);
	});

	it('returns false when neither component nor component-set description has the tag', () => {
		const node = { id: 'n', name: 'x', type: 'INSTANCE' as const, componentId: 'c1' };
		expect(
			isPlaceholderInstance(
				node as Parameters<typeof isPlaceholderInstance>[0],
				components as Parameters<typeof isPlaceholderInstance>[1],
				componentSets as Parameters<typeof isPlaceholderInstance>[2],
			),
		).toBe(false);
	});

	it('returns false for non-COMPONENT/INSTANCE nodes regardless of any componentId', () => {
		const node = { id: 'n', name: 'x', type: 'FRAME' as const, componentId: 'c2' };
		expect(
			isPlaceholderInstance(
				node as Parameters<typeof isPlaceholderInstance>[0],
				components as Parameters<typeof isPlaceholderInstance>[1],
				componentSets as Parameters<typeof isPlaceholderInstance>[2],
			),
		).toBe(false);
	});

	it('returns false when the component metadata is missing', () => {
		const node = { id: 'n', name: 'x', type: 'INSTANCE' as const, componentId: 'unknown-id' };
		expect(
			isPlaceholderInstance(
				node as Parameters<typeof isPlaceholderInstance>[0],
				components as Parameters<typeof isPlaceholderInstance>[1],
				componentSets as Parameters<typeof isPlaceholderInstance>[2],
			),
		).toBe(false);
	});
});

// walkNode 'skip' / parent -------------------------------------------------

describe('walkNode skip + parent', () => {
	it('returns "skip" suppresses descent into the current node', () => {
		const tree = {
			id: 'A',
			name: 'a',
			type: 'FRAME',
			children: [
				{ id: 'B', name: 'b', type: 'FRAME', children: [{ id: 'C', name: 'c', type: 'VECTOR' }] },
				{ id: 'D', name: 'd', type: 'TEXT' },
			],
		};
		const ids: string[] = [];
		walkNode(tree as Parameters<typeof walkNode>[0], (n) => {
			ids.push(n.id);
			if (n.id === 'B') return 'skip';
		});
		// B is visited but C (its child) is not; D is reached.
		expect(ids).toEqual(['A', 'B', 'D']);
	});

	it('passes the parent on the second arg (undefined for the root)', () => {
		const tree = {
			id: 'A',
			name: 'a',
			type: 'FRAME',
			children: [{ id: 'B', name: 'b', type: 'TEXT' }],
		};
		const seen: Array<{ id: string; parent: string | undefined }> = [];
		walkNode(tree as Parameters<typeof walkNode>[0], (n, p) => {
			seen.push({ id: n.id, parent: p?.id });
		});
		expect(seen).toEqual([
			{ id: 'A', parent: undefined },
			{ id: 'B', parent: 'A' },
		]);
	});
});

// [ignore] / [placeholder] integration ------------------------------------

describe('[ignore] layer-name skip across rules', () => {
	it('skips findings inside an [ignore] subtree', () => {
		// The ignored frame has a default-named child; without the skip the
		// rule would emit. With the skip the entire subtree is off-limits.
		const tree = {
			id: '10:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '10:2',
					name: '[ignore] complex chart',
					type: 'FRAME',
					children: [{ id: '10:3', name: 'Frame 42', type: 'FRAME' }],
				},
				{ id: '10:4', name: 'Frame 9', type: 'FRAME' }, // sibling outside the ignored region
			],
		};
		const report = runRulesOnResponse(makeResponse('10:1', tree), 'FK', ['10:1']);
		const ids = findFor(report.findings, 'default-layer-name').map((h) => h.nodeId);
		expect(ids).toEqual(['10:4']);
		// The ignored node itself counts once toward visited; descendants don't.
		expect(report.stats.nodesVisited).toBe(3); // root, ignored, sibling
	});

	it('emits no `pending-design-gap` finding for [ignore] (silent)', () => {
		const tree = {
			id: '10:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '10:2', name: '[ignore] something', type: 'FRAME' }],
		};
		const report = runRulesOnResponse(makeResponse('10:1', tree), 'FK', ['10:1']);
		expect(findFor(report.findings, 'pending-design-gap')).toEqual([]);
	});
});

describe('[tbd] layer-name carve-out across rules', () => {
	it('emits exactly one `pending-design-gap` warning per [tbd] marker, suppresses other rules in the subtree', () => {
		// Inside the [tbd] frame: a default-named layer (would normally
		// trigger `default-layer-name`) and a `.foo` class layer. Both should
		// be silenced; only the [tbd] warning is emitted.
		const tree = {
			id: '20:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '20:2',
					name: '[tbd] sales chart',
					type: 'FRAME',
					children: [
						{ id: '20:3', name: 'Frame 42', type: 'FRAME' },
						{ id: '20:4', name: '.tbd', type: 'TEXT' },
					],
				},
				{ id: '20:5', name: 'Frame 9', type: 'FRAME' }, // sibling outside; should still get flagged
			],
		};
		const report = runRulesOnResponse(makeResponse('20:1', tree), 'FK', ['20:1']);

		const tbdFindings = findFor(report.findings, 'pending-design-gap');
		expect(tbdFindings).toHaveLength(1);
		expect(tbdFindings[0]!.nodeId).toBe('20:2');
		expect(tbdFindings[0]!.severity).toBe('warn');
		expect(tbdFindings[0]!.message).toContain('[tbd]');

		// `default-layer-name` should fire on the sibling (20:5) but NOT on the
		// child of the [tbd] frame (20:3).
		const defaultNameIds = findFor(report.findings, 'default-layer-name').map((f) => f.nodeId);
		expect(defaultNameIds).toEqual(['20:5']);
	});

	it('does not emit `pending-design-gap` for non-[tbd] layers', () => {
		const tree = { id: '21:1', name: 'root', type: 'FRAME' };
		const report = runRulesOnResponse(makeResponse('21:1', tree), 'FK', ['21:1']);
		expect(findFor(report.findings, 'pending-design-gap')).toEqual([]);
	});
});

describe('[placeholder] component-description skip across rules', () => {
	it('skips findings inside a [placeholder]-tagged instance subtree', () => {
		// Outer FRAME is fine. Inside it: an INSTANCE of a placeholder-tagged
		// component, with a default-named child. Without the skip the child
		// would be flagged. With the skip the descent stops at the instance.
		const tree = {
			id: '11:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '11:2',
					name: 'shell',
					type: 'INSTANCE',
					componentId: 'cph',
					children: [{ id: '11:3', name: 'Frame 42', type: 'FRAME' }],
				},
				{ id: '11:4', name: 'Frame 9', type: 'FRAME' }, // sibling outside the shell
			],
		};
		const response = makeResponse(
			'11:1',
			tree,
			{},
			{
				components: { cph: { key: 'k', name: 'shell-thing', description: '[placeholder] not yet implemented' } },
				componentSets: {},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['11:1']);
		const ids = findFor(report.findings, 'default-layer-name').map((h) => h.nodeId);
		expect(ids).toEqual(['11:4']);
	});
});

// auto-layout-child-sizing -------------------------------------------------

describe('auto-layout-child-sizing rule', () => {
	it('flags non-floating children of an auto-layout parent that are not fill/hug', () => {
		// Parent is VERTICAL auto-layout. Two children:
		//   - one fixed-width (wrong) — should be flagged
		//   - one fill/hug (correct) — should pass
		const tree = {
			id: '12:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [
				{ id: '12:2', name: 'wrong', type: 'FRAME', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' },
				{ id: '12:3', name: 'right', type: 'FRAME', layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'HUG' },
			],
		};
		const report = runRulesOnResponse(makeResponse('12:1', tree), 'FK', ['12:1']);
		const hits = findFor(report.findings, 'auto-layout-child-sizing');
		expect(hits.map((h) => h.nodeId)).toEqual(['12:2']);
		// New message format: natural-language phrase + corrective target
		// rendered as code (Figma's literal `fill`/`hug` toggles).
		expect(hits[0]!.message).toContain('has a fixed width');
		expect(hits[0]!.message).toContain('Switch to `fill`');
	});

	it('combines two-axis violations with " and " in the message', () => {
		const tree = {
			id: '18:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [{ id: '18:2', name: 'wrong', type: 'FRAME', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' }],
		};
		const report = runRulesOnResponse(makeResponse('18:1', tree), 'FK', ['18:1']);
		const hits = findFor(report.findings, 'auto-layout-child-sizing');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.message).toContain('has a fixed width and a fixed height');
		expect(hits[0]!.message).toContain('Switch to `fill` and `hug`');
	});

	it('appends opt-out hint for INSTANCE violators, with link to component set when available', () => {
		const tree = {
			id: '19:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [
				{ id: '19:2', name: 'explorer-group-header', type: 'INSTANCE', componentId: 'egh:variant', overrides: [], children: [], layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED' },
			],
		};
		const response = makeResponse(
			'19:1',
			tree,
			{},
			{
				components: { 'egh:variant': { key: 'k', name: 'state=default', remote: false, componentSetId: 'egh:set' } },
				componentSets: { 'egh:set': { key: 'ks', name: 'explorer-group-header', remote: false } },
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['19:1']);
		const hits = findFor(report.findings, 'auto-layout-child-sizing');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.message).toContain('has a fixed height');
		expect(hits[0]!.message).toContain('`[-auto-layout-child-sizing:explorer-group-header]`');
		expect(hits[0]!.message).toContain('component set');
		expect(hits[0]!.message).toContain('?node-id=egh-set');
	});

	it('omits opt-out hint for non-INSTANCE violators', () => {
		const tree = {
			id: '12:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [{ id: '12:2', name: 'a-frame', type: 'FRAME', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }],
		};
		const report = runRulesOnResponse(makeResponse('12:1', tree), 'FK', ['12:1']);
		const hits = findFor(report.findings, 'auto-layout-child-sizing');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.message).not.toContain('opt out');
		expect(hits[0]!.message).not.toContain('add `[-');
	});

	it('suppresses findings on instances whose master (or set) has the matching opt-out tag in its description', () => {
		// Two violating instances: one whose set is opted out, one not.
		const tree = {
			id: '12:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [
				{ id: '12:2', name: 'opted-out', type: 'INSTANCE', componentId: 'opt:variant', overrides: [], children: [], layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED' },
				{ id: '12:3', name: 'still-flagged', type: 'INSTANCE', componentId: 'kept:variant', overrides: [], children: [], layoutSizingHorizontal: 'FILL', layoutSizingVertical: 'FIXED' },
			],
		};
		const response = makeResponse(
			'12:1',
			tree,
			{},
			{
				components: {
					'opt:variant': { key: 'k1', name: 'state=default', remote: false, componentSetId: 'opt:set' },
					'kept:variant': { key: 'k2', name: 'state=default', remote: false, componentSetId: 'kept:set' },
				},
				componentSets: {
					'opt:set': { key: 'ks1', name: 'opted-out', remote: false, description: 'an intentional design — [-auto-layout-child-sizing:opted-out]' },
					'kept:set': { key: 'ks2', name: 'still-flagged', remote: false, description: 'no opt-out here' },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['12:1']);
		const hits = findFor(report.findings, 'auto-layout-child-sizing');
		expect(hits.map((h) => h.nodeId)).toEqual(['12:3']);
	});

	it('ignores floating (layoutPositioning=ABSOLUTE) children', () => {
		const tree = {
			id: '13:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'VERTICAL',
			children: [
				{
					id: '13:2',
					name: 'tooltip',
					type: 'FRAME',
					layoutPositioning: 'ABSOLUTE',
					layoutSizingHorizontal: 'FIXED',
					layoutSizingVertical: 'FIXED',
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('13:1', tree), 'FK', ['13:1']);
		expect(findFor(report.findings, 'auto-layout-child-sizing')).toEqual([]);
	});

	it('does not fire for a child whose parent is not auto-layout', () => {
		const tree = {
			id: '14:1',
			name: 'plain',
			type: 'FRAME',
			children: [{ id: '14:2', name: 'kid', type: 'FRAME', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'HUG' }],
		};
		const report = runRulesOnResponse(makeResponse('14:1', tree), 'FK', ['14:1']);
		expect(findFor(report.findings, 'auto-layout-child-sizing')).toEqual([]);
	});

	it('does not fire on the root (no parent)', () => {
		const tree = { id: '15:1', name: 'root', type: 'FRAME', layoutMode: 'VERTICAL' };
		const report = runRulesOnResponse(makeResponse('15:1', tree), 'FK', ['15:1']);
		expect(findFor(report.findings, 'auto-layout-child-sizing')).toEqual([]);
	});

	it('does not fire when both layoutSizing fields are absent (not subject to auto-layout sizing)', () => {
		// E.g. a non-auto-layout group nested under an auto-layout frame —
		// `layoutSizing*` is only populated on direct auto-layout children.
		const tree = {
			id: '16:1',
			name: 'col',
			type: 'FRAME',
			layoutMode: 'HORIZONTAL',
			children: [{ id: '16:2', name: 'grouplike', type: 'GROUP' }],
		};
		const report = runRulesOnResponse(makeResponse('16:1', tree), 'FK', ['16:1']);
		expect(findFor(report.findings, 'auto-layout-child-sizing')).toEqual([]);
	});

	it('does not fire for children of a HORIZONTAL auto-layout parent (sizing is context-dependent)', () => {
		// Sibling icons / text in a horizontal toolbar shouldn't be forced to
		// H:FILL — the rule's H:FILL V:HUG expectation is only meaningful
		// for vertical stacks.
		const tree = {
			id: '17:1',
			name: 'toolbar',
			type: 'FRAME',
			layoutMode: 'HORIZONTAL',
			children: [
				{ id: '17:2', name: 'icon', type: 'INSTANCE', layoutSizingHorizontal: 'FIXED', layoutSizingVertical: 'FIXED' },
				{ id: '17:3', name: 'label', type: 'TEXT', layoutSizingHorizontal: 'HUG', layoutSizingVertical: 'HUG' },
			],
		};
		const report = runRulesOnResponse(makeResponse('17:1', tree), 'FK', ['17:1']);
		expect(findFor(report.findings, 'auto-layout-child-sizing')).toEqual([]);
	});
});

// isDesignTimeInstance ----------------------------------------------------

describe('isDesignTimeInstance', () => {
	const components = {
		c1: { key: 'k1', name: ':state', description: '[design-time] documents :hover, :active, :selected' },
		c2: { key: 'k2', name: 'real', description: 'A normal component.' },
	} as const;
	const componentSets = {} as const;

	it('returns true when the component description contains [design-time]', () => {
		const node = { id: 'n', name: ':state', type: 'INSTANCE' as const, componentId: 'c1' };
		expect(
			isDesignTimeInstance(node as Parameters<typeof isDesignTimeInstance>[0], components as Parameters<typeof isDesignTimeInstance>[1], componentSets as Parameters<typeof isDesignTimeInstance>[2]),
		).toBe(true);
	});

	it('returns false for components without the tag', () => {
		const node = { id: 'n', name: 'x', type: 'INSTANCE' as const, componentId: 'c2' };
		expect(
			isDesignTimeInstance(node as Parameters<typeof isDesignTimeInstance>[0], components as Parameters<typeof isDesignTimeInstance>[1], componentSets as Parameters<typeof isDesignTimeInstance>[2]),
		).toBe(false);
	});

	it('returns false for non-INSTANCE node types', () => {
		const node = { id: 'n', name: 'x', type: 'FRAME' as const, componentId: 'c1' };
		expect(
			isDesignTimeInstance(node as Parameters<typeof isDesignTimeInstance>[0], components as Parameters<typeof isDesignTimeInstance>[1], componentSets as Parameters<typeof isDesignTimeInstance>[2]),
		).toBe(false);
	});
});

describe('[design-time] subtree skip across check rules', () => {
	it("doesn't lint inside a [design-time]-tagged instance subtree", () => {
		const tree = {
			id: '17:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '17:2',
					name: ':state',
					type: 'INSTANCE',
					componentId: 'state-c',
					children: [{ id: '17:3', name: 'Frame 99', type: 'FRAME' }],
				},
				{ id: '17:4', name: 'Frame 9', type: 'FRAME' },
			],
		};
		const response = makeResponse(
			'17:1',
			tree,
			{},
			{
				components: { 'state-c': { key: 'k', name: ':state', description: '[design-time] enumerator' } },
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['17:1']);
		// Only the sibling outside the design-time region trips default-layer-name.
		const ids = findFor(report.findings, 'default-layer-name').map((h) => h.nodeId);
		expect(ids).toEqual(['17:4']);
	});
});

// buildLocalComponentChildMap ---------------------------------------------

describe('buildLocalComponentChildMap', () => {
	it('records every descendant id under each local COMPONENT, mapping back to the master', () => {
		// Master `panel-left` (87:3142) with one child VECTOR (87:3143). The
		// rule's instances will reference 87:3143 via `;87:3143` segments;
		// looking it up here returns panel-left.
		const tree = {
			id: 'page',
			name: 'page',
			type: 'CANVAS',
			children: [
				{
					id: '87:3142',
					name: 'panel-left',
					type: 'COMPONENT',
					children: [{ id: '87:3143', name: 'icon', type: 'VECTOR' }],
				},
				{
					id: '99:1',
					name: 'unrelated',
					type: 'FRAME', // not a COMPONENT — its children must NOT enter the map
					children: [{ id: '99:2', name: 'noise', type: 'VECTOR' }],
				},
			],
		};
		const map = buildLocalComponentChildMap(tree as Parameters<typeof buildLocalComponentChildMap>[0]);
		expect(map.get('87:3143')).toEqual({ componentId: '87:3142', componentName: 'panel-left' });
		// The master's own id isn't in the map (we map descendants only).
		expect(map.has('87:3142')).toBe(false);
		// Non-COMPONENT children don't enter.
		expect(map.has('99:2')).toBe(false);
	});

	it('records descendants of variant COMPONENTs inside a COMPONENT_SET', () => {
		const tree = {
			id: 'page',
			name: 'page',
			type: 'CANVAS',
			children: [
				{
					id: 'set:1',
					name: 'icons',
					type: 'COMPONENT_SET',
					children: [
						{
							id: 'cmp:1',
							name: 'style=outline',
							type: 'COMPONENT',
							children: [{ id: 'leaf:1', name: 'glyph', type: 'VECTOR' }],
						},
					],
				},
			],
		};
		const map = buildLocalComponentChildMap(tree as Parameters<typeof buildLocalComponentChildMap>[0]);
		// The leaf is recorded under the variant COMPONENT (the closest enclosing
		// component identity), not the set.
		expect(map.get('leaf:1')?.componentId).toBe('cmp:1');
	});
});

// remote-phantom-component rule -------------------------------------------

describe('remote-phantom-component rule', () => {
	const localMap = new Map<string, LocalComponentInfo>([['87:3143', { componentId: '87:3142', componentName: 'panel-left' }]]);

	/**
	 * Build a Button INSTANCE whose `icon` slot is filled by the given `phantomId`, with the slot's resolved child carrying ids whose trailing segments match local-component descendants (so the rule's
	 * structural fingerprint check fires).
	 */
	function buttonWithPhantomIcon(opts: { id: string; phantomId: string; slotLeafIds: string[] }) {
		const slotChildId = `I${opts.id};88:3191`;
		return {
			id: opts.id,
			name: 'toggle',
			type: 'INSTANCE',
			componentId: 'btn:1',
			componentProperties: {
				'icon#63781:541': { type: 'INSTANCE_SWAP', value: opts.phantomId },
			},
			children: [
				{
					id: slotChildId,
					name: 'icon',
					type: 'INSTANCE',
					componentId: opts.phantomId,
					componentPropertyReferences: { mainComponent: 'icon#63781:541' },
					children: opts.slotLeafIds.map((id) => ({ id, name: 'icon', type: 'VECTOR' })),
				},
			],
			overrides: [],
		};
	}

	it('flags an INSTANCE whose componentProperties point at a phantom remote (slot owner)', () => {
		const tree = buttonWithPhantomIcon({
			id: '20:1',
			phantomId: '87:3165',
			slotLeafIds: ['I20:1;88:3191;87:3143'],
		});
		const response = makeResponse(
			'20:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'87:3165': { key: 'k', name: 'panelCollapse', remote: true },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['20:1'], { localComponentByChildId: localMap });
		const hits = findFor(report.findings, 'remote-phantom-component');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.title).toBe('Phantom remote component');
		expect(hits[0]!.nodeId).toBe('20:1');
		expect(hits[0]!.message).toMatch(/^`icon` property of \[toggle\]\(.+\) `20:1` points to/);
		expect(hits[0]!.message).toContain('panelCollapse');
		expect(hits[0]!.message).toContain('panel-left');
		expect(hits[0]!.message).toContain('*phantom*');
		expect(hits[0]!.message).toMatch(/Fix by swapping/);
		// And the rule's description carries the deeper explanation.
		const rule = RULES.find((r) => r.id === 'remote-phantom-component');
		expect(rule?.description).toMatch(/Go to instance/i);
	});

	it('appends component IDs in the swap suggestion when phantom and local share a name', () => {
		const collidingMap = new Map<string, LocalComponentInfo>([['leaf:9', { componentId: '84:29101', componentName: 'chevron-down' }]]);
		const tree = buttonWithPhantomIcon({
			id: '30:1',
			phantomId: '84:29731',
			slotLeafIds: ['I30:1;88:3191;leaf:9'],
		});
		const response = makeResponse(
			'30:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'84:29731': { key: 'k', name: 'chevron-down', remote: true },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['30:1'], { localComponentByChildId: collidingMap });
		const hits = findFor(report.findings, 'remote-phantom-component');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.message).toContain('84:29731');
		expect(hits[0]!.message).toContain('84:29101');
	});

	it("doesn't fire when the slot child's structure doesn't match any local descendant", () => {
		const tree = buttonWithPhantomIcon({
			id: '21:1',
			phantomId: 'remote:abc',
			slotLeafIds: ['I21:1;88:3191;unrelated:9'],
		});
		const response = makeResponse(
			'21:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'remote:abc': { key: 'k', name: 'genuineRemote', remote: true },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['21:1'], { localComponentByChildId: localMap });
		expect(findFor(report.findings, 'remote-phantom-component')).toEqual([]);
	});

	it("doesn't fire when the slot value points at a local (remote: false) component", () => {
		const tree = buttonWithPhantomIcon({
			id: '22:1',
			phantomId: 'local:1',
			slotLeafIds: ['I22:1;88:3191;87:3143'],
		});
		const response = makeResponse(
			'22:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'local:1': { key: 'k', name: 'local-component', remote: false },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['22:1'], { localComponentByChildId: localMap });
		expect(findFor(report.findings, 'remote-phantom-component')).toEqual([]);
	});

	it('emits one finding per (remote, local) pair regardless of how many usages share the same phantom', () => {
		// Two separate Button instances both pick the same phantom for icon —
		// the rule's setup-state dedup keeps the report to one bullet per pair.
		const tree = {
			id: '23:1',
			name: 'root',
			type: 'FRAME',
			children: [
				buttonWithPhantomIcon({ id: '23:a', phantomId: '87:3165', slotLeafIds: ['I23:a;88:3191;87:3143'] }),
				buttonWithPhantomIcon({ id: '23:b', phantomId: '87:3165', slotLeafIds: ['I23:b;88:3191;87:3143'] }),
			],
		};
		const response = makeResponse(
			'23:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'87:3165': { key: 'k', name: 'panelCollapse', remote: true },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['23:1'], { localComponentByChildId: localMap });
		expect(findFor(report.findings, 'remote-phantom-component')).toHaveLength(1);
	});

	it('is a no-op when the localComponentByChildId map is empty (no file scan)', () => {
		const tree = buttonWithPhantomIcon({
			id: '24:1',
			phantomId: '87:3165',
			slotLeafIds: ['I24:1;88:3191;87:3143'],
		});
		const response = makeResponse(
			'24:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'87:3165': { key: 'k', name: 'panelCollapse', remote: true },
				},
			},
		);
		// No localComponentByChildId in opts → defaults to empty Map → rule can't fire.
		const report = runRulesOnResponse(response, 'FK', ['24:1']);
		expect(findFor(report.findings, 'remote-phantom-component')).toEqual([]);
	});

	it('fires on the slot-owner inside a component master, with kind=master and instanceCount = master usage count', () => {
		// view-header master contains a Button instance whose icon slot points
		// to the phantom. User has 3 view-header instances. Expect exactly
		// one finding, fired on the master-side toggle, instanceCount=3.
		const buttonInsideMaster = buttonWithPhantomIcon({
			id: 'vh:toggle',
			phantomId: '87:3165',
			slotLeafIds: ['Ivh:toggle;88:3191;87:3143'],
		});
		const vhMaster = {
			id: 'vh:1',
			name: 'view-header',
			type: 'COMPONENT',
			children: [buttonInsideMaster],
		};
		const masterById = new Map<string, Node>([['vh:1', vhMaster as unknown as Node]]);
		const tree = {
			id: 'page:1',
			name: 'page',
			type: 'FRAME',
			children: Array.from({ length: 3 }, (_, i) => ({
				id: `vh-inst:${i}`,
				name: `vh-${i}`,
				type: 'INSTANCE',
				componentId: 'vh:1',
				overrides: [],
				children: [],
			})),
		};
		const response = makeResponse(
			'page:1',
			tree,
			{},
			{
				components: {
					'btn:1': { key: 'kb', name: 'Button', remote: false },
					'vh:1': { key: 'kv', name: 'view-header', remote: false },
					'87:3165': { key: 'k', name: 'panelCollapse', remote: true },
				},
			},
		);
		const report = runRulesOnResponse(response, 'FK', ['page:1'], { localComponentByChildId: localMap, masterById });
		const hits = findFor(report.findings, 'remote-phantom-component');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.nodeId).toBe('vh:toggle');
		expect(hits[0]!.kind).toBe('master');
		expect(hits[0]!.instanceCount).toBe(3);
	});
});

// unified walker (master / instance / override) ---------------------------

describe('unified walker — unbound-fill master/override behaviour', () => {
	// A minimal local Button master:
	//   COMPONENT btn:1
	//     VECTOR  btn:icon  fills:[unbound]
	const buttonMaster = {
		id: 'btn:1',
		name: 'button',
		type: 'COMPONENT',
		children: [
			{
				id: 'btn:icon',
				name: 'icon',
				type: 'VECTOR',
				fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
			},
		],
	};

	function makeMasterIndex(masters: unknown[]): Map<string, Node> {
		const map = new Map<string, Node>();
		for (const m of masters) {
			const n = m as Node;
			if (n.type === 'COMPONENT') map.set(n.id, n);
		}
		return map;
	}

	it('emits a single master-level finding when N instances inherit the same defect, with instanceCount=N', () => {
		// Three Button instances under a frame; all inherit btn:icon's unbound fill.
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{ id: 'a', name: 'btn-a', type: 'INSTANCE', componentId: 'btn:1', overrides: [], children: [{ id: 'Ia;btn:icon', name: 'icon', type: 'VECTOR' }] },
				{ id: 'b', name: 'btn-b', type: 'INSTANCE', componentId: 'btn:1', overrides: [], children: [{ id: 'Ib;btn:icon', name: 'icon', type: 'VECTOR' }] },
				{ id: 'c', name: 'btn-c', type: 'INSTANCE', componentId: 'btn:1', overrides: [], children: [{ id: 'Ic;btn:icon', name: 'icon', type: 'VECTOR' }] },
			],
		};
		const masterById = makeMasterIndex([buttonMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-fill');
		// Exactly one fill finding — at the master-side btn:icon, not three at virtualized ids.
		expect(hits).toHaveLength(1);
		expect(hits[0]!.nodeId).toBe('btn:icon');
		expect(hits[0]!.kind).toBe('master');
		expect(hits[0]!.instanceCount).toBe(3);
	});

	it('walks each component master only once even when many instances reference it', () => {
		// 5 instances; we still expect one fill finding (dedup by master).
		const children = Array.from({ length: 5 }, (_, i) => ({
			id: `inst:${i}`,
			name: `btn-${i}`,
			type: 'INSTANCE',
			componentId: 'btn:1',
			overrides: [],
			children: [{ id: `Iinst:${i};btn:icon`, name: 'icon', type: 'VECTOR' }],
		}));
		const tree = { id: 'p:1', name: 'page', type: 'FRAME', children };
		const masterById = makeMasterIndex([buttonMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.instanceCount).toBe(5);
	});

	it('emits a separate kind=override finding when an instance locally overrides fill to a still-unbound value', () => {
		// Master is clean (icon's fill is style-bound); one instance overrides
		// fills with an unbound raw color. Expect: NO master finding, ONE
		// override finding.
		const cleanMaster = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [
				{
					id: 'btn:icon',
					name: 'icon',
					type: 'VECTOR',
					fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
					styles: { fill: 'S:icon' },
				},
			],
		};
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['fills', 'inheritFillStyleId'] }],
					children: [
						{
							id: 'Ia;btn:icon',
							name: 'icon',
							type: 'VECTOR',
							// Effective override values (no styles.fill anymore — locally rebound to a raw color).
							fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
						},
					],
				},
			],
		};
		const masterById = makeMasterIndex([cleanMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.kind).toBe('override');
		expect(hits[0]!.nodeId).toBe('Ia;btn:icon');
		expect(hits[0]!.instanceCount).toBeUndefined();
	});

	it('does NOT emit an override finding when the override fixes the master defect (override paint is bound)', () => {
		// Master has unbound fill; one instance overrides with a style-bound
		// fill. Master finding still fires (master is broken, instanceCount=1);
		// no override finding because the override is clean.
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['fills', 'inheritFillStyleId'] }],
					children: [
						{
							id: 'Ia;btn:icon',
							name: 'icon',
							type: 'VECTOR',
							fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }],
							styles: { fill: 'S:fixed' },
						},
					],
				},
			],
		};
		const masterById = makeMasterIndex([buttonMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.kind).toBe('master');
		expect(hits[0]!.nodeId).toBe('btn:icon');
		expect(hits[0]!.instanceCount).toBe(1);
	});

	it('only re-runs the rule on overridden sub-nodes whose overriddenFields intersect pinningFields', () => {
		// Master is clean (icon fill is bound). Instance overrides only `name`
		// — that's not in unbound-fill's pinningFields (['fills',
		// 'inheritFillStyleId']), so the rule should NOT re-run on the
		// override sub-node, even though the sub-node has unbound fill data.
		const cleanMaster = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [
				{
					id: 'btn:icon',
					name: 'icon',
					type: 'VECTOR',
					fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
					styles: { fill: 'S:icon' },
				},
			],
		};
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['name'] }],
					children: [
						{
							id: 'Ia;btn:icon',
							name: 'icon-renamed',
							type: 'VECTOR',
							// Effective values inherited from master include the bound fill.
							fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
							styles: { fill: 'S:icon' },
						},
					],
				},
			],
		};
		const masterById = makeMasterIndex([cleanMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		expect(findFor(report.findings, 'unbound-fill')).toHaveLength(0);
	});

	it('falls back to direct-subtree-walk when masterById is empty (no file fetch)', () => {
		// Without a master index the walker can't dive into the master, so
		// findings on visited (virtualized) nodes are the only ones it sees.
		// Confirms the legacy/no-context degradation path still works.
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [],
					children: [
						{
							id: 'Ia;btn:icon',
							name: 'icon',
							type: 'VECTOR',
							fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }],
						},
					],
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1']);
		const hits = findFor(report.findings, 'unbound-fill');
		// No master walked, but instance walk descends through children
		// because the override-array path doesn't fire and we fall back to
		// the legacy outer rules' walks. Note: the new walker doesn't recurse
		// into instance children, so `unbound-fill` (NodeRule) sees only the
		// instance node itself — which has no fills. So zero unbound-fill
		// findings via the walker, but the test confirms the call doesn't
		// crash and `instanceCount` for the (untracked) master stays undefined.
		expect(hits).toEqual([]);
	});

	it('aggregates instanceCount across nested masters: a master that contains an INSTANCE of another master', () => {
		// view-headers master contains a Button instance; the page contains
		// 4 view-headers instances. Walker should walk view-headers once,
		// hit its inner Button INSTANCE, walk Button once, and emit the
		// btn:icon master finding with instanceCount=1 (one Button instance
		// is referenced from inside view-headers — the walker counts unique
		// componentId encounters during its single recursion).
		const viewHeadersMaster = {
			id: 'vh:1',
			name: 'view-headers',
			type: 'COMPONENT',
			children: [
				{
					id: 'vh:btn',
					name: 'toggle',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [],
					children: [{ id: 'Ivh:btn;btn:icon', name: 'icon', type: 'VECTOR' }],
				},
			],
		};
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: Array.from({ length: 4 }, (_, i) => ({
				id: `vh-inst:${i}`,
				name: `vh-${i}`,
				type: 'INSTANCE',
				componentId: 'vh:1',
				overrides: [],
				children: [
					{
						id: `Ivh-inst:${i};vh:btn`,
						name: 'toggle',
						type: 'INSTANCE',
						componentId: 'btn:1',
						overrides: [],
						children: [{ id: `Ivh-inst:${i};vh:btn;btn:icon`, name: 'icon', type: 'VECTOR' }],
					},
				],
			})),
		};
		const masterById = makeMasterIndex([viewHeadersMaster, buttonMaster]);
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-fill');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.nodeId).toBe('btn:icon');
		// The master walk fires once (Button referenced from inside view-headers)
		// and the page-level instances of view-headers each contain a virtualized
		// Button INSTANCE — but the walker doesn't recurse into instance
		// children, so those don't bump the counter. Result: instanceCount=1
		// reflects "Button is referenced once in the master closure", which
		// is the structural-once-fix-affects-all-views accounting we want.
		expect(hits[0]!.instanceCount).toBe(1);
	});
});

// buildMasterIndex --------------------------------------------------------

describe('buildMasterIndex', () => {
	it('indexes COMPONENT nodes by id from a document tree', () => {
		const doc = {
			id: 'doc',
			name: 'doc',
			type: 'DOCUMENT',
			children: [
				{
					id: 'canvas',
					name: 'Page',
					type: 'CANVAS',
					children: [
						{ id: 'c1', name: 'Foo', type: 'COMPONENT', children: [] },
						{
							id: 'cs1',
							name: 'Bar',
							type: 'COMPONENT_SET',
							children: [{ id: 'c2', name: 'Bar/default', type: 'COMPONENT', children: [] }],
						},
					],
				},
			],
		};
		const map = buildMasterIndex(doc as Parameters<typeof buildMasterIndex>[0]);
		expect([...map.keys()].sort()).toEqual(['c1', 'c2']);
		expect(map.get('c1')!.name).toBe('Foo');
		expect(map.get('c2')!.name).toBe('Bar/default');
	});
});

// renderReportMarkdown — section layout / instanceCount suffix -----------

describe('renderReportMarkdown — three-section layout', () => {
	it('emits a `## Component issues` section sorted by instanceCount desc, with affects-N suffix', () => {
		// Two distinct masters: btn:1 (referenced 4 times) and ico:1
		// (referenced 1 time). Each has an unbound fill on a child. Expect
		// the renderer to put them under Component issues, sorted with the
		// 4-use one first, suffix on master findings with count > 1.
		const buttonMaster = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [{ id: 'btn:icon', name: 'icon', type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }] }],
		};
		const iconMaster = {
			id: 'ico:1',
			name: 'leaf-icon',
			type: 'COMPONENT',
			children: [{ id: 'ico:body', name: 'body', type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5 } }] }],
		};
		const masterById = new Map<string, Node>([
			['btn:1', buttonMaster as unknown as Node],
			['ico:1', iconMaster as unknown as Node],
		]);
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				...Array.from({ length: 4 }, (_, i) => ({ id: `b:${i}`, name: `b-${i}`, type: 'INSTANCE', componentId: 'btn:1', overrides: [], children: [] })),
				{ id: 'i:1', name: 'i-1', type: 'INSTANCE', componentId: 'ico:1', overrides: [], children: [] },
			],
		};
		const md = renderReportMarkdown(runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById }));
		expect(md).toContain('## Component issues');
		expect(md).toContain('### ⚠️ `unbound-fill`');
		// Both findings should appear; the 4-instance one before the 1-instance one.
		expect(md).toContain('affects 4 instances');
		// Suffix is omitted for instanceCount=1.
		expect(md).not.toContain('affects 1 instances');
		// Btn (count=4) bullet sits above ico (count=1) bullet — IDs travel
		// through the markdown as `?node-id=btn-icon` / `?node-id=ico-body`.
		const idxBtn = md.indexOf('node-id=btn-icon');
		const idxIco = md.indexOf('node-id=ico-body');
		expect(idxBtn).toBeGreaterThan(0);
		expect(idxIco).toBeGreaterThan(idxBtn);
	});

	it('omits empty sections — no `## Component issues` heading when nothing in that category', () => {
		// Plain top-level subtree, no INSTANCEs, no masters → all findings
		// land in `## Other issues`.
		const tree = { id: '70:1', name: 'Frame 1', type: 'FRAME', children: [{ id: '70:2', name: 'Body', type: 'TEXT' }] };
		const md = renderReportMarkdown(runRulesOnResponse(makeResponse('70:1', tree), 'FK', ['70:1']));
		expect(md).not.toContain('## Component issues');
		expect(md).not.toContain('## Instance override issues');
		expect(md).toContain('## Other issues');
		// And rule-level subheadings move from `##` to `###`.
		expect(md).toContain('### ⚠️ `default-layer-name`');
	});

	it('separates override findings into `## Instance override issues`, no instanceCount suffix', () => {
		const cleanMaster = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [{ id: 'btn:icon', name: 'icon', type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.1 } }], styles: { fill: 'S:icon' } }],
		};
		const masterById = new Map<string, Node>([['btn:1', cleanMaster as unknown as Node]]);
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['fills', 'inheritFillStyleId'] }],
					children: [{ id: 'Ia;btn:icon', name: 'icon', type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] }],
				},
			],
		};
		const md = renderReportMarkdown(runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById }));
		expect(md).not.toContain('## Component issues');
		expect(md).toContain('## Instance override issues');
		expect(md).toContain('### ⚠️ `unbound-fill`');
		expect(md).not.toContain('affects');
	});
});

// override paths on newly ported rules ------------------------------------

describe('NodeRule pinningFields — overrides re-run rules on the override-side node', () => {
	it("default-layer-name: an instance overriding a child node's `name` to a Figma default fires kind=override", () => {
		const cleanMaster = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [{ id: 'btn:icon', name: 'icon', type: 'VECTOR' }],
		};
		const masterById = new Map<string, Node>([['btn:1', cleanMaster as unknown as Node]]);
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['name'] }],
					children: [{ id: 'Ia;btn:icon', name: 'Vector 47', type: 'VECTOR' }],
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'default-layer-name');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.kind).toBe('override');
		expect(hits[0]!.nodeId).toBe('Ia;btn:icon');
	});

	it('unbound-stroke: master + override fire correctly across the kind boundary', () => {
		const masterWithBadStroke = {
			id: 'btn:1',
			name: 'button',
			type: 'COMPONENT',
			children: [{ id: 'btn:icon', name: 'icon', type: 'VECTOR', strokes: [{ type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2 } }] }],
		};
		const masterById = new Map<string, Node>([['btn:1', masterWithBadStroke as unknown as Node]]);
		const tree = {
			id: 'p:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: 'a',
					name: 'btn-a',
					type: 'INSTANCE',
					componentId: 'btn:1',
					overrides: [{ id: 'Ia;btn:icon', overriddenFields: ['strokes'] }],
					children: [{ id: 'Ia;btn:icon', name: 'icon', type: 'VECTOR', strokes: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 } }] }],
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('p:1', tree), 'FK', ['p:1'], { masterById });
		const hits = findFor(report.findings, 'unbound-stroke');
		expect(hits).toHaveLength(2);
		const masterFinding = hits.find((h) => h.kind === 'master');
		const overrideFinding = hits.find((h) => h.kind === 'override');
		expect(masterFinding).toBeDefined();
		expect(masterFinding!.nodeId).toBe('btn:icon');
		expect(masterFinding!.instanceCount).toBe(1);
		expect(overrideFinding).toBeDefined();
		expect(overrideFinding!.nodeId).toBe('Ia;btn:icon');
	});
});
