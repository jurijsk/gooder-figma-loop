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
	return findings.filter((f) => f.ruleId === 'kebab-named-variable');
}

const ROOT = { id: '1:1', name: 'frame', type: 'FRAME' };

function tokens(variables: DesignTokens['variables']): ReturnType<typeof createTokenIndex> {
	const t: DesignTokens = {
		_generatedAt: 't',
		source: { fileName: 'fx' },
		collections: { c: { defaultMode: 'm', modes: ['m'] } },
		variables,
		styles: {},
	};
	return createTokenIndex(t);
}

describe('kebab-named-variable rule', () => {
	it('flags a local variable whose Figma source name contains `-`', () => {
		const tk = tokens({
			'VariableID:bad': {
				figmaName: 'floating-panel-bg',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#000000' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('warn');
		expect(findings[0]?.message).toContain('floating-panel-bg');
		expect(findings[0]?.message).toContain('floating_panel_bg');
	});

	it('does NOT flag snake_case variable names', () => {
		const tk = tokens({
			'VariableID:ok': {
				figmaName: 'brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does NOT flag `--<name>` — the `--` prefix is handled by `dash-prefix-variable`', () => {
		const tk = tokens({
			'VariableID:double_dash': {
				figmaName: '--brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('strips a leading `base_` prefix before inspecting (so `base_foo_bar` is OK)', () => {
		const tk = tokens({
			'VariableID:base_ok': {
				figmaName: 'base_foo_bar',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#000000' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips remote (library) variables — fix lives in another file', () => {
		const tk = tokens({
			'VariableID:remote': {
				figmaName: 'foo-bar',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#000000' },
				remote: true,
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('no-ops when ctx.tokens is undefined (fresh checkout, plugin not run)', () => {
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('emits one finding per misnamed variable across the run, not per visited node', () => {
		const tk = tokens({
			'VariableID:bad': {
				figmaName: 'a-b',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#000000' },
			},
		});
		// Three children — the rule's `setup`/dedup should keep us at one finding.
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: 'a', type: 'FRAME' },
				{ id: '1:3', name: 'b', type: 'FRAME' },
				{ id: '1:4', name: 'c', type: 'FRAME' },
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toHaveLength(1);
	});
});
