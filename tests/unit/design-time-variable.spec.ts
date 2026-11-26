import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import { runRulesOnResponse, type Finding } from '../../src/lint.js';
import { createTokenIndex, type DesignTokens } from '../../src/design-tokens.js';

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
	return findings.filter((f) => f.ruleId === 'design-time-variable');
}

const TOKENS: DesignTokens = {
	_generatedAt: 't',
	source: { fileName: 'fx' },
	collections: { c: { defaultMode: 'm', modes: ['m'] } },
	variables: {
		'VariableID:tech': {
			figmaName: 'background | tech',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#123456' },
			remote: true,
		},
		'VariableID:shipped': {
			figmaName: 'brand_primary',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#e9483d' },
		},
		'VariableID:legacy_no_figma_name': {
			figmaName: 'old_var',
			type: 'COLOR',
			collection: 'c',
			valuesByMode: { m: '#000000' },
		},
	},
	styles: {},
};

describe('design-time-variable rule', () => {
	const tokens = createTokenIndex(TOKENS);

	it('flags a binding to a variable whose figmaName ends with "| tech"', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('error');
		// The original Figma name is what shows up in the message — not the snake-cased garbage.
		expect(findings[0]?.message).toContain('background | tech');
		expect(findings[0]?.message).not.toContain('background___tech');
	});

	it('does NOT flag bindings to non-tech variables', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:shipped' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('flags per-fill boundVariables on a tech variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					color: { r: 0.1, g: 0.2, b: 0.3 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('fills[0].boundVariables.color');
	});

	it('handles older JSONs that lack figmaName — no false positives, no false negatives', () => {
		// Without figmaName the rule has no reliable way to spot tech, so it stays silent.
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:legacy_no_figma_name' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('no-ops when ctx.tokens is undefined', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('ignores invisible nodes', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			visible: false,
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips bindings on invisible paints (the SidebarProfilePanel case)', () => {
		// Designer kept a stroke binding around but turned the stroke off — common
		// pattern for "this WOULD be the color if I enabled it" documentation.
		// Lint should treat the binding as irrelevant since it doesn't render.
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					visible: false,
					color: { r: 0.1, g: 0.2, b: 0.3 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
				},
			],
			strokes: [
				{
					type: 'SOLID',
					visible: false,
					color: { r: 0.4, g: 0.5, b: 0.6 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('still flags visible paints in the same array as invisible ones', () => {
		// Mixed array — one invisible paint with a tech binding (ignored), one
		// visible paint with the same binding (flagged).
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					visible: false,
					color: { r: 0.1, g: 0.2, b: 0.3 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
				},
				{
					type: 'SOLID',
					color: { r: 0.7, g: 0.8, b: 0.9 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('fills[1].boundVariables.color');
	});

	it('emits one finding per (node, location, variable) — does not double-fire', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:tech' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toHaveLength(1);
	});
});
