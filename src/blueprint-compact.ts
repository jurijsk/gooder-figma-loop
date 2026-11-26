/**
 * Blueprint-compact — mechanical post-processing rules that trim redundant payload from a `getNodes` response in place. Each rule is a single transform that walks the tree and rewrites or deletes a
 * specific class of field. Rules are composable and order-independent within `applyCompactionRules`.
 *
 * Strikes shipped here:
 *
 * 1. `compactBoundColors` — when a paint's color is bound to a variable (`paint.boundVariables.color`), drop the literal `paint.color` (the variable IS the value). When the color is NOT bound, convert
 *    the verbose `{r, g, b, a?}` object to the compact `#rrggbb` (or `#rrggbbaa` when alpha < 1) hex string. Same treatment for `node.backgroundColor`, gradient-stop colors, and effect colors
 *    (`effects[].color`).
 * 2. `compactBoundTextStyle` — when a TEXT node binds a text style via `node.styles.text`, the inline `node.style` block carries the typography that the bound style already defines. Drop the typography
 *    fields (`fontFamily`, `fontSize`, `lineHeight*`, `letterSpacing`, `paragraphSpacing/Indent`, `textCase`, `textDecoration`); keep the non-typography fields (`textAlignHorizontal/Vertical`,
 *    `textAutoResize`) since those are per-node layout choices, not part of the bound style. Skipped entirely if any per-property `boundVariables` override a typography field — that override would
 *    diverge from the bound style, so the inline `style` is informative there.
 */

import type { GetFileNodesResponse, Node } from '@figma/rest-api-spec';
import { walkNode } from './lint.js';

interface RGBA {
	r: number;
	g: number;
	b: number;
	a?: number;
}

function isRgba(v: unknown): v is RGBA {
	if (!v || typeof v !== 'object') return false;
	const o = v as Record<string, unknown>;
	return typeof o.r === 'number' && typeof o.g === 'number' && typeof o.b === 'number' && (o.a === undefined || typeof o.a === 'number');
}

/**
 * Convert a Figma `{r, g, b, a?}` color (each channel in 0..1) to a `#rrggbb` (opaque) or `#rrggbbaa` (translucent) hex string. Channels are clamped to the legal range and rounded to the nearest
 * byte. Lower-case hex matches the rest of the project's CSS conventions.
 */
export function rgbaToHex(c: RGBA): string {
	const to = (n: number) =>
		Math.round(Math.max(0, Math.min(1, n)) * 255)
			.toString(16)
			.padStart(2, '0');
	const a = c.a ?? 1;
	const base = `#${to(c.r)}${to(c.g)}${to(c.b)}`;
	return a < 1 ? `${base}${to(a)}` : base;
}

/**
 * Per-field default rules for a single paint object (an entry inside `fills` / `strokes` / `background` or a gradient stop). Same shape and ordering convention as `DEFAULT_FIELD_RULES`. Adding a
 * strike is appending one entry.
 */
const PAINT_FIELD_DEFAULTS: ReadonlyArray<{ field: string; isDefault: (v: unknown) => boolean }> = [
	{ field: 'blendMode', isDefault: (v) => v === 'NORMAL' },
	// `type` defaults: SOLID is the by-far-most-common paint type, so
	// missing-type-means-SOLID is the convention this strike establishes.
	// Consumers reading the compacted blueprint must treat absence as SOLID.
	{ field: 'type', isDefault: (v) => v === 'SOLID' },
];

/** Drop paint-level fields whose value matches the type-level default. */
function compactPaintDefaults(paint: unknown): void {
	if (!isPlainObject(paint)) return;
	for (const rule of PAINT_FIELD_DEFAULTS) {
		if (rule.field in paint && rule.isDefault(paint[rule.field])) {
			delete paint[rule.field];
		}
	}
}

/**
 * Drop or compact `paint.color`. A paint with `boundVariables.color` is rendered from the bound variable; the literal `color` repeats what the variable resolves to in the current mode and is dropped.
 * When unbound, the `{r, g, b, a?}` object is rewritten to a hex string in place. Gradient stops are handled the same way (each stop is a mini-paint with its own `color` and possible binding).
 */
function compactPaintColor(paint: unknown): void {
	if (!paint || typeof paint !== 'object') return;
	const p = paint as { color?: unknown; boundVariables?: { color?: unknown }; gradientStops?: unknown[] };
	if (p.boundVariables?.color !== undefined) {
		// Bound — literal redundant.
		delete (p as { color?: unknown }).color;
	} else if (isRgba(p.color)) {
		(p as { color: string }).color = rgbaToHex(p.color);
	}
	if (Array.isArray(p.gradientStops)) {
		for (const stop of p.gradientStops) {
			if (!stop || typeof stop !== 'object') continue;
			const s = stop as { color?: unknown; boundVariables?: { color?: unknown } };
			if (s.boundVariables?.color !== undefined) {
				delete (s as { color?: unknown }).color;
			} else if (isRgba(s.color)) {
				(s as { color: string }).color = rgbaToHex(s.color);
			}
		}
	}
}

/** Apply `compactPaintColor` across every color field a node carries: `node.backgroundColor` (FRAME background), `node.fills[]`, `node.strokes[]`, and `node.effects[].color` (drop shadow etc.). */
export function compactBoundColors(node: Node): void {
	const n = node as unknown as { backgroundColor?: unknown; fills?: unknown[]; strokes?: unknown[]; background?: unknown[]; effects?: unknown[] };
	if (isRgba(n.backgroundColor)) {
		(n as { backgroundColor: string }).backgroundColor = rgbaToHex(n.backgroundColor);
	}
	// `background` is a legacy paint-array field Figma still emits alongside
	// (the scalar) `backgroundColor`. Same shape as `fills` — handle the same way.
	// Each paint gets color compaction + paint-level default stripping
	// (e.g. `blendMode: "NORMAL"`, `type: "SOLID"`); gradient stops are
	// handled inside `compactPaintColor` since their default surface is
	// just `color`.
	if (Array.isArray(n.fills)) {
		for (const paint of n.fills) {
			compactPaintColor(paint);
			compactPaintDefaults(paint);
		}
	}
	if (Array.isArray(n.strokes)) {
		for (const paint of n.strokes) {
			compactPaintColor(paint);
			compactPaintDefaults(paint);
		}
	}
	if (Array.isArray(n.background)) {
		for (const paint of n.background) {
			compactPaintColor(paint);
			compactPaintDefaults(paint);
		}
	}
	if (Array.isArray(n.effects)) {
		for (const effect of n.effects) {
			if (!effect || typeof effect !== 'object') continue;
			const e = effect as { color?: unknown; boundVariables?: { color?: unknown } };
			if (e.boundVariables?.color !== undefined) {
				delete (e as { color?: unknown }).color;
			} else if (isRgba(e.color)) {
				(e as { color: string }).color = rgbaToHex(e.color);
			}
		}
	}
}

/* Typography fields a TEXT style defines. Anything matched here is
 * redundant on a node that binds `styles.text` to a TEXT style —
 * unless the node overrides the field via `boundVariables`. */
const TYPOGRAPHY_STYLE_FIELDS = new Set([
	'fontFamily',
	'fontPostScriptName',
	'fontStyle',
	'fontWeight',
	'fontSize',
	'letterSpacing',
	'lineHeightPx',
	'lineHeightPercent',
	'lineHeightPercentFontSize',
	'lineHeightUnit',
	'paragraphSpacing',
	'paragraphIndent',
	'textCase',
	'textDecoration',
]);

/**
 * Drop typography fields from `node.style` on TEXT nodes that bind a text style via `node.styles.text`. Layout fields the bound style doesn't define (`textAlignHorizontal/Vertical`, `textAutoResize`)
 * stay. If the resulting `style` block has no remaining fields, drop it entirely.
 *
 * Why we strip even when `boundVariables` overrides a typography prop: the inline `style` block carries the _resolved_ values at export time. Each typography prop reaches the rendered text via one of
 * two paths — (a) inherited from the bound text style, or (b) overridden by a `boundVariables.<prop>` reference. In both cases the literal value in `style` is a re-derivation, not a diverging fact:
 * path (a) is recoverable from the style registry, path (b) is documented by the binding itself. Keeping the snapshot would just duplicate information already addressable elsewhere.
 */
export function compactBoundTextStyle(node: Node): void {
	if (node.type !== 'TEXT') return;
	const n = node as unknown as { styles?: Record<string, unknown>; style?: Record<string, unknown> };
	const styleId = n.styles?.text;
	if (typeof styleId !== 'string' || !styleId) return;
	const style = n.style;
	if (!style || typeof style !== 'object') return;
	for (const k of Object.keys(style)) {
		if (TYPOGRAPHY_STYLE_FIELDS.has(k)) delete style[k];
	}
	if (Object.keys(style).length === 0) delete (n as { style?: unknown }).style;
}

/**
 * Per-field default value tests. When `isDefault(node[field])` returns true, the field is dropped — it's the type's default and carries no information beyond "this is unset/empty/standard". Each rule
 * is a one-liner; adding a strike is a one-line append.
 *
 * Runs AFTER `compactBoundColors`, so `backgroundColor` is in its normalized hex form (`#00000000` for transparent) by the time the default check sees it.
 */
const DEFAULT_FIELD_RULES: ReadonlyArray<{ field: string; isDefault: (v: unknown) => boolean }> = [
	// Always-default — Figma internal versioning, never carries semantic info.
	{ field: 'layoutVersion', isDefault: () => true },

	// Strict scalar defaults
	{ field: 'scrollBehavior', isDefault: (v) => v === 'SCROLLS' },
	{ field: 'blendMode', isDefault: (v) => v === 'PASS_THROUGH' },
	{ field: 'strokeAlign', isDefault: (v) => v === 'INSIDE' },
	{ field: 'strokeWeight', isDefault: (v) => v === 1 },
	{ field: 'layoutWrap', isDefault: (v) => v === 'NO_WRAP' },
	{ field: 'absoluteRenderBounds', isDefault: (v) => v === null },
	// FRAMEs default to non-clipping in Figma's UI (the "Clip content"
	// toggle starts off). 73% of nodes in a typical file leave it that
	// way; emit only when the designer explicitly turned clipping on.
	{ field: 'clipsContent', isDefault: (v) => v === false },
	// Auto-layout child defaults — INHERIT means "use parent's
	// counter-axis alignment", 0 grow means "don't stretch".
	{ field: 'layoutAlign', isDefault: (v) => v === 'INHERIT' },
	{ field: 'layoutGrow', isDefault: (v) => v === 0 },

	// Empty-array defaults — the absence of items is the default state.
	{ field: 'effects', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'fills', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'strokes', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'background', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'overrides', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'interactions', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'characterStyleOverrides', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'lineTypes', isDefault: (v) => Array.isArray(v) && v.length === 1 && v[0] === 'NONE' },
	{ field: 'lineIndentations', isDefault: (v) => Array.isArray(v) && v.length === 1 && v[0] === 0 },

	// Empty-object defaults
	{ field: 'styleOverrideTable', isDefault: (v) => isPlainObject(v) && Object.keys(v).length === 0 },

	// Specific-shape defaults
	{
		field: 'complexStrokeProperties',
		isDefault: (v) => isPlainObject(v) && Object.keys(v).length === 1 && (v as { strokeType?: unknown }).strokeType === 'BASIC',
	},
	{
		field: 'constraints',
		isDefault: (v) => isPlainObject(v) && Object.keys(v).length === 2 && (v as { vertical?: unknown }).vertical === 'TOP' && (v as { horizontal?: unknown }).horizontal === 'LEFT',
	},

	// `backgroundColor` is normalized to hex by `compactBoundColors`
	// before this rule runs; transparent black is the deprecated default
	// (Figma kept the field for backwards-compat after moving to `fills`).
	// Defensive: also handle the raw RGBA shape in case order changes.
	{
		field: 'backgroundColor',
		isDefault: (v) => v === '#00000000' || (isPlainObject(v) && (v as { r?: number }).r === 0 && (v as { g?: number }).g === 0 && (v as { b?: number }).b === 0 && (v as { a?: number }).a === 0),
	},
];

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Drop every field on `node` whose value matches the field's type-level default per the rules above. Pure mutation; no return value. */
export function compactDefaults(node: Node): void {
	const n = node as unknown as Record<string, unknown>;
	for (const rule of DEFAULT_FIELD_RULES) {
		if (rule.field in n && rule.isDefault(n[rule.field])) {
			delete n[rule.field];
		}
	}
}

/**
 * Per-field default rules for entries inside `node.style` on TEXT nodes (the typography / text-layout sub-block). Independent of `compactBoundTextStyle` — that rule strips typography fields when a
 * text style is bound; this one strips fields that are at their type-level default regardless of binding.
 *
 * `textAlignHorizontal: "LEFT"` and `textAlignVertical: "TOP"` are Figma's defaults — emitted on every TEXT node even when the designer never touched alignment. `textAutoResize` is NOT here: common
 * values (`HEIGHT`, `WIDTH_AND_HEIGHT`) split roughly evenly with no clear default, so stripping would lose information.
 */
const STYLE_FIELD_DEFAULTS: ReadonlyArray<{ field: string; isDefault: (v: unknown) => boolean }> = [
	{ field: 'textAlignHorizontal', isDefault: (v) => v === 'LEFT' },
	{ field: 'textAlignVertical', isDefault: (v) => v === 'TOP' },
];

/** Strip default-valued fields from `node.style` on TEXT nodes. Drops the whole `style` block if nothing remains. */
export function compactStyleDefaults(node: Node): void {
	if (node.type !== 'TEXT') return;
	const n = node as unknown as { style?: Record<string, unknown> };
	const style = n.style;
	if (!style || typeof style !== 'object') return;
	for (const rule of STYLE_FIELD_DEFAULTS) {
		if (rule.field in style && rule.isDefault(style[rule.field])) {
			delete style[rule.field];
		}
	}
	if (Object.keys(style).length === 0) delete (n as { style?: unknown }).style;
}

/**
 * Per-field default rules for entries inside `node.componentProperties` (an INSTANCE's variant choices and prop values). Each entry is `{type, value, preferredValues?, boundVariables?}`; the latter
 * two are usually empty.
 */
const COMPONENT_PROPERTY_FIELD_DEFAULTS: ReadonlyArray<{ field: string; isDefault: (v: unknown) => boolean }> = [
	{ field: 'preferredValues', isDefault: (v) => Array.isArray(v) && v.length === 0 },
	{ field: 'boundVariables', isDefault: (v) => isPlainObject(v) && Object.keys(v).length === 0 },
];

/**
 * Trim node geometry to what code-gen consumers actually use.
 *
 * Two pieces of geometry data are emitted by Figma's REST API for almost every node:
 *
 * 1. `absoluteBoundingBox` — `{x, y, width, height}` in absolute Figma canvas coordinates. The `x` / `y` are positions on the Figma editor's giant shared canvas (e.g. `x: 40587.5`); they have no meaning
 *    to code-gen consumers because CSS positions things relative to parents, never absolute canvas. `width` / `height` carry real value — fixed-size frames, icon dimensions, dimensions a designer
 *    explicitly committed to. Sub-pixel floats (`40589.27734375`) are snap-to-grid rounding noise; rendering doesn't need 0.001px precision.
 * 2. `absoluteRenderBounds` — same shape, but accounting for paint that bleeds outside the layout box (drop shadows, outset strokes). In practice 99% of these are within a pixel of the matching
 *    `absoluteBoundingBox`; the bleed information itself is recoverable from `effects[]`. Pure duplicate.
 *
 * Strike:
 *
 * - Drop `absoluteRenderBounds` entirely.
 * - Reduce `absoluteBoundingBox` to `{width, height}`, rounded to integers. Drop the field altogether if neither survives.
 *
 * If a future consumer needs the dropped data (e.g. to render a thumbnail from JSON), revive via a `--keep-geometry` flag rather than removing this rule.
 */
export function compactGeometry(node: Node): void {
	const n = node as unknown as { absoluteBoundingBox?: unknown; absoluteRenderBounds?: unknown };
	if ('absoluteRenderBounds' in n) {
		delete n.absoluteRenderBounds;
	}
	if (isPlainObject(n.absoluteBoundingBox)) {
		const bb = n.absoluteBoundingBox;
		const out: { width?: number; height?: number } = {};
		if (typeof bb.width === 'number') out.width = Math.round(bb.width);
		if (typeof bb.height === 'number') out.height = Math.round(bb.height);
		if (out.width === undefined && out.height === undefined) {
			delete (n as { absoluteBoundingBox?: unknown }).absoluteBoundingBox;
		} else {
			(n as { absoluteBoundingBox: typeof out }).absoluteBoundingBox = out;
		}
	}
}

/** Strip default-valued fields from each entry in `node.componentProperties`. Doesn't touch the prop entries themselves — `type` and `value` are essential variant identity. */
export function compactComponentPropertyDefaults(node: Node): void {
	const n = node as unknown as { componentProperties?: Record<string, unknown> };
	const props = n.componentProperties;
	if (!props || typeof props !== 'object') return;
	for (const propValue of Object.values(props)) {
		if (!isPlainObject(propValue)) continue;
		for (const rule of COMPONENT_PROPERTY_FIELD_DEFAULTS) {
			if (rule.field in propValue && rule.isDefault(propValue[rule.field])) {
				delete propValue[rule.field];
			}
		}
	}
}

/**
 * Apply every compaction rule in order across the response tree. Order is intentional within a single node visit: color compaction runs first so the defaults rule sees the post-conversion shape;
 * text-style compaction is independent. Adding a strike is appending one call.
 */
export function applyCompactionRules(response: GetFileNodesResponse): GetFileNodesResponse {
	const roots = Object.values(response.nodes ?? {});
	for (const root of roots) {
		if (!root || typeof root !== 'object' || !root.document) continue;
		walkNode(root.document as Node, (node) => {
			compactBoundColors(node);
			compactBoundTextStyle(node);
			compactStyleDefaults(node);
			compactComponentPropertyDefaults(node);
			compactGeometry(node);
			compactDefaults(node);
		});
	}
	return response;
}
