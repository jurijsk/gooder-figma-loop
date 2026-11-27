/**
 * Helpers shared across multiple `NodeRule`s.
 *
 * Each rule file imports the small subset it needs. The check-rules dir deliberately has no other internal layering — flat list of files, one file per rule, plus this helpers file.
 */

import type { Node, Style } from '@figma/rest-api-spec';
import type { Palette } from '../palette.js';
import type { TokenIndex } from '../design-tokens.js';
import { cssIdentifierOf, isClassFigmaName, toClassName, toCssVar } from '../naming.js';
export { cssIdentifierOf };

/* A variable reference, formatted for a lint suggestion. Class-flavored
 * variables (`class_foo` in Figma) promote to a `.foo` CSS class, not a
 * `var(--foo)` custom-property reference — the lint suggestion should
 * read "add class \"foo\"" rather than "use var(--foo)". */
function formatVariableReference(v: { figmaName: string; name?: string }): string {
	if (isClassFigmaName(v.figmaName)) return `class \`${toClassName(v)}\``;
	return `\`var(${toCssVar(v)})\``;
}
import { rgbToHex } from '../transform-svg.js';

/**
 * REST encodes local-style references on `node.styles.<slot>` as the style's page:node id (e.g. `"112:430"`), but `figma_dump.json` keys every style — local and remote — by its published-key form
 * (`"S:<40-hex-hash>"`). The REST file response carries the bridge in its file-level `styles` map: `{ "112:430": { key: "5ed659a8…", … } }`. This helper applies the bridge so callers can hand the
 * result straight to `TokenIndex.hasStyle` / `resolveStyle` / `isDesignTime` without thinking about encoding.
 *
 * - `S:<hash>` form → trailing `,` stripped, returned as-is.
 * - `<page>:<node>` form with a bridge entry → `S:` + entry.key.
 * - Id with no bridge entry → returned as-is so the caller's "unknown id" path still fires correctly.
 */
export function canonicalStyleId(rawStyleRef: string, ctxStyles: Record<string, Pick<Style, 'key'>>): string {
	const stripped = rawStyleRef.replace(/,$/, '');
	if (stripped.startsWith('S:')) return stripped;
	const meta = ctxStyles[stripped];
	if (meta?.key) return `S:${meta.key}`;
	return stripped;
}

/** Patterns Figma generates when a user doesn't rename a new layer. The number suffix is optional so bare "Frame" / "Rectangle" also trip the rule. */
const DEFAULT_NAME_RES = [
	/^Frame(?:\s+\d+)?$/,
	/^Group(?:\s+\d+)?$/,
	/^Rectangle(?:\s+\d+)?$/,
	/^Ellipse(?:\s+\d+)?$/,
	/^Vector(?:\s+\d+)?$/,
	/^Line(?:\s+\d+)?$/,
	/^Star(?:\s+\d+)?$/,
	/^Polygon(?:\s+\d+)?$/,
	/^Arrow(?:\s+\d+)?$/,
];

export function isDefaultName(name: string): boolean {
	return DEFAULT_NAME_RES.some((re) => re.test(name.trim()));
}

export function isVisible(node: Node): boolean {
	const vis = (node as { visible?: boolean }).visible;
	return vis !== false;
}

/**
 * A paint (fill / stroke / effect entry) is visible iff its `visible` field isn't explicitly false. Bindings on invisible paints don't ship to the rendered output, so rules that walk per-paint
 * bindings should skip them — designers commonly keep an invisible paint around as documentation ("this WOULD be the color if I toggled it on") and flagging its binding is over-eager noise.
 *
 * Returns false for non-object inputs so callers can use it as a filter without separate null checks.
 */
export function isVisiblePaint(paint: unknown): boolean {
	if (!paint || typeof paint !== 'object') return false;
	const v = (paint as { visible?: boolean }).visible;
	return v !== false;
}

/** Auto-layout direction — only present on FRAME-like nodes that have auto-layout enabled. */
export function autoLayoutMode(node: Node | undefined): 'HORIZONTAL' | 'VERTICAL' | undefined {
	const mode = (node as { layoutMode?: string } | undefined)?.layoutMode;
	return mode === 'HORIZONTAL' || mode === 'VERTICAL' ? mode : undefined;
}

/**
 * A paint is "bound" iff it references a variable (`boundVariables.color`) or the node carries a paint-style id in `styles.fill`/`styles.stroke`. Only SOLID paints are checked —
 * gradient/image/pattern aren't required to be token-bound today. Hidden paints (visible: false) are ignored.
 */
export function isUnboundSolid(paint: unknown, styleRef: string | undefined): boolean {
	if (!paint || typeof paint !== 'object') return false;
	const p = paint as { type?: string; visible?: boolean; boundVariables?: { color?: unknown } };
	if (p.visible === false) return false;
	if (p.type !== 'SOLID') return false;
	if (p.boundVariables?.color) return false;
	if (styleRef) return false;
	return true;
}

/**
 * Render a paint's color as `#RRGGBB` so the user can see which specific color went unbound. Falls back to `"?"` when the paint isn't shaped like a SOLID — defensive: the rule checks this before
 * calling, but external callers may invoke it with arbitrary inputs.
 */
export function paintHex(paint: unknown): string {
	if (!paint || typeof paint !== 'object') return '?';
	const color = (paint as { color?: { r: number; g: number; b: number } }).color;
	if (!color) return '?';
	return rgbToHex(color);
}

/**
 * Format a color suggestion as a trailing sentence appended to the rule's message. Empty string when nothing is configured or the hex has no match, so rules can concatenate unconditionally.
 *
 * Source preference:
 *
 * 1. `tokens` (from `figma_dump.json`) — the deterministic registry written by the gooder-figma-loop plugin. When available, suggestions include the alias chain so the reader can see how `--brand_primary`
 *    bottoms out at `--base_brand_red`. Tier ordering (semantic → ns → base) enforces the project rule that components consume semantic tokens.
 * 2. `palette` (from `design_tokens.css`) — legacy CSS-parsed fallback for projects that haven't run the plugin yet. No chain info.
 *
 * Shows the top candidate and up to two alternates.
 */
export function colorSuggestion(tokens: TokenIndex | undefined, palette: Palette | undefined, hex: string): string {
	if (tokens) {
		const variables = tokens.suggestVariablesByHex(hex);
		const styles = tokens.suggestStylesByHex(hex);
		if (variables.length > 0 || styles.length > 0) return formatTokenMatch(tokens, variables, styles);
	}
	return paletteSuggestion(palette, hex);
}

function formatTokenMatch(tokens: TokenIndex, variables: ReturnType<TokenIndex['suggestVariablesByHex']>, styles: ReturnType<TokenIndex['suggestStylesByHex']>): string {
	const parts: string[] = [];

	if (variables.length > 0) {
		const [primary, ...rest] = variables;
		const chain = tokens.walkAliasChain(primary!.id);
		let chainSuffix = '';
		if (chain && chain.steps.length > 1) {
			const hops = chain.steps
				.slice(1)
				.map((s) => formatVariableReference(s.variable))
				.join(' → ');
			chainSuffix = ` (aliases ${hops})`;
		}
		const alternates = rest
			.slice(0, 2)
			.map((v) => formatVariableReference(v))
			.join(', ');
		const altSuffix = alternates ? ` (alternates: ${alternates})` : '';
		parts.push(`Suggested: ${formatVariableReference(primary!)}${chainSuffix}${altSuffix}.`);
	}

	if (styles.length > 0) {
		// Paint styles surface as a secondary "or apply X" suggestion when a
		// variable already won the primary slot; promoted to primary when no
		// variable matches. Designers/devs see whichever they need.
		const [primary, ...rest] = styles;
		const alternates = rest
			.slice(0, 2)
			.map((s) => `\`${s.name}\``)
			.join(', ');
		const altSuffix = alternates ? ` (alternates: ${alternates})` : '';
		const lead = variables.length > 0 ? 'Or apply paint style' : 'Suggested paint style:';
		parts.push(`${lead} \`${primary!.name}\`${altSuffix}.`);
	}

	return parts.length ? ' ' + parts.join(' ') : '';
}

function paletteSuggestion(palette: Palette | undefined, hex: string): string {
	if (!palette) return '';
	const matches = palette.suggestFor(hex);
	if (matches.length === 0) return '';
	const [primary, ...rest] = matches;
	const alternates = rest
		.slice(0, 2)
		.map((n) => `\`var(${n})\``)
		.join(', ');
	const altSuffix = alternates ? ` (alternates: ${alternates})` : '';
	return ` Suggested: \`var(${primary})\`${altSuffix}.`;
}
