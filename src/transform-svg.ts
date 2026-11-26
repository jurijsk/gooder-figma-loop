/**
 * Transform-svg — post-process a Figma-rendered SVG so it fits the project's design-token contract before landing in the codebase.
 *
 * ## Why this exists
 *
 * Figma's `/v1/images?format=svg` endpoint bakes hardcoded hex colors (e.g. `stroke="#E9483D"`) into the rendered SVG even when the source paint references a design variable or paint style. Those
 * bindings ARE preserved in the parallel `/v1/files/:key/nodes` response — as `paint.boundVariables.color` (variable alias) or `node.styles.fill` / `node.styles.stroke` (paint-style id keyed into the
 * file-level styles map). Pairing the two sources lets us recover the intent and rewrite the SVG so that design tokens can drive the runtime appearance via CSS.
 *
 * ## What this module does (and only this)
 *
 * 1. Walk the node subtree, build a map `hex → TokenBinding`.
 * 2. Optionally substitute colors in the SVG:
 *
 *    - `auto` — monotone icon + token-bound color → `currentColor`; multi-color icons left untouched.
 *    - `currentColor` — force `currentColor` for every token-bound color.
 *    - `cssVar` — `var(--name)` via caller-supplied resolver; falls back to `currentColor` when unresolved.
 *    - `off` — no color changes. Literal (unbound) colors are ALWAYS preserved — they're designer intent.
 * 3. Reject "design-time only" bindings whose name matches a reject pattern (default: trailing `| tech`). Default strategy is `'warn'` — substitute `currentColor` so the rejected hex doesn't ship, log a
 *    warning, and keep going. Set `rejectStrategy: 'throw'` for a hard CI gate.
 * 4. Structural cleanup:
 *
 *    - Strip `width` / `height` off the `<svg>` root so `@nuxt/icon`'s `1em` sizing works;
 *    - Strip `xmlns:xlink` when no `xlink:*` attrs reference it;
 *    - Flatten attribute-less `<g>` wrappers.
 *
 * ## Non-goals
 *
 * - Does not fetch from Figma. Caller supplies the SVG string and the node (typically from `client.getNodes([id])`). `exportNodesAsSvg` in `assets.ts` handles the data-fetching side of the pipeline.
 * - Does not parse SVG into a DOM. Operates on the text via scoped regexes keyed to Figma's predictable output shape. If Figma's emitter format drifts substantively, adapt here rather than reaching for
 *   an XML parser.
 * - Does not reimplement Figma's renderer. We rewrite the rendered SVG, we don't rebuild it from `fillGeometry` / `strokeGeometry` paths.
 */

import type { Node, Paint } from '@figma/rest-api-spec';

export type TransformMode = 'auto' | 'currentColor' | 'cssVar' | 'off';

export interface TransformStyleMeta {
	name: string;
	styleType?: string;
}

export interface TokenBinding {
	kind: 'variable' | 'style';
	/** Figma id of the variable or style. */
	id: string;
	/** Style name (when kind === 'style'). Undefined for variables we can't resolve. */
	name?: string;
}

export interface TransformOptions {
	mode?: TransformMode;
	/** Style / variable name patterns that must not land in production SVGs. Default: design-time suffix `| tech`. */
	rejectPatterns?: RegExp[];
	/**
	 * What to do when a binding's name matches a `rejectPattern`. Default: `'warn'` — degrade the rejected hex to `currentColor` and log a warning. Set to `'throw'` for a hard CI gate that blocks
	 * design-time placeholders from shipping.
	 */
	rejectStrategy?: 'throw' | 'warn';
	/** Default: true. Remove width/height from `<svg>` root so `@nuxt/icon` can size via `1em`. */
	stripDimensions?: boolean;
	/** Default: true. Remove `xmlns:xlink` when no `xlink:*` attrs exist. */
	stripUnusedXlinkNs?: boolean;
	/** Default: true. Flatten `<g>` wrappers that have no attributes. */
	flattenEmptyGroups?: boolean;
	/**
	 * When `mode === 'cssVar'`, turn a binding into a CSS var reference like `var(--brand_primary)`. Return null for bindings you can't resolve (they fall back to currentColor or stay hardcoded
	 * depending on the mode).
	 */
	resolveTokenName?: (binding: TokenBinding) => string | null;
}

export interface TransformContext {
	/** The node from `GetFileNodesResponse.nodes[id].document`. */
	node: Node;
	/** File-level styles map, typically from `GetFileNodesResponse.nodes[id].styles`. */
	styles?: Record<string, TransformStyleMeta>;
}

export interface TransformResult {
	svg: string;
	changes: string[];
	warnings: string[];
}

const DEFAULT_REJECT_PATTERNS: RegExp[] = [/\|\s*tech\s*$/i];

export function transformSvg(svg: string, ctx: TransformContext, opts: TransformOptions = {}): TransformResult {
	const mode: TransformMode = opts.mode ?? 'auto';
	const rejectPatterns = opts.rejectPatterns ?? DEFAULT_REJECT_PATTERNS;
	const rejectStrategy = opts.rejectStrategy ?? 'warn';
	const stripDimensions = opts.stripDimensions !== false;
	const stripUnusedXlinkNs = opts.stripUnusedXlinkNs !== false;
	const flattenEmptyGroups = opts.flattenEmptyGroups !== false;

	const warnings: string[] = [];
	const changes: string[] = [];

	const hexMap = buildHexBindingMap(ctx.node, ctx.styles ?? {});

	for (const [hex, binding] of hexMap) {
		const name = binding.name;
		if (!name) continue;
		const rejected = rejectPatterns.some((re) => re.test(name));
		if (!rejected) continue;
		const msg = `Rejected style/variable name "${name}" for ${hex} — design-time placeholder`;
		if (rejectStrategy === 'throw') {
			throw new Error(msg);
		}
		warnings.push(msg);
		// Force fallback: treat this color as if it had no binding so it won't get a var() substitution.
		// But we DO want it swapped to currentColor (rejected colors should never ship as hex either).
		hexMap.set(hex, { ...binding, name: undefined, id: binding.id, rejected: true } as TokenBinding & { rejected: true });
	}

	let out = svg;

	if (mode !== 'off') {
		out = substituteColors(out, hexMap, mode, opts.resolveTokenName, changes);
	}

	if (stripDimensions) {
		out = stripSvgDimensions(out, changes);
	}
	if (stripUnusedXlinkNs) {
		out = stripXlinkNsIfUnused(out, changes);
	}
	if (flattenEmptyGroups) {
		out = flattenNoOpGroups(out, changes);
	}

	return { svg: out, changes, warnings };
}

// -------------------- binding map --------------------

function buildHexBindingMap(root: Node, styles: Record<string, TransformStyleMeta>): Map<string, TokenBinding> {
	const map = new Map<string, TokenBinding>();
	walk(root, (node) => {
		const fills = getPaintArray(node, 'fills');
		const strokes = getPaintArray(node, 'strokes');
		const nodeStyles = getNodeStyleRefs(node);

		for (const paint of fills) {
			record(paint, nodeStyles.fill, map, styles);
		}
		for (const paint of strokes) {
			record(paint, nodeStyles.stroke, map, styles);
		}
	});
	return map;
}

function record(paint: Paint, styleId: string | undefined, map: Map<string, TokenBinding>, styles: Record<string, TransformStyleMeta>): void {
	if (paint.type !== 'SOLID') return;
	const color = (paint as Paint & { color?: { r: number; g: number; b: number } }).color;
	if (!color) return;
	const hex = rgbToHex(color);
	const boundVars = (paint as Paint & { boundVariables?: { color?: { id?: string } } }).boundVariables;
	const varId = boundVars?.color?.id;
	if (varId) {
		if (!map.has(hex)) map.set(hex, { kind: 'variable', id: varId });
		return;
	}
	if (styleId) {
		const meta = styles[styleId];
		if (!map.has(hex)) map.set(hex, { kind: 'style', id: styleId, name: meta?.name });
	}
}

function walk(node: Node, visit: (n: Node) => void): void {
	visit(node);
	const children = (node as Node & { children?: Node[] }).children;
	if (children) for (const c of children) walk(c, visit);
}

function getPaintArray(node: Node, key: 'fills' | 'strokes'): Paint[] {
	const arr = (node as Node & { fills?: Paint[]; strokes?: Paint[] })[key];
	return Array.isArray(arr) ? arr : [];
}

function getNodeStyleRefs(node: Node): { fill?: string; stroke?: string } {
	const s = (node as Node & { styles?: { fill?: string; stroke?: string } }).styles;
	return { fill: s?.fill, stroke: s?.stroke };
}

export function rgbToHex(color: { r: number; g: number; b: number }): string {
	const to255 = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
	const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
	return `#${toHex(to255(color.r))}${toHex(to255(color.g))}${toHex(to255(color.b))}`;
}

// -------------------- color substitution --------------------

function substituteColors(svg: string, hexMap: Map<string, TokenBinding>, mode: TransformMode, resolveTokenName: TransformOptions['resolveTokenName'], changes: string[]): string {
	const hexesInSvg = collectUniqueHexInSvg(svg);
	const isMonotone = hexesInSvg.size === 1;

	let out = svg;
	for (const hex of hexesInSvg) {
		const binding = hexMap.get(hex);
		const isRejected = Boolean(binding && (binding as TokenBinding & { rejected?: boolean }).rejected);
		const replacement = decideReplacement(hex, binding, mode, isMonotone, isRejected, resolveTokenName);
		if (replacement && replacement !== hex) {
			out = replaceHexInAttrs(out, hex, replacement);
			changes.push(`${hex} → ${replacement}`);
		}
	}
	return out;
}

function decideReplacement(
	hex: string,
	binding: TokenBinding | undefined,
	mode: TransformMode,
	isMonotone: boolean,
	isRejected: boolean,
	resolveTokenName: TransformOptions['resolveTokenName'],
): string | null {
	// Rejected bindings: always currentColor (hex must not ship).
	if (isRejected) return 'currentColor';

	// Literal (no binding): leave as-is.
	if (!binding) return null;

	switch (mode) {
		case 'off':
			return null;
		case 'currentColor':
			return 'currentColor';
		case 'auto':
			return isMonotone ? 'currentColor' : null;
		case 'cssVar':
			if (resolveTokenName) {
				const name = resolveTokenName(binding);
				if (name) return `var(--${name})`;
			}
			// Unresolved cssVar mode falls back to currentColor (still better than hardcoded).
			return 'currentColor';
	}
}

function collectUniqueHexInSvg(svg: string): Set<string> {
	const re = /#([0-9A-Fa-f]{6})\b/g;
	const set = new Set<string>();
	let m: RegExpExecArray | null;
	while ((m = re.exec(svg)) !== null) set.add(`#${m[1]!.toUpperCase()}`);
	return set;
}

function replaceHexInAttrs(svg: string, hex: string, replacement: string): string {
	// Match fill="#XXXXXX" or stroke="#XXXXXX", case-insensitive on the hex.
	const escapedHex = hex.replace('#', '#');
	const re = new RegExp(`(fill|stroke)="${escapedHex}"`, 'gi');
	return svg.replace(re, (_match, attr: string) => `${attr}="${replacement}"`);
}

// -------------------- structural cleanup --------------------

function stripSvgDimensions(svg: string, changes: string[]): string {
	return svg.replace(/<svg\b([^>]*)>/i, (match, attrs: string) => {
		const before = attrs;
		let cleaned = attrs.replace(/\s+width="[^"]*"/i, '').replace(/\s+height="[^"]*"/i, '');
		if (cleaned !== before) changes.push('stripped width/height on <svg>');
		return `<svg${cleaned}>`;
	});
}

function stripXlinkNsIfUnused(svg: string, changes: string[]): string {
	if (/\bxlink:/.test(svg.replace(/xmlns:xlink="[^"]*"/g, ''))) return svg;
	const next = svg.replace(/\s+xmlns:xlink="[^"]*"/g, '');
	if (next !== svg) changes.push('stripped unused xmlns:xlink');
	return next;
}

function flattenNoOpGroups(svg: string, changes: string[]): string {
	// Drop attribute-less <g>...</g> wrappers. Repeat until idempotent (handles nesting).
	const re = /<g>([\s\S]*?)<\/g>/g;
	let next = svg;
	let previous = '';
	let iterations = 0;
	while (next !== previous && iterations < 8) {
		previous = next;
		next = next.replace(re, '$1');
		iterations++;
	}
	if (next !== svg) changes.push('flattened attribute-less <g> wrappers');
	return next;
}
