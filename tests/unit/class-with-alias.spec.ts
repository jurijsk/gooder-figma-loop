import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import { runRulesOnResponse, type Finding } from '../../src/lint.js';
import { createTokenIndex, type DesignTokens } from '../../src/design-tokens.js';

function findFor(findings: Finding[]): Finding[] {
	return findings.filter((f) => f.ruleId === 'class-with-alias');
}

function makeResponse(rootId: string, documentLike: unknown): GetFileNodesResponse {
	return {
		name: 'test',
		role: 'editor',
		lastModified: 't',
		editorType: 'figma',
		thumbnailUrl: '',
		version: '1',
		linkAccess: 'inherit',
		nodes: {
			[rootId]: { document: documentLike as never, components: {}, componentSets: {}, schemaVersion: 0, styles: {} },
		},
	} as unknown as GetFileNodesResponse;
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

describe('class-with-alias rule', () => {
	it('flags a class-flavored variable whose default value is an alias to another variable', () => {
		const tk = tokens({
			'VariableID:target': {
				figmaName: 'sepia',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#f9f5e9' },
			},
			'VariableID:bad': {
				figmaName: 'class_surface',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: { alias: 'VariableID:target' } },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('warn');
		expect(findings[0]?.message).toContain('class_surface');
		expect(findings[0]?.message).toContain('.surface');
	});

	it('does NOT flag class-flavored variables that hold a literal hex (the expected shape)', () => {
		const tk = tokens({
			'VariableID:ok': {
				figmaName: 'class_surface',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#ffcb3b12' },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does NOT flag regular variables that alias another variable (only class-flavored care)', () => {
		const tk = tokens({
			'VariableID:base': {
				figmaName: '--brand_red',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#e9483d' },
			},
			'VariableID:sem': {
				figmaName: 'brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: { alias: 'VariableID:base' } },
			},
		});
		const report = runRulesOnResponse(makeResponse('1:1', ROOT), 'FK', ['1:1'], { tokens: tk });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips remote (library) variables — fix lives in the source library', () => {
		const tk = tokens({
			'VariableID:remote': {
				figmaName: 'class_remote_surface',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: { alias: 'VariableID:elsewhere' } },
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

	it('emits one finding per offending variable across the whole run, not per visited node', () => {
		const tk = tokens({
			'VariableID:target': {
				figmaName: 'sepia',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#f9f5e9' },
			},
			'VariableID:bad': {
				figmaName: 'class_surface',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: { alias: 'VariableID:target' } },
			},
		});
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
