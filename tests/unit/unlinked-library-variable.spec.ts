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
	return findings.filter((f) => f.ruleId === 'unlinked-library-variable');
}

/* Three flavours of remote variable in one fixture, distinguished only by
 * their collection's `remote` / `library` fields:
 *   - linked_lib   — remote AND library is set (subscribed library)
 *   - unlinked_lib — remote AND library is undefined (binding lives, picker doesn't)
 *   - local        — local variable; never trips the rule */
const TOKENS: DesignTokens = {
	_generatedAt: 't',
	source: { fileName: 'fx' },
	collections: {
		local_collection: { defaultMode: 'm', modes: ['m'] },
		linked_collection: { defaultMode: 'm', modes: ['m'], remote: true, library: 'Example Library' },
		unlinked_collection: { defaultMode: 'm', modes: ['m'], remote: true },
	},
	variables: {
		'VariableID:local': {
			figmaName: 'local_color',
			type: 'COLOR',
			collection: 'local_collection',
			valuesByMode: { m: '#000000' },
		},
		'VariableID:linked': {
			figmaName: 'tech_red',
			type: 'COLOR',
			collection: 'linked_collection',
			valuesByMode: { m: '#ff0000' },
			remote: true,
		},
		'VariableID:unlinked': {
			figmaName: 'orphan_blue',
			type: 'COLOR',
			collection: 'unlinked_collection',
			valuesByMode: { m: '#0000ff' },
			remote: true,
		},
	},
	styles: {},
};

describe('unlinked-library-variable rule', () => {
	const tokens = createTokenIndex(TOKENS);

	it('flags a binding to a remote variable whose collection has no `library`', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:unlinked' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('warn');
		expect(findings[0]?.title).toBe('Variable from an unlinked library');
		expect(findings[0]?.message).toContain('orphan_blue');
		expect(findings[0]?.message).toContain('not linked');
	});

	it('does NOT flag a binding to a remote variable whose collection IS linked', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:linked' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does NOT flag a binding to a local variable', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:local' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('flags per-fill boundVariables on a remote variable with no library', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			fills: [
				{
					type: 'SOLID',
					color: { r: 0, g: 0, b: 1 },
					boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:unlinked' } },
				},
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('fills[0].boundVariables.color');
	});

	it('no-ops gracefully when ctx.tokens is undefined', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:unlinked' } },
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
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:unlinked' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('skips bindings whose target id is not in the index — the rule is about remote-but-resolved, not unknown', () => {
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:never_seen' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens });
		expect(findFor(report.findings)).toEqual([]);
	});

	it('shows the original Figma name (figmaName) in the message rather than the snake-cased name', () => {
		const tokensWithFigmaName = createTokenIndex({
			...TOKENS,
			variables: {
				...TOKENS.variables,
				'VariableID:unlinked': {
					...TOKENS.variables['VariableID:unlinked']!,
					figmaName: 'orphan/Blue Hue',
				},
			},
		});
		const node = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'VariableID:unlinked' } },
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1'], { tokens: tokensWithFigmaName });
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.message).toContain('orphan/Blue Hue');
		expect(findings[0]?.message).not.toMatch(/`orphan_blue`/);
	});
});
