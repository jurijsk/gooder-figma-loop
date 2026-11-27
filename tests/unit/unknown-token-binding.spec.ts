import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse, Style } from '@figma/rest-api-spec';
import { runRulesOnResponse, type Finding } from '../../src/lint.js';
import { createTokenIndex, type DesignTokens } from '../../src/design-tokens.js';

/* Tiny token registry — enough to exercise hits and misses for both
 * variables and styles. The rule only checks `hasVariable` /
 * `hasStyle`, so we don't need full per-mode values here. */
const TOKENS: DesignTokens = {
	_generatedAt: '2026-05-02T00:00:00Z',
	source: { fileName: 'fixture' },
	collections: { c: { defaultMode: 'm', modes: ['m'] } },
	variables: {
		'VariableID:known': { figmaName: 'known', type: 'COLOR', collection: 'c', valuesByMode: { m: '#fff' } },
	},
	styles: {
		'S:known_paint': { name: 'known_paint', type: 'PAINT', payload: {} },
		'S:known_text': { name: 'known_text', type: 'TEXT', payload: {} },
	},
};

function makeResponse(rootId: string, documentLike: unknown, rootStyles?: Record<string, Style>): GetFileNodesResponse {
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
				components: {} as GetFileNodesResponse['nodes'][string]['components'],
				componentSets: {} as GetFileNodesResponse['nodes'][string]['componentSets'],
				schemaVersion: 0,
				styles: (rootStyles ?? {}) as GetFileNodesResponse['nodes'][string]['styles'],
			},
		},
	} as GetFileNodesResponse;
}

function findFor(findings: Finding[]): Finding[] {
	return findings.filter((f) => f.ruleId === 'unknown-token-binding');
}

describe('unknown-token-binding rule', () => {
	const tokens = createTokenIndex(TOKENS);

	it("no-ops when ctx.tokens is undefined (graceful when figma_dump.json isn't loaded)", () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: 'S:does_not_exist,' },
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:does_not_exist' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('flags styles.fill referencing a deleted style — strips trailing comma before lookup', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			// Figma REST appends a trailing comma; the resolver stores the bare form.
			styles: { fill: 'S:deleted,' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('S:deleted');
		expect(findings[0]?.message).toContain('styles.fill');
	});

	it('passes when styles.fill points at a known style (with trailing comma)', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: 'S:known_paint,' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('flags top-level boundVariables alias to an unknown variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: {
				cornerRadius: { type: 'VARIABLE_ALIAS', id: 'VariableID:gone' },
			},
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('VariableID:gone');
		expect(findings[0]?.message).toContain('boundVariables.cornerRadius');
	});

	it('passes when boundVariables points at a known variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: {
				cornerRadius: { type: 'VARIABLE_ALIAS', id: 'VariableID:known' },
			},
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('flags per-fill boundVariables.color against unknown variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					color: { r: 1, g: 0, b: 0 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:gone' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('fills[0].boundVariables.color');
	});

	it('flags per-stroke boundVariables.color against unknown variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			strokes: [
				{
					type: 'SOLID',
					color: { r: 0, g: 1, b: 0 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:gone' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('strokes[0].boundVariables.color');
	});

	it('emits one finding per unknown ID — multiple in one node accumulate', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: 'S:gone_a,', text: 'S:gone_b,' },
			boundVariables: { opacity: { type: 'VARIABLE_ALIAS', id: 'VariableID:gone_c' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(3);
		const ids = findings.map((f) => f.message);
		expect(ids.some((m) => m.includes('S:gone_a'))).toBe(true);
		expect(ids.some((m) => m.includes('S:gone_b'))).toBe(true);
		expect(ids.some((m) => m.includes('VariableID:gone_c'))).toBe(true);
	});

	it('ignores invisible nodes', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			visible: false,
			styles: { fill: 'S:gone,' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('all findings are severity: error (deterministic registry mismatch is harder than a warning)', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: 'S:gone,' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('error');
	});

	it('reports dangling variable bindings distinctly when the id is in _unresolved', () => {
		const tokensWithDangling = createTokenIndex({
			...TOKENS,
			_unresolved: { variables: ['VariableID:dangled'], styles: [] },
		});
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:dangled' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens: tokensWithDangling });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('error');
		expect(findings[0]?.title).toBe('Dangling variable binding');
		expect(findings[0]?.message).toContain('deleted from its source library');
	});

	it('reports dangling style bindings distinctly when the id is in _unresolved', () => {
		const tokensWithDangling = createTokenIndex({
			...TOKENS,
			_unresolved: { variables: [], styles: ['S:dangled_paint'] },
		});
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: 'S:dangled_paint,' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens: tokensWithDangling });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.title).toBe('Dangling style binding');
		expect(findings[0]?.message).toContain('deleted from its source library');
	});

	it('reports unknown (non-dangling) variable bindings with the "re-run plugin" hint', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:never_seen' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.title).toBe('Unknown variable binding');
		expect(findings[0]?.message).toContain('Re-run the gooder-figma-loop plugin');
	});

	it('translates REST <page>:<node> style refs to S:<hash> via the file styles map (no finding when known)', () => {
		// REST encodes local-style refs in node.styles.<slot> as the style item's
		// page:node id (e.g. "112:430"), but the registry keys by S:<hash>. The
		// per-root styles map carries the bridge `{key: "<hash>"}`.
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: '112:430' },
		};
		const rootStyles: Record<string, Style> = {
			'112:430': { key: 'known_paint', name: 'black_soft_blend', styleType: 'FILL', remote: false, description: '' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node, rootStyles), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('emits "unknown" for a <page>:<node> ref the bridge cannot translate (no entry in ctx.styles)', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { fill: '999:999' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('999:999');
	});

	it('uses fileStyles as a fallback bridge for masters on other pages', () => {
		// A master walked via masterById may live on a page that wasn't a
		// requested root, so its styles.fill ref ("9:82") isn't in any root's
		// per-root styles map. The full file's top-level styles map is passed
		// as `fileStyles` and merged into ctx.styles to cover this.
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			styles: { text: '9:82' },
		};
		const fileStyles: Record<string, Style> = {
			'9:82': { key: 'known_text', name: 'view-title', styleType: 'TEXT', remote: false, description: '' },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens, fileStyles });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does NOT flag remote (library) variables that were resolved by the plugin pass', () => {
		const tokensWithRemote = createTokenIndex({
			...TOKENS,
			variables: {
				...TOKENS.variables,
				'VariableID:lib.tech_red': {
					figmaName: 'tech_red',
					type: 'COLOR',
					collection: 'c',
					valuesByMode: { m: '#ff0000' },
					remote: true,
				},
			},
		});
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:lib.tech_red' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens: tokensWithRemote });
		expect(findFor(report.findings)).toEqual([]);
	});
});
