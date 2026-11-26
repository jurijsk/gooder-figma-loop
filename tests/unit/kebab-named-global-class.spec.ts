import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import { runRulesOnResponse, type Finding } from '../../src/lint.js';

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
	return findings.filter((f) => f.ruleId === 'kebab-named-global-class');
}

describe('kebab-named-global-class rule', () => {
	it('flags a `.foo-bar` layer name and points at the snake form in the message', () => {
		const node = { id: '1:1', name: '.floating-panel', type: 'FRAME' };
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.severity).toBe('warn');
		expect(findings[0]?.message).toContain('.floating-panel');
		expect(findings[0]?.message).toContain('.floating_panel');
	});

	it('does not flag snake-cased `.foo_bar` layer names', () => {
		const node = { id: '1:1', name: '.floating_panel', type: 'FRAME' };
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('does not flag non-`.`-prefixed kebab names (regular layers / lowercase components)', () => {
		const node = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: 'pill-filled', type: 'FRAME' },
				{ id: '1:3', name: 'chevron-right', type: 'COMPONENT' },
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		expect(findFor(report.findings)).toEqual([]);
	});

	it('dedupes by class name — the same `.foo-bar` on three siblings emits one finding', () => {
		const node = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: '.foo-bar', type: 'FRAME' },
				{ id: '1:3', name: '.foo-bar', type: 'FRAME' },
				{ id: '1:4', name: '.foo-bar', type: 'FRAME' },
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		expect(findFor(report.findings)).toHaveLength(1);
	});

	it('emits separate findings for distinct misnamed classes', () => {
		const node = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: '.foo-bar', type: 'FRAME' },
				{ id: '1:3', name: '.baz-qux', type: 'FRAME' },
			],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(2);
		const titles = findings.map((f) => f.nodeName).sort();
		expect(titles).toEqual(['.baz-qux', '.foo-bar']);
	});

	it('walks deep — grandchildren still get flagged', () => {
		const node = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1:2', name: 'mid', type: 'FRAME', children: [{ id: '1:3', name: '.deep-thing', type: 'FRAME' }] }],
		};
		const report = runRulesOnResponse(makeResponse('1:1', node), 'FK', ['1:1']);
		const findings = findFor(report.findings);
		expect(findings).toHaveLength(1);
		expect(findings[0]?.nodeId).toBe('1:3');
	});
});
