import { describe, expect, it } from 'vitest';
import { transformSvg, rgbToHex, type TransformContext } from '../../src/transform-svg.js';

// Minimal node shape that satisfies the subset transform-svg.ts reads. Cast through unknown
// because @figma/rest-api-spec's Node union is massive and we only touch a few fields.
function makeCtx(nodeLike: unknown, styles: Record<string, { name: string }> = {}): TransformContext {
	return { node: nodeLike as TransformContext['node'], styles };
}

describe('rgbToHex', () => {
	it('converts Figma 0-1 floats to uppercase 6-char hex', () => {
		expect(rgbToHex({ r: 0.9137254953384399, g: 0.2823529541492462, b: 0.239215686917305 })).toBe('#E9483D');
		expect(rgbToHex({ r: 0.141, g: 0.141, b: 0.141 })).toBe('#242424');
		expect(rgbToHex({ r: 0, g: 0, b: 0 })).toBe('#000000');
		expect(rgbToHex({ r: 1, g: 1, b: 1 })).toBe('#FFFFFF');
	});
});

describe('transformSvg — color substitution', () => {
	const logoSvg = '<svg width="7" height="14" viewBox="0 0 7 14" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M1 1L2 2" stroke="#E9483D"/></svg>';
	const logoNode = {
		id: '87:3137',
		type: 'COMPONENT',
		children: [
			{
				id: '87:3136',
				type: 'VECTOR',
				strokes: [
					{
						type: 'SOLID',
						color: { r: 0.9137, g: 0.2823, b: 0.2392 },
						boundVariables: { color: { id: 'VariableID:44:95' } },
					},
				],
				fills: [],
			},
		],
	};

	it('auto mode: monotone icon with a token-bound stroke → currentColor', () => {
		const { svg, changes } = transformSvg(logoSvg, makeCtx(logoNode));
		expect(svg).toContain('stroke="currentColor"');
		expect(svg).not.toContain('#E9483D');
		expect(changes).toContain('#E9483D → currentColor');
	});

	it('off mode: leaves colors alone', () => {
		const { svg } = transformSvg(logoSvg, makeCtx(logoNode), { mode: 'off' });
		expect(svg).toContain('stroke="#E9483D"');
	});

	it('auto mode: multi-color icon is NOT touched (user rule)', () => {
		const multiSvg = '<svg viewBox="0 0 10 10"><path stroke="#E9483D"/><path fill="#242424"/></svg>';
		const multiNode = {
			id: '1:1',
			type: 'COMPONENT',
			children: [
				{ id: '1:2', type: 'VECTOR', fills: [], strokes: [{ type: 'SOLID', color: { r: 0.914, g: 0.282, b: 0.239 }, boundVariables: { color: { id: 'VariableID:A' } } }] },
				{ id: '1:3', type: 'VECTOR', strokes: [], fills: [{ type: 'SOLID', color: { r: 0.141, g: 0.141, b: 0.141 }, boundVariables: { color: { id: 'VariableID:B' } } }] },
			],
		};
		const { svg } = transformSvg(multiSvg, makeCtx(multiNode));
		expect(svg).toContain('stroke="#E9483D"');
		expect(svg).toContain('fill="#242424"');
	});

	it('currentColor mode forces substitution even when multi-color', () => {
		const multiSvg = '<svg viewBox="0 0 10 10"><path stroke="#E9483D"/><path fill="#242424"/></svg>';
		const multiNode = {
			id: '1:1',
			type: 'COMPONENT',
			children: [
				{ id: '1:2', type: 'VECTOR', fills: [], strokes: [{ type: 'SOLID', color: { r: 0.914, g: 0.282, b: 0.239 }, boundVariables: { color: { id: 'VariableID:A' } } }] },
				{ id: '1:3', type: 'VECTOR', strokes: [], fills: [{ type: 'SOLID', color: { r: 0.141, g: 0.141, b: 0.141 }, boundVariables: { color: { id: 'VariableID:B' } } }] },
			],
		};
		const { svg } = transformSvg(multiSvg, makeCtx(multiNode), { mode: 'currentColor' });
		expect(svg).toContain('stroke="currentColor"');
		expect(svg).toContain('fill="currentColor"');
	});

	it('literal (unbound) colors are left alone even in auto mode', () => {
		const svgIn = '<svg viewBox="0 0 10 10"><path fill="#ABCDEF"/></svg>';
		const node = { id: '1:1', type: 'VECTOR', fills: [{ type: 'SOLID', color: { r: 0.67, g: 0.8, b: 0.94 } /* no boundVariables, no styleId */ }], strokes: [] };
		const { svg } = transformSvg(svgIn, makeCtx(node));
		expect(svg).toContain('fill="#ABCDEF"');
	});

	it('cssVar mode with resolveTokenName produces var(--name)', () => {
		const { svg } = transformSvg(logoSvg, makeCtx(logoNode), {
			mode: 'cssVar',
			resolveTokenName: (b) => (b.kind === 'variable' && b.id === 'VariableID:44:95' ? 'brand_primary' : null),
		});
		expect(svg).toContain('stroke="var(--brand_primary)"');
	});

	it('cssVar mode falls back to currentColor when resolver returns null', () => {
		const { svg } = transformSvg(logoSvg, makeCtx(logoNode), { mode: 'cssVar', resolveTokenName: () => null });
		expect(svg).toContain('stroke="currentColor"');
	});
});

describe('transformSvg — style references and reject patterns', () => {
	const placeholderSvg = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" d="M10 18..." fill="#ED21FF"/></svg>';
	// Matches the real 84:29138 shape: node has styles.fill ref, top-level styles map provides the name.
	const placeholderNode = {
		id: '84:29138',
		type: 'COMPONENT',
		children: [
			{
				id: '84:29139',
				type: 'VECTOR',
				fills: [{ type: 'SOLID', color: { r: 0.93, g: 0.129, b: 1 } }],
				strokes: [],
				styles: { fill: '84:210' },
			},
		],
	};

	it('resolves a style reference by id from the styles map', () => {
		const { svg, changes } = transformSvg(placeholderSvg, makeCtx(placeholderNode, { '84:210': { name: 'brand/primary' } }));
		expect(svg).toContain('fill="currentColor"');
		expect(changes.join(',')).toMatch(/#ED21FF → currentColor/);
	});

	it('warns by default and forces currentColor when a style name matches " | tech"', () => {
		const { svg, warnings } = transformSvg(placeholderSvg, makeCtx(placeholderNode, { '84:210': { name: 'background | tech' } }));
		expect(svg).toContain('fill="currentColor"');
		expect(svg).not.toContain('#ED21FF');
		expect(warnings.some((w) => /background/.test(w) && /tech/.test(w))).toBe(true);
	});

	it('with rejectStrategy="throw", a " | tech" binding aborts the export (CI-gate mode)', () => {
		expect(() => transformSvg(placeholderSvg, makeCtx(placeholderNode, { '84:210': { name: 'background | tech' } }), { rejectStrategy: 'throw' })).toThrow(/design-time placeholder/);
	});

	it('custom reject patterns override the default', () => {
		// With custom rejectPatterns, only "tbd" is rejected; "| tech" passes.
		const ok = transformSvg(placeholderSvg, makeCtx(placeholderNode, { '84:210': { name: 'something | tech' } }), {
			rejectPatterns: [/\btbd\b/i],
		});
		expect(ok.warnings).toEqual([]);

		expect(() =>
			transformSvg(placeholderSvg, makeCtx(placeholderNode, { '84:210': { name: 'tbd color' } }), {
				rejectPatterns: [/\btbd\b/i],
				rejectStrategy: 'throw',
			}),
		).toThrow();
	});
});

describe('transformSvg — structural cleanup', () => {
	it('strips width and height from the <svg> root', () => {
		const svgIn = '<svg width="32" height="32" viewBox="0 0 32 32" fill="none"><path fill="#000"/></svg>';
		const { svg, changes } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off' });
		expect(svg).not.toMatch(/<svg[^>]*\bwidth=/);
		expect(svg).not.toMatch(/<svg[^>]*\bheight=/);
		expect(svg).toContain('viewBox="0 0 32 32"');
		expect(changes).toContain('stripped width/height on <svg>');
	});

	it('respects stripDimensions=false', () => {
		const svgIn = '<svg width="32" height="32" viewBox="0 0 32 32"><path/></svg>';
		const { svg } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off', stripDimensions: false });
		expect(svg).toContain('width="32"');
		expect(svg).toContain('height="32"');
	});

	it('strips xmlns:xlink when no xlink:* attrs are present', () => {
		const svgIn = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><path/></svg>';
		const { svg } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off', stripDimensions: false });
		expect(svg).not.toContain('xmlns:xlink');
	});

	it('keeps xmlns:xlink when any xlink:* reference exists', () => {
		const svgIn = '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><use xlink:href="#a"/></svg>';
		const { svg } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off', stripDimensions: false });
		expect(svg).toContain('xmlns:xlink');
	});

	it('flattens attribute-less <g> wrappers', () => {
		const svgIn = '<svg><g><g><path fill="#000"/></g></g></svg>';
		const { svg } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off', stripDimensions: false });
		expect(svg).toBe('<svg><path fill="#000"/></svg>');
	});

	it('does NOT flatten <g> wrappers with attributes', () => {
		const svgIn = '<svg><g transform="translate(1,2)"><path/></g></svg>';
		const { svg } = transformSvg(svgIn, makeCtx({ type: 'VECTOR' }), { mode: 'off', stripDimensions: false });
		expect(svg).toContain('<g transform="translate(1,2)">');
	});
});
