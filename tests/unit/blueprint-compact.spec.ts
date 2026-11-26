import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import {
	applyCompactionRules,
	compactBoundColors,
	compactBoundTextStyle,
	compactComponentPropertyDefaults,
	compactDefaults,
	compactGeometry,
	compactStyleDefaults,
	rgbaToHex,
} from '../../src/blueprint-compact.js';

function makeResponse(rootId: string, document: unknown): GetFileNodesResponse {
	return {
		nodes: {
			[rootId]: {
				document,
				components: {},
				componentSets: {},
				styles: {},
				schemaVersion: 0,
			},
		},
	} as unknown as GetFileNodesResponse;
}

describe('rgbaToHex', () => {
	it('emits #rrggbb for opaque colors', () => {
		expect(rgbaToHex({ r: 1, g: 0, b: 0, a: 1 })).toBe('#ff0000');
		expect(rgbaToHex({ r: 0.2, g: 0.2, b: 0.2, a: 1 })).toBe('#333333');
		expect(rgbaToHex({ r: 0, g: 0, b: 0, a: 1 })).toBe('#000000');
	});

	it('emits #rrggbbaa when alpha < 1', () => {
		// 0x80 = 128 = round(0.5 * 255)
		expect(rgbaToHex({ r: 0, g: 0, b: 0, a: 0.5 })).toBe('#00000080');
		expect(rgbaToHex({ r: 1, g: 1, b: 1, a: 0 })).toBe('#ffffff00');
	});

	it('treats missing alpha as opaque (Figma payloads sometimes omit `a`)', () => {
		// `a` defaults to 1 → no alpha byte appended
		expect(rgbaToHex({ r: 0.5, g: 0.5, b: 0.5 } as { r: number; g: number; b: number })).toBe('#808080');
	});

	it('clamps and rounds out-of-range channels', () => {
		expect(rgbaToHex({ r: -0.1, g: 1.5, b: 0.5, a: 1 })).toBe('#00ff80');
	});
});

describe('compactBoundColors', () => {
	it('drops paint.color when paint.boundVariables.color is set', () => {
		const node = {
			id: '1',
			type: 'RECTANGLE',
			fills: [{ type: 'SOLID', color: { r: 0.9, g: 0.3, b: 0.2, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:brand' } } }],
		};
		compactBoundColors(node as never);
		expect(node.fills[0]).not.toHaveProperty('color');
		expect(node.fills[0].boundVariables).toBeDefined();
	});

	it('converts unbound paint.color to hex in place', () => {
		const node = { id: '1', type: 'RECTANGLE', fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2, a: 1 } }] };
		compactBoundColors(node as never);
		expect(node.fills[0].color as unknown).toBe('#333333');
	});

	it('strips paint-level defaults (blendMode=NORMAL, type=SOLID) on fills/strokes/background', () => {
		const node = {
			id: '1',
			type: 'FRAME',
			fills: [{ blendMode: 'NORMAL', type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }],
			strokes: [{ blendMode: 'NORMAL', type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
			background: [{ blendMode: 'NORMAL', type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5, a: 1 } }],
		};
		compactBoundColors(node as never);
		// blendMode and type stripped; color converted to hex
		expect(node.fills[0]).toEqual({ color: '#ff0000' });
		expect(node.strokes[0]).toEqual({ color: '#000000' });
		expect(node.background[0]).toEqual({ color: '#808080' });
	});

	it('keeps paint-level non-default blendMode and type', () => {
		const node = {
			id: '1',
			type: 'FRAME',
			fills: [
				{ blendMode: 'MULTIPLY', type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } },
				{ blendMode: 'NORMAL', type: 'GRADIENT_LINEAR', gradientStops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }] },
			],
		};
		compactBoundColors(node as never);
		// MULTIPLY stays; type SOLID stripped
		expect(node.fills[0]).toEqual({ blendMode: 'MULTIPLY', color: '#000000' });
		// blendMode NORMAL stripped; type GRADIENT_LINEAR stays
		expect((node.fills[1] as unknown as { type: string }).type).toBe('GRADIENT_LINEAR');
		expect((node.fills[1] as unknown as { blendMode?: unknown }).blendMode).toBeUndefined();
	});

	it('handles legacy `background` paint array the same way as `fills`', () => {
		// `background` is the older paint-array field Figma still emits
		// alongside the scalar `backgroundColor`. Same shape as `fills`.
		const node = {
			id: '1',
			type: 'FRAME',
			background: [
				{ blendMode: 'NORMAL', type: 'SOLID', color: { r: 0.9875, g: 0.9875, b: 0.9875, a: 1 } },
				{ blendMode: 'NORMAL', type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:bg' } } },
			],
		};
		compactBoundColors(node as never);
		expect((node.background[0] as unknown as { color: string }).color).toBe('#fcfcfc');
		expect(node.background[1]).not.toHaveProperty('color');
	});

	it('handles strokes the same way as fills', () => {
		const node = {
			id: '1',
			type: 'RECTANGLE',
			strokes: [
				{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } },
				{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:x' } } },
			],
		};
		compactBoundColors(node as never);
		expect(node.strokes[0].color as unknown).toBe('#ff0000');
		expect(node.strokes[1]).not.toHaveProperty('color');
	});

	it('converts node.backgroundColor to hex (transparent → #00000000)', () => {
		const node = { id: '1', type: 'FRAME', backgroundColor: { r: 0, g: 0, b: 0, a: 0 } };
		compactBoundColors(node as never);
		expect((node as unknown as { backgroundColor: string }).backgroundColor).toBe('#00000000');
	});

	it('compacts gradient stop colors (bound → drop, unbound → hex)', () => {
		const node = {
			id: '1',
			type: 'RECTANGLE',
			fills: [
				{
					type: 'GRADIENT_LINEAR',
					gradientStops: [
						{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
						{ position: 1, color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:x' } } },
					],
				},
			],
		};
		compactBoundColors(node as never);
		const fill = node.fills[0] as unknown as { gradientStops: Array<{ color?: unknown }> };
		expect(fill.gradientStops[0]!.color).toBe('#ff0000');
		expect(fill.gradientStops[1]!).not.toHaveProperty('color');
	});

	it('compacts effect colors (drop-shadow etc.)', () => {
		const node = {
			id: '1',
			type: 'FRAME',
			effects: [
				{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.25 }, offset: { x: 0, y: 4 }, radius: 4 },
				{ type: 'DROP_SHADOW', color: { r: 1, g: 1, b: 1, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:shadow' } }, offset: { x: 0, y: 0 }, radius: 1 },
			],
		};
		compactBoundColors(node as never);
		expect((node.effects[0] as unknown as { color: string }).color).toBe('#00000040');
		expect(node.effects[1]).not.toHaveProperty('color');
	});

	it('leaves a paint without color or boundVariables.color alone (no field to strike)', () => {
		const node = { id: '1', type: 'RECTANGLE', fills: [{ type: 'IMAGE', imageRef: 'abc' }] };
		const before = JSON.parse(JSON.stringify(node));
		compactBoundColors(node as never);
		expect(node).toEqual(before);
	});
});

describe('compactBoundTextStyle', () => {
	it('drops typography fields from style{} when styles.text is bound', () => {
		const node = {
			id: '1',
			type: 'TEXT',
			styles: { text: 'S:h1_hash' },
			style: {
				fontFamily: 'Sitka',
				fontSize: 36,
				lineHeightPx: 54,
				letterSpacing: 0,
				textAlignHorizontal: 'LEFT',
				textAutoResize: 'HEIGHT',
			},
		};
		compactBoundTextStyle(node as never);
		// typography removed
		expect(node.style).not.toHaveProperty('fontFamily');
		expect(node.style).not.toHaveProperty('fontSize');
		expect(node.style).not.toHaveProperty('lineHeightPx');
		expect(node.style).not.toHaveProperty('letterSpacing');
		// layout fields preserved
		expect(node.style.textAlignHorizontal).toBe('LEFT');
		expect(node.style.textAutoResize).toBe('HEIGHT');
	});

	it('drops the entire style{} block when nothing remains after typography stripping', () => {
		const node = {
			id: '1',
			type: 'TEXT',
			styles: { text: 'S:h1_hash' },
			style: { fontFamily: 'Sitka', fontSize: 36 },
		};
		compactBoundTextStyle(node as never);
		expect(node).not.toHaveProperty('style');
	});

	it('strips typography even when boundVariables overrides a typography prop — the inline style is a redundant resolved snapshot either way', () => {
		// The override lives in `boundVariables.fontFamily`; the literal
		// "Sitka" in `style.fontFamily` is just the export-time snapshot
		// of resolving that variable. Strip it — the binding is the
		// source of truth for the divergence; the registry handles the
		// rest. Layout fields stay.
		const node = {
			id: '1',
			type: 'TEXT',
			styles: { text: 'S:h1_hash' },
			style: { fontFamily: 'Sitka', fontSize: 36, textAlignHorizontal: 'LEFT' },
			boundVariables: { fontFamily: { type: 'VARIABLE_ALIAS', id: 'V:font_main' } },
		};
		compactBoundTextStyle(node as never);
		expect(node.style).toEqual({ textAlignHorizontal: 'LEFT' });
		// boundVariables block is untouched — that's how consumers see the override
		expect(node.boundVariables).toEqual({ fontFamily: { type: 'VARIABLE_ALIAS', id: 'V:font_main' } });
	});

	it('does nothing when styles.text is not set (no bound style → inline style is the source of truth)', () => {
		const node = {
			id: '1',
			type: 'TEXT',
			style: { fontFamily: 'Sitka', fontSize: 36 },
		};
		const before = JSON.parse(JSON.stringify(node));
		compactBoundTextStyle(node as never);
		expect(node).toEqual(before);
	});

	it('does nothing for non-TEXT nodes even if they happen to have a style{} block', () => {
		const node = { id: '1', type: 'RECTANGLE', styles: { text: 'S:abc' }, style: { fontSize: 12 } };
		const before = JSON.parse(JSON.stringify(node));
		compactBoundTextStyle(node as never);
		expect(node).toEqual(before);
	});
});

describe('compactDefaults', () => {
	it('drops scalar defaults: scrollBehavior=SCROLLS, blendMode=PASS_THROUGH, strokeAlign=INSIDE, strokeWeight=1, layoutWrap=NO_WRAP', () => {
		const node = { id: '1', type: 'FRAME', scrollBehavior: 'SCROLLS', blendMode: 'PASS_THROUGH', strokeAlign: 'INSIDE', strokeWeight: 1, layoutWrap: 'NO_WRAP' };
		compactDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'FRAME' });
	});

	it('keeps non-default scalars', () => {
		const node = { id: '1', type: 'FRAME', scrollBehavior: 'FIXED', blendMode: 'MULTIPLY', strokeAlign: 'OUTSIDE', strokeWeight: 2, layoutWrap: 'WRAP' };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops empty-array defaults: effects, fills, strokes, background, overrides, interactions, characterStyleOverrides', () => {
		const node = { id: '1', type: 'FRAME', effects: [], fills: [], strokes: [], background: [], overrides: [], interactions: [], characterStyleOverrides: [] };
		compactDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'FRAME' });
	});

	it('keeps non-empty arrays', () => {
		const node = { id: '1', type: 'FRAME', fills: [{ type: 'SOLID' }], effects: [{ type: 'DROP_SHADOW' }] };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops lineTypes=["NONE"] and lineIndentations=[0] (single-element default arrays)', () => {
		const node = { id: '1', type: 'TEXT', lineTypes: ['NONE'], lineIndentations: [0] };
		compactDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'TEXT' });
	});

	it('keeps lineTypes / lineIndentations when not the default shape', () => {
		const node = { id: '1', type: 'TEXT', lineTypes: ['ORDERED'], lineIndentations: [4] };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops empty styleOverrideTable {}', () => {
		const node = { id: '1', type: 'TEXT', styleOverrideTable: {} };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('styleOverrideTable');
	});

	it('keeps styleOverrideTable when it has entries', () => {
		const node = { id: '1', type: 'TEXT', styleOverrideTable: { '1': { fontSize: 12 } } };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops complexStrokeProperties={strokeType:"BASIC"} (its only default shape)', () => {
		const node = { id: '1', type: 'FRAME', complexStrokeProperties: { strokeType: 'BASIC' } };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('complexStrokeProperties');
	});

	it('keeps complexStrokeProperties when it carries non-default fields', () => {
		const node = { id: '1', type: 'FRAME', complexStrokeProperties: { strokeType: 'BASIC', strokeCap: 'ROUND' } };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops constraints={vertical:"TOP",horizontal:"LEFT"} (the auto-layout default)', () => {
		const node = { id: '1', type: 'RECTANGLE', constraints: { vertical: 'TOP', horizontal: 'LEFT' } };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('constraints');
	});

	it('keeps constraints when either axis diverges from the default', () => {
		const node = { id: '1', type: 'RECTANGLE', constraints: { vertical: 'CENTER', horizontal: 'LEFT' } };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops absoluteRenderBounds when null', () => {
		const node = { id: '1', type: 'FRAME', absoluteRenderBounds: null };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('absoluteRenderBounds');
	});

	it('keeps absoluteRenderBounds when populated (most nodes have actual bounds)', () => {
		const node = { id: '1', type: 'FRAME', absoluteRenderBounds: { x: 0, y: 0, width: 100, height: 100 } };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops layoutVersion unconditionally — Figma internal versioning', () => {
		const node = { id: '1', type: 'FRAME', layoutVersion: 5 };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('layoutVersion');
	});

	it('drops backgroundColor when transparent — both raw RGBA and post-hex form', () => {
		const a = { id: '1', type: 'FRAME', backgroundColor: '#00000000' };
		compactDefaults(a as never);
		expect(a).not.toHaveProperty('backgroundColor');

		const b = { id: '1', type: 'FRAME', backgroundColor: { r: 0, g: 0, b: 0, a: 0 } };
		compactDefaults(b as never);
		expect(b).not.toHaveProperty('backgroundColor');
	});

	it('keeps backgroundColor when the value carries actual color', () => {
		const node = { id: '1', type: 'FRAME', backgroundColor: '#f9f5e9' };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});
});

describe('compactStyleDefaults', () => {
	it('drops style.textAlignHorizontal=LEFT and style.textAlignVertical=TOP on TEXT nodes', () => {
		const node = { id: '1', type: 'TEXT', style: { textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP', textAutoResize: 'HEIGHT' } };
		compactStyleDefaults(node as never);
		expect(node.style).toEqual({ textAutoResize: 'HEIGHT' });
	});

	it('keeps non-default alignment values', () => {
		const node = { id: '1', type: 'TEXT', style: { textAlignHorizontal: 'CENTER', textAlignVertical: 'CENTER' } };
		const before = JSON.parse(JSON.stringify(node));
		compactStyleDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('drops the whole style{} block when nothing remains after defaults stripping', () => {
		const node = { id: '1', type: 'TEXT', style: { textAlignHorizontal: 'LEFT', textAlignVertical: 'TOP' } };
		compactStyleDefaults(node as never);
		expect(node).not.toHaveProperty('style');
	});

	it('does nothing for non-TEXT nodes', () => {
		const node = { id: '1', type: 'RECTANGLE', style: { textAlignHorizontal: 'LEFT' } };
		const before = JSON.parse(JSON.stringify(node));
		compactStyleDefaults(node as never);
		expect(node).toEqual(before);
	});
});

describe('compactComponentPropertyDefaults', () => {
	it('strips empty preferredValues:[] and empty boundVariables:{} from each prop entry', () => {
		const node = {
			id: '1',
			type: 'INSTANCE',
			componentProperties: {
				'icon#1:1': { type: 'INSTANCE_SWAP', value: '99:1', preferredValues: [] },
				iconOnly: { value: 'true', type: 'VARIANT', boundVariables: {} },
			},
		};
		compactComponentPropertyDefaults(node as never);
		expect(node.componentProperties['icon#1:1']).toEqual({ type: 'INSTANCE_SWAP', value: '99:1' });
		expect(node.componentProperties.iconOnly).toEqual({ value: 'true', type: 'VARIANT' });
	});

	it('keeps populated preferredValues and boundVariables', () => {
		const node = {
			id: '1',
			type: 'INSTANCE',
			componentProperties: {
				'icon#1:1': { type: 'INSTANCE_SWAP', value: '99:1', preferredValues: [{ key: 'abc', type: 'COMPONENT' }] },
				theme: { value: 'dark', type: 'VARIANT', boundVariables: { value: { type: 'VARIABLE_ALIAS', id: 'V:t' } } },
			},
		};
		const before = JSON.parse(JSON.stringify(node));
		compactComponentPropertyDefaults(node as never);
		expect(node).toEqual(before);
	});

	it('does nothing when componentProperties is absent', () => {
		const node = { id: '1', type: 'FRAME' };
		compactComponentPropertyDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'FRAME' });
	});
});

describe('compactDefaults — additional Tier 1 rules', () => {
	it('drops clipsContent=false (Figma frames default to non-clipping)', () => {
		const node = { id: '1', type: 'FRAME', clipsContent: false };
		compactDefaults(node as never);
		expect(node).not.toHaveProperty('clipsContent');
	});

	it('keeps clipsContent=true (designer turned clipping on)', () => {
		const node = { id: '1', type: 'FRAME', clipsContent: true };
		compactDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'FRAME', clipsContent: true });
	});

	it('drops layoutAlign=INHERIT and layoutGrow=0 (auto-layout-child defaults)', () => {
		const node = { id: '1', type: 'RECTANGLE', layoutAlign: 'INHERIT', layoutGrow: 0 };
		compactDefaults(node as never);
		expect(node).toEqual({ id: '1', type: 'RECTANGLE' });
	});

	it('keeps layoutAlign=STRETCH and layoutGrow=1', () => {
		const node = { id: '1', type: 'RECTANGLE', layoutAlign: 'STRETCH', layoutGrow: 1 };
		const before = JSON.parse(JSON.stringify(node));
		compactDefaults(node as never);
		expect(node).toEqual(before);
	});
});

describe('compactGeometry', () => {
	it('drops absoluteRenderBounds entirely (duplicate of bbox in 99% of cases)', () => {
		const node = { id: '1', type: 'FRAME', absoluteRenderBounds: { x: 100, y: 200, width: 50, height: 50 } };
		compactGeometry(node as never);
		expect(node).not.toHaveProperty('absoluteRenderBounds');
	});

	it('reduces absoluteBoundingBox to {width, height} dropping x/y', () => {
		const node = { id: '1', type: 'FRAME', absoluteBoundingBox: { x: 40587.5, y: -4398.5, width: 768, height: 90 } };
		compactGeometry(node as never);
		expect(node.absoluteBoundingBox).toEqual({ width: 768, height: 90 });
	});

	it('rounds sub-pixel floats to integers (snap-to-grid noise removal)', () => {
		const node = { id: '1', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 333.10546875, height: 32.70361328125 } };
		compactGeometry(node as never);
		expect(node.absoluteBoundingBox).toEqual({ width: 333, height: 33 });
	});

	it('drops absoluteBoundingBox entirely when no width/height survive', () => {
		const node = { id: '1', type: 'FRAME', absoluteBoundingBox: { x: 100, y: 200 } };
		compactGeometry(node as never);
		expect(node).not.toHaveProperty('absoluteBoundingBox');
	});

	it('keeps width-only or height-only bounding boxes', () => {
		const a = { id: '1', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 200 } };
		compactGeometry(a as never);
		expect(a.absoluteBoundingBox).toEqual({ width: 200 });

		const b = { id: '1', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, height: 50 } };
		compactGeometry(b as never);
		expect(b.absoluteBoundingBox).toEqual({ height: 50 });
	});

	it('does nothing when neither field is present', () => {
		const node = { id: '1', type: 'FRAME' };
		compactGeometry(node as never);
		expect(node).toEqual({ id: '1', type: 'FRAME' });
	});

	it('leaves other geometry fields alone (e.g. effect.offset.x/y)', () => {
		const node = {
			id: '1',
			type: 'FRAME',
			absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 },
			effects: [{ type: 'DROP_SHADOW', offset: { x: 0, y: 4 }, radius: 4 }],
		};
		compactGeometry(node as never);
		expect((node as unknown as { effects: Array<{ offset: unknown }> }).effects[0]!.offset).toEqual({ x: 0, y: 4 });
	});
});

describe('applyCompactionRules', () => {
	it('walks the tree and applies every rule', () => {
		const document = {
			id: '1:1',
			name: 'frame',
			type: 'FRAME',
			backgroundColor: { r: 0.95, g: 0.95, b: 0.95, a: 1 },
			children: [
				{
					id: '1:2',
					name: 'rect',
					type: 'RECTANGLE',
					fills: [{ type: 'SOLID', color: { r: 0.9, g: 0.3, b: 0.2, a: 1 }, boundVariables: { color: { type: 'VARIABLE_ALIAS', id: 'V:brand' } } }],
				},
				{
					id: '1:3',
					name: 'text',
					type: 'TEXT',
					styles: { text: 'S:body_hash' },
					style: { fontFamily: 'Sitka', fontSize: 18, textAlignHorizontal: 'LEFT' },
					fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.2, b: 0.2, a: 1 } }],
				},
			],
		};
		applyCompactionRules(makeResponse('1:1', document));
		const root = document as unknown as { backgroundColor: string; children: Array<{ fills?: Array<{ color?: unknown }>; style?: Record<string, unknown> }> };
		expect(root.backgroundColor).toBe('#f2f2f2');
		// Rect: bound color stripped
		expect(root.children[0]!.fills![0]!).not.toHaveProperty('color');
		// Text: typography stripped (bound to a text style); layout default
		// `textAlignHorizontal: "LEFT"` also stripped by `compactStyleDefaults`,
		// leaving the style{} block empty → block itself dropped.
		expect(root.children[1]!).not.toHaveProperty('style');
		// Unbound fill color → hex
		expect(root.children[1]!.fills![0]!.color).toBe('#333333');
	});
});
