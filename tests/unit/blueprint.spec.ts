import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse, Style } from '@figma/rest-api-spec';
import { canonicalizeStyleRefs, normalizeKebabLayerClassNames } from '../../src/blueprint.js';

/* Build a one-root response with a `styles` bridge map and a document
 * subtree the test wants to walk. The bridge mirrors REST's per-root
 * `styles` map: keyed by `<page>:<node>`, valued with the published
 * `key` (the bare hash; the canonical id is `S:<key>`). */
function makeResponse(rootId: string, document: unknown, styles: Record<string, Style> = {}): GetFileNodesResponse {
	return {
		nodes: {
			[rootId]: {
				document,
				components: {},
				componentSets: {},
				styles,
				schemaVersion: 0,
			},
		},
	} as unknown as GetFileNodesResponse;
}

function styleEntry(key: string, name: string, type: Style['styleType']): Style {
	return { key, name, styleType: type, description: '', remote: false } as Style;
}

describe('canonicalizeStyleRefs', () => {
	it('rewrites node.styles.<slot> from page:node form to S:<hash> form using the response bridge', () => {
		const document = {
			id: '1:1',
			name: 'text',
			type: 'TEXT',
			styles: { text: '112:430', fill: '203:11' },
		};
		const bridge: Record<string, Style> = {
			'112:430': styleEntry('5ed659a8d8b06bf', 'h1_heading', 'TEXT'),
			'203:11': styleEntry('a94f4db1832d24b', 'brand_fill', 'FILL'),
		};
		const out = canonicalizeStyleRefs(makeResponse('1:1', document, bridge));
		const root = out.nodes['1:1']!.document as unknown as { styles: Record<string, string> };
		expect(root.styles.text).toBe('S:5ed659a8d8b06bf');
		expect(root.styles.fill).toBe('S:a94f4db1832d24b');
	});

	it('passes through refs that are already in S:<hash> form unchanged', () => {
		const document = {
			id: '1:1',
			name: 'text',
			type: 'TEXT',
			styles: { text: 'S:already_canonical' },
		};
		const out = canonicalizeStyleRefs(makeResponse('1:1', document));
		const root = out.nodes['1:1']!.document as unknown as { styles: Record<string, string> };
		expect(root.styles.text).toBe('S:already_canonical');
	});

	it('strips a trailing comma when canonicalizing — REST sometimes emits `S:abc,`', () => {
		const document = {
			id: '1:1',
			name: 'text',
			type: 'TEXT',
			styles: { text: 'S:abc123,' },
		};
		const out = canonicalizeStyleRefs(makeResponse('1:1', document));
		const root = out.nodes['1:1']!.document as unknown as { styles: Record<string, string> };
		expect(root.styles.text).toBe('S:abc123');
	});

	it('passes through unknown refs (no entry in the bridge map and not S:-prefixed) without throwing', () => {
		const document = {
			id: '1:1',
			name: 'text',
			type: 'TEXT',
			styles: { text: '999:999' },
		};
		const out = canonicalizeStyleRefs(makeResponse('1:1', document));
		const root = out.nodes['1:1']!.document as unknown as { styles: Record<string, string> };
		// Conservative: leave the original in place. Downstream lookups will
		// miss, which is the same outcome as if we hadn't touched the field.
		expect(root.styles.text).toBe('999:999');
	});

	it('walks the entire tree — bindings on grandchildren get rewritten too', () => {
		const document = {
			id: '1:1',
			name: 'a',
			type: 'FRAME',
			children: [
				{
					id: '1:2',
					name: 'b',
					type: 'FRAME',
					children: [{ id: '1:3', name: 'c', type: 'TEXT', styles: { text: '112:430' } }],
				},
			],
		};
		const bridge: Record<string, Style> = { '112:430': styleEntry('grandchild_hash', 'h1', 'TEXT') };
		const out = canonicalizeStyleRefs(makeResponse('1:1', document, bridge));
		const grandchild = (out.nodes['1:1']!.document as unknown as { children: { children: { styles: Record<string, string> }[] }[] }).children[0]!.children[0]!;
		expect(grandchild.styles.text).toBe('S:grandchild_hash');
	});

	it('uses the bridge merged across roots — a ref defined under one root resolves on a node under another', () => {
		const docA = { id: '10:1', name: 'a', type: 'FRAME' };
		const docB = { id: '20:1', name: 'b', type: 'TEXT', styles: { text: '99:5' } };
		const bridgeOnA: Record<string, Style> = { '99:5': styleEntry('cross_root_hash', 'shared', 'TEXT') };
		const response = {
			nodes: {
				'10:1': { document: docA, components: {}, componentSets: {}, styles: bridgeOnA, schemaVersion: 0 },
				'20:1': { document: docB, components: {}, componentSets: {}, styles: {}, schemaVersion: 0 },
			},
		} as unknown as GetFileNodesResponse;
		const out = canonicalizeStyleRefs(response);
		const root = out.nodes['20:1']!.document as unknown as { styles: Record<string, string> };
		expect(root.styles.text).toBe('S:cross_root_hash');
	});

	it('does not add design_tokens arrays or a design_tokens_index', () => {
		const document = {
			id: '1:1',
			name: 'text',
			type: 'TEXT',
			boundVariables: { cornerRadius: { type: 'VARIABLE_ALIAS', id: 'V:body' } },
			styles: { text: '112:430' },
		};
		const bridge: Record<string, Style> = { '112:430': styleEntry('h1_hash', 'h1', 'TEXT') };
		const out = canonicalizeStyleRefs(makeResponse('1:1', document, bridge)) as unknown as { design_tokens_index?: unknown; nodes: Record<string, { document: { design_tokens?: unknown } }> };
		expect(out.design_tokens_index).toBeUndefined();
		expect(out.nodes['1:1']!.document.design_tokens).toBeUndefined();
	});
});

describe('normalizeKebabLayerClassNames', () => {
	it('rewrites a `.foo-bar` layer name to `.foo_bar` and returns the rewrite', () => {
		const document = { id: '1:1', name: '.floating-panel', type: 'FRAME' };
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toEqual([{ nodeId: '1:1', nodeType: 'FRAME', before: '.floating-panel', after: '.floating_panel' }]);
		expect((response.nodes['1:1']!.document as unknown as { name: string }).name).toBe('.floating_panel');
	});

	it('leaves snake-cased `.foo_bar` layer names untouched', () => {
		const document = { id: '1:1', name: '.floating_panel', type: 'FRAME' };
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toEqual([]);
		expect((response.nodes['1:1']!.document as unknown as { name: string }).name).toBe('.floating_panel');
	});

	it('does not touch non-`.`-prefixed kebab names — e.g. `pill-filled` is a regular layer name', () => {
		const document = { id: '1:1', name: 'pill-filled', type: 'FRAME' };
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toEqual([]);
		expect((response.nodes['1:1']!.document as unknown as { name: string }).name).toBe('pill-filled');
	});

	it('does not touch component-style names that start with `.` but are not identifier-shaped (e.g. multi-token `.foo bar`)', () => {
		// The regex requires a clean `.<ident>` shape with optional trailing whitespace.
		const document = { id: '1:1', name: '.foo bar', type: 'FRAME' };
		const response = makeResponse('1:1', document);
		expect(normalizeKebabLayerClassNames(response)).toEqual([]);
	});

	it('walks the entire tree — grandchildren get rewritten too', () => {
		const document = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '1:2',
					name: '.outer',
					type: 'FRAME',
					children: [{ id: '1:3', name: '.inner-thing', type: 'FRAME' }],
				},
			],
		};
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toEqual([{ nodeId: '1:3', nodeType: 'FRAME', before: '.inner-thing', after: '.inner_thing' }]);
		const grandchild = (response.nodes['1:1']!.document as unknown as { children: { children: { name: string }[] }[] }).children[0]!.children[0]!;
		expect(grandchild.name).toBe('.inner_thing');
	});

	it('reports one rewrite per node — duplicate class names on multiple nodes each get an entry', () => {
		const document = {
			id: '1:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '1:2', name: '.foo-bar', type: 'FRAME' },
				{ id: '1:3', name: '.foo-bar', type: 'INSTANCE' },
			],
		};
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toHaveLength(2);
		expect(rewrites.map((r) => r.nodeId).sort()).toEqual(['1:2', '1:3']);
	});

	it('tolerates trailing whitespace on the layer name (Figma users sometimes leave one)', () => {
		const document = { id: '1:1', name: '.foo-bar ', type: 'FRAME' };
		const response = makeResponse('1:1', document);
		const rewrites = normalizeKebabLayerClassNames(response);
		expect(rewrites).toHaveLength(1);
		// The rewrite uses the trimmed identifier; trailing whitespace is dropped along the way.
		expect((response.nodes['1:1']!.document as unknown as { name: string }).name).toBe('.foo_bar');
	});
});
