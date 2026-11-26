import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse, Node } from '@figma/rest-api-spec';
import { runRulesOnResponse, type Finding } from '../../src/lint.js';
import { createTokenIndex, type DesignTokens } from '../../src/design-tokens.js';

const TOKENS: DesignTokens = {
	_generatedAt: 't',
	source: { fileName: 'fx' },
	collections: { c: { defaultMode: 'm', modes: ['m'] } },
	variables: {
		'VariableID:replace': {
			figmaName: '[replace]',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#ff00ff' },
		},
		'VariableID:replace_with_tail': {
			figmaName: '[replace] icon-fill',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#ff00ff' },
		},
		'VariableID:replace_and_tech': {
			// Doubly-marked: deferred to design-time rule.
			figmaName: '[replace] | tech',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#ff00ff' },
		},
		'VariableID:replacement_lookalike': {
			// Should NOT match — the closing bracket has to come right after `replace`.
			figmaName: '[replacement] color',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#ff00ff' },
		},
		'VariableID:shipped': {
			figmaName: 'brand_primary',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#e9483d' },
		},
	},
	styles: {
		'S:replace_paint': { name: '[replace]', type: 'PAINT', payload: {} },
	},
};

function makeResponse(rootId: string, documentLike: unknown): GetFileNodesResponse {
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
				styles: {} as GetFileNodesResponse['nodes'][string]['styles'],
			},
		},
	} as GetFileNodesResponse;
}

function findFor(findings: Finding[]): Finding[] {
	return findings.filter((f) => f.ruleId === 'replace-not-overridden');
}

describe('TokenIndex.isReplaceMarker', () => {
	const tokens = createTokenIndex(TOKENS);

	it('matches names beginning with `[replace]` (alone or followed by descriptive text)', () => {
		expect(tokens.isReplaceMarker('VariableID:replace')).toBe(true);
		expect(tokens.isReplaceMarker('VariableID:replace_with_tail')).toBe(true);
		expect(tokens.isReplaceMarker('S:replace_paint')).toBe(true);
	});

	it('also matches doubly-marked names (the rule itself defers to design-time)', () => {
		expect(tokens.isReplaceMarker('VariableID:replace_and_tech')).toBe(true);
	});

	it("rejects lookalikes that don't close the bracket directly after `replace`", () => {
		expect(tokens.isReplaceMarker('VariableID:replacement_lookalike')).toBe(false);
	});

	it('returns false for non-marker variables and unknown ids', () => {
		expect(tokens.isReplaceMarker('VariableID:shipped')).toBe(false);
		expect(tokens.isReplaceMarker('VariableID:does_not_exist')).toBe(false);
	});
});

describe('replace-not-overridden rule', () => {
	const tokens = createTokenIndex(TOKENS);

	it('fires on a top-level node binding to a `[replace]` variable (concrete usage)', () => {
		const node = {
			id: '1:1',
			name: 'icon',
			type: 'VECTOR',
			fills: [
				{
					type: 'SOLID',
					color: { r: 1, g: 0, b: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('error');
		expect(findings[0]?.message).toContain('[replace]');
		expect(findings[0]?.message).toContain('fills[0].boundVariables.color');
	});

	it('is silent on a `COMPONENT` master and its descendants — masters declare placeholders by design', () => {
		// Master COMPONENT containing a VECTOR with a [replace] binding.
		// The walker sets `isMasterContent: true` for both, suppressing the rule.
		// The leak only fires at concrete usages (instances), not at the master.
		const tree = {
			id: '2:1',
			name: 'icon-button',
			type: 'COMPONENT',
			children: [
				{
					id: '2:2',
					name: 'icon',
					type: 'VECTOR',
					fills: [
						{
							type: 'SOLID',
							color: { r: 1, g: 0, b: 1 },
							boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
						},
					],
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('2:1', tree), 'FK', ['2:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('fires on an INSTANCE whose rendered subtree contains a `[replace]` binding (per-instance precision)', () => {
		// The instance's rendered children carry the effective binding (REST
		// applies overrides for us). If a rendered descendant still binds to
		// `[replace]`, the consumer didn't commit — emit on that descendant.
		const tree = {
			id: '3:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: '3:2',
					name: 'leading-icon',
					type: 'INSTANCE',
					componentId: 'icon-master',
					children: [
						{
							id: 'I3:2;icon-vector',
							name: 'icon',
							type: 'VECTOR',
							fills: [
								{
									type: 'SOLID',
									color: { r: 1, g: 0, b: 1 },
									boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
								},
							],
						},
					],
				} as Node,
			],
		};
		const report = runRulesOnResponse(makeResponse('3:1', tree), 'FK', ['3:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		// Emits on the rendered descendant — that's where the leak lives.
		expect(findings[0]?.nodeId).toBe('I3:2;icon-vector');
		expect(findings[0]?.message).toContain('overridden at this concrete usage');
	});

	it('is silent on an INSTANCE whose rendered child overrode the binding to a real variable', () => {
		// The same shape as above, but the rendered descendant resolves to a
		// non-marker variable (the consumer committed). Rule stays silent.
		const tree = {
			id: '3a:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: '3a:2',
					name: 'leading-icon',
					type: 'INSTANCE',
					componentId: 'icon-master',
					children: [
						{
							id: 'I3a:2;icon-vector',
							name: 'icon',
							type: 'VECTOR',
							fills: [
								{
									type: 'SOLID',
									color: { r: 1, g: 0, b: 1 },
									boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:shipped' } },
								},
							],
						},
					],
				} as Node,
			],
		};
		const report = runRulesOnResponse(makeResponse('3a:1', tree), 'FK', ['3a:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('walking an INSTANCE subtree stops at nested INSTANCE boundaries (no recursion past them)', () => {
		// Outer INSTANCE has a nested INSTANCE in its rendered subtree, with
		// a [replace] leak deep inside. The outer's walk visits the nested
		// instance node itself but DOESN'T recurse — the nested instance's
		// own dispatch (via the main walker's master path, in real runs)
		// would catch the deeper leak. In this isolated unit test there's no
		// masterById so the inner dispatch doesn't happen, and the deep leaf
		// stays undetected — that's expected behavior for this rule shape.
		const tree = {
			id: '3b:1',
			name: 'page',
			type: 'FRAME',
			children: [
				{
					id: '3b:2',
					name: 'outer',
					type: 'INSTANCE',
					componentId: 'outer-master',
					children: [
						{
							id: '3b:3',
							name: 'inner',
							type: 'INSTANCE',
							componentId: 'inner-master',
							children: [
								{
									id: '3b:4',
									name: 'leaf',
									type: 'VECTOR',
									fills: [
										{
											type: 'SOLID',
											color: { r: 1, g: 0, b: 1 },
											boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
										},
									],
								},
							],
						} as Node,
					],
				} as Node,
			],
		};
		const report = runRulesOnResponse(makeResponse('3b:1', tree), 'FK', ['3b:1'], { tokens });
		// Outer's walk stops at the inner INSTANCE boundary; the deep VECTOR
		// is unreachable from outer's walk. With no masterById for inner-
		// master, the inner instance never gets its own dispatch either.
		// Net: 0 findings — matches the "stop at nested instance" property.
		expect(findFor(report.findings)).toHaveLength(0);
	});

	it('defers to design-time-variable for doubly-marked names (no double-emit)', () => {
		const node = {
			id: '4:1',
			name: 'thing',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace_and_tech' } },
		};
		const report = runRulesOnResponse(makeResponse('4:1', node), 'FK', ['4:1'], { tokens });
		// design-time-variable fires; replace-not-overridden does NOT.
		expect(findFor(report.findings)).toEqual([]);
		expect(report.findings.filter((f) => f.ruleId === 'design-time-variable')).toHaveLength(1);
	});

	it('does not fire on a binding to a non-marker variable', () => {
		const node = {
			id: '5:1',
			name: 'thing',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					color: { r: 1, g: 0, b: 0 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:shipped' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('5:1', node), 'FK', ['5:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('fires on `node.styles.fill` referencing a `[replace]` paint style', () => {
		const node = {
			id: '6:1',
			name: 'icon',
			type: 'VECTOR',
			styles: { fill: 'S:replace_paint' },
		};
		const report = runRulesOnResponse(makeResponse('6:1', node), 'FK', ['6:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('[replace]');
		expect(findings[0]?.message).toContain('styles.fill');
	});

	it('fires on top-level boundVariables for any bindable property — corner radius, padding, sizing, text content', () => {
		// `[replace]` isn't fill-only. Top-level boundVariables can carry any
		// property: cornerRadius, paddingLeft, minHeight, characters, etc.
		// All routes through the same alias machinery, so a single check
		// covers all property kinds.
		const node = {
			id: '8:1',
			name: 'card',
			type: 'INSTANCE',
			componentId: 'card-master',
			boundVariables: {
				cornerRadius: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' },
				paddingLeft: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' },
			},
		};
		const report = runRulesOnResponse(makeResponse('8:1', node), 'FK', ['8:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(2);
		const wheres = findings.map((f) => f.message);
		expect(wheres.some((m) => m.includes('boundVariables.cornerRadius'))).toBe(true);
		expect(wheres.some((m) => m.includes('boundVariables.paddingLeft'))).toBe(true);
	});

	it('fires on per-effect boundVariables (shadow color etc.)', () => {
		const node = {
			id: '9:1',
			name: 'card',
			type: 'INSTANCE',
			componentId: 'card-master',
			effects: [
				{
					type: 'DROP_SHADOW',
					color: { r: 1, g: 0, b: 1, a: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('9:1', node), 'FK', ['9:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('effects[0].boundVariables.color');
	});

	it('is silent when no TokenIndex is loaded (graceful fallback)', () => {
		const node = {
			id: '7:1',
			name: 'icon',
			type: 'VECTOR',
			fills: [
				{
					type: 'SOLID',
					color: { r: 1, g: 0, b: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('7:1', node), 'FK', ['7:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips bindings on invisible fills / strokes / effects', () => {
		// Same pattern as the SidebarProfilePanel case: designer kept a binding
		// around but turned the paint off. Lint should not flag invisible paints
		// since they don't render — even when the binding points at a [replace]
		// placeholder.
		const node = {
			id: '8:1',
			name: 'icon',
			type: 'VECTOR',
			fills: [
				{
					type: 'SOLID',
					visible: false,
					color: { r: 1, g: 0, b: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
			strokes: [
				{
					type: 'SOLID',
					visible: false,
					color: { r: 1, g: 0, b: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
			effects: [
				{
					type: 'DROP_SHADOW',
					visible: false,
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:replace' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('8:1', node), 'FK', ['8:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});
});
