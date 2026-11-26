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
	return findings.filter((f) => f.ruleId === 'dash-prefix-variable');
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

describe('dash-prefix-variable rule', () => {
	it('flags a local variable whose Figma source name starts with `--`', () => {
		const tk = tokens({
			'VariableID:double_dash': {
				figmaName: '--brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		const msg = findings[0]!.message;
		expect(msg).toContain('--brand_primary');
		expect(msg).toContain('base_brand_primary');
		expect(msg).toContain('plain `brand_primary`');
	});

	it('strips any number of leading dashes when proposing the rename target', () => {
		const tk = tokens({
			'VariableID:triple_dash': {
				figmaName: '---sepia',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#f9f5e9' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]!.message).toContain('base_sepia');
	});

	it('does NOT flag `base_<name>` (the current convention)', () => {
		const tk = tokens({
			'VariableID:base_ok': {
				figmaName: 'base_sepia',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#f9f5e9' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does NOT flag plain semantic names', () => {
		const tk = tokens({
			'VariableID:semantic': {
				figmaName: 'brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips remote (library) variables — fix lives in the source file', () => {
		const tk = tokens({
			'VariableID:remote': {
				figmaName: '--brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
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
});
