/**
 * Emit `design_tokens_raw.css` from a `DesignTokens` JSON document.
 *
 * Pure data transformation — no Figma Plugin API, no network. The gooder-figma-loop plugin already produces an equivalent CSS file inside Figma (using `getCSSAsync` to resolve paint/text style CSS); this
 * Node-side emitter reproduces the same shape from the JSON payloads the plugin records, so we can refresh raw.css without round-tripping through Figma. Two consequences:
 *
 * 1. JSON is authoritative; raw.css is regenerated on demand via `npm run regen:raw-css`.
 * 2. Output is a _slight superset_ of the plugin's: every text / paint style in JSON appears here, including ones whose fonts `loadFontAsync` would have failed for in the plugin (the plugin logs and
 *    skips those; we don't have to load fonts at all).
 *
 * Conventions kept identical to the plugin's `buildCss`:
 *
 * - Base variables (`--base_foo`) and semantic variables (`--foo`) emit in separate `:root { … }` blocks
 * - Design-time variables (Figma name ends `| tech`) get their own `:root` block under a header comment
 * - Paint/text style class blocks sort alphabetically by Figma style name; class identifier is `snake(name)`
 * - Unbound paint colors wrap in `var(--ns_<style_snake>, <hex>)` so the curated `design_tokens.css` can override per-style via the `ns_*` namespace without touching markup
 * - Line-height carries a comment showing the alternate unit (`150% /\* 27px *\/` or `16px /\* 160% *\/`)
 */

import type { DesignTokens, Variable, AliasRef, ModeValue } from './design-tokens.js';
import { bareFigmaName, isBaseFigmaName, isClassFigmaName, snakeFigmaName, toCssVar } from './naming.js';

interface SolidPaint {
	type: 'SOLID';
	visible?: boolean;
	opacity?: number;
	blendMode?: string;
	color: { r: number; g: number; b: number; a?: number };
	boundVariables?: Record<string, { id: string; type?: string }>;
}

interface PaintsPayload {
	paints: Array<SolidPaint | { type: string; visible?: boolean; [k: string]: unknown }>;
}

interface TextPayload {
	fontName: { family: string; style: string };
	fontSize: number;
	lineHeight: { unit: 'PIXELS' | 'PERCENT' | 'AUTO'; value?: number };
	letterSpacing: { unit: 'PIXELS' | 'PERCENT'; value: number };
	paragraphIndent: number;
	paragraphSpacing: number;
	textCase: string;
	textDecoration: string;
	/** Figma's "Vertical trim" — `CAP_HEIGHT` opts the style into cap-height-edged rendering. */
	leadingTrim?: 'CAP_HEIGHT' | 'NONE';
	boundVariables?: Record<string, { id: string }>;
}

export interface EmitTokensCssOptions {
	/** Prepend the `@figma-loop-generated-at` / `-content-hash` / `Source:` comments. Default: `true`. */
	header?: boolean;
}

const DESIGN_TIME_FIGMA_NAME_RE = /\|\s*tech\s*$/i;

function isDesignTimeFigmaName(name: string | undefined): boolean {
	return name !== undefined && DESIGN_TIME_FIGMA_NAME_RE.test(name);
}

/** Find the `base_font_size_base_px` FLOAT and use its default-mode value as the px → rem divisor. `null` when absent — callers fall back to px. */
function findPxDivisor(tokens: DesignTokens): number | null {
	for (const v of Object.values(tokens.variables)) {
		if (v.type !== 'FLOAT' || bareFigmaName(v.figmaName) !== 'base_font_size_base_px') continue;
		const coll = tokens.collections[v.collection];
		if (!coll) continue;
		const val = v.valuesByMode[coll.defaultMode];
		if (typeof val === 'number') return val;
	}
	return null;
}

function emitFloatValue(value: number, varName: string, divisor: number | null): string {
	// FLOAT vars whose name ends in `_px` are the project's "keep px" opt-out.
	if (varName.endsWith('_px') || divisor == null) return `${value}px`;
	const rem = value / divisor;
	return `${parseFloat(rem.toFixed(4))}rem`;
}

/**
 * Bases are foundation values, so when a base FLOAT happens to alias another FLOAT we resolve the chain to a number and convert via `emitFloatValue`. Semantic vars keep the alias so the indirection
 * survives at runtime.
 */
function resolveFloatAlias(v: Variable, modeName: string, tokens: DesignTokens, depth = 8): number | null {
	if (depth === 0) return null;
	const raw = v.valuesByMode[modeName];
	if (raw === undefined) return null;
	if (typeof raw === 'number') return raw;
	if (typeof raw !== 'object' || !('alias' in raw)) return null;
	const target = tokens.variables[(raw as AliasRef).alias];
	if (!target || target.type !== 'FLOAT') return null;
	const targetColl = tokens.collections[target.collection];
	if (!targetColl) return null;
	return resolveFloatAlias(target, targetColl.defaultMode, tokens, depth - 1);
}

/**
 * When an alias points at a variable that's been deleted from Figma but a stale reference still survives, we still have to emit a syntactically valid CSS value — an empty value (`--x: ;`) breaks the
 * whole stylesheet. Emit a type-appropriate placeholder PLUS a trailing comment so the alias ID is recoverable for diagnosis. For colors we pick `lime` deliberately — it's loud enough that any
 * element accidentally consuming the unresolved var lights up the UI as "fix this", same spirit as the `[replace]` magenta convention.
 */
function unresolvedAliasFallback(type: Variable['type'], aliasId: string): string {
	const marker = `/* unresolved alias ${aliasId} */`;
	switch (type) {
		case 'COLOR':
			return `lime ${marker}`;
		case 'FLOAT':
			return `0 ${marker}`;
		case 'STRING':
			return `'' ${marker}`;
		case 'BOOLEAN':
			return `false ${marker}`;
		default:
			return `initial ${marker}`;
	}
}

function variableCssValue(v: Variable, modeName: string, tokens: DesignTokens, divisor: number | null): string | null {
	const raw: ModeValue | undefined = v.valuesByMode[modeName];
	if (raw === undefined) return null;
	const isBase = isBaseFigmaName(v.figmaName);

	if (typeof raw === 'object' && raw !== null && 'alias' in raw) {
		if (isBase && v.type === 'FLOAT') {
			const resolved = resolveFloatAlias(v, modeName, tokens);
			if (resolved !== null) return emitFloatValue(resolved, bareFigmaName(v.figmaName), divisor);
		}
		const target = tokens.variables[(raw as AliasRef).alias];
		if (!target) return unresolvedAliasFallback(v.type, (raw as AliasRef).alias);
		/* Class-flavored aliases shouldn't appear (caught by lint), but if they
		 * do, var()-reference isn't possible — fall back to terminal value. */
		if (isClassFigmaName(target.figmaName)) return unresolvedAliasFallback(v.type, (raw as AliasRef).alias);
		return `var(${toCssVar(target)})`;
	}

	switch (v.type) {
		case 'COLOR':
			return raw as string;
		case 'FLOAT':
			return emitFloatValue(raw as number, bareFigmaName(v.figmaName), divisor);
		case 'STRING':
			return cssQuoteString(raw as string);
		case 'BOOLEAN':
			return String(raw);
		default:
			return JSON.stringify(raw);
	}
}

function cssQuoteString(value: string): string {
	// CSS / Figma's getCSSAsync render font names with single quotes — match.
	return `'${value.replace(/'/g, "\\'")}'`;
}

/* Map Figma's font-style label (the `style` half of fontName: "Regular",
 * "Bold", "Light Italic", "Sitka Text"…) to CSS `font-weight` + italic.
 *
 * Figma's plugin API doesn't expose the resolved CSS weight — the only
 * input is the human-typed style name. The mapping below covers all
 * weights this project actually uses and the common variants.
 *
 * Anything unrecognized falls back to weight 400 / not-italic — same as
 * Figma's getCSSAsync would render for an unfamiliar font style. */
const FIGMA_STYLE_TO_WEIGHT: Record<string, number> = {
	thin: 100,
	hairline: 100,
	extralight: 200,
	ultralight: 200,
	light: 300,
	regular: 400,
	normal: 400,
	book: 400,
	text: 400,
	roman: 400,
	medium: 500,
	semibold: 600,
	demibold: 600,
	bold: 700,
	extrabold: 800,
	ultrabold: 800,
	black: 900,
	heavy: 900,
};

function mapFontStyle(figmaStyle: string): { weight: number; italic: boolean } {
	const lower = figmaStyle.toLowerCase();
	const italic = /italic|oblique/.test(lower);
	const baseStyle = lower.replace(/italic|oblique/g, '').trim();
	const weight = FIGMA_STYLE_TO_WEIGHT[baseStyle] ?? 400;
	return { weight, italic };
}

function quoteFontFamily(family: string): string {
	if (/\s/.test(family)) return `'${family.replace(/'/g, "\\'")}'`;
	return family;
}

function lookupCssVarById(tokens: DesignTokens, id: string): string | undefined {
	const v = tokens.variables[id];
	if (!v) return undefined;
	/* Class-flavored variables have no var() reference. Callers that ask
	 * "what's the CSS variable for this id?" get undefined and fall back to
	 * a literal hex from the paint they were inspecting. */
	if (isClassFigmaName(v.figmaName)) return undefined;
	return toCssVar(v);
}

function rgbHex(c: { r: number; g: number; b: number; a?: number }, opacity: number): string {
	const to = (n: number) =>
		Math.round(Math.max(0, Math.min(1, n)) * 255)
			.toString(16)
			.padStart(2, '0');
	const a = (c.a ?? 1) * opacity;
	const r = to(c.r);
	const g = to(c.g);
	const b = to(c.b);
	// Compress to 3-digit form when each channel's two hex chars match
	// (`#000`, `#fff`, `#a4c`) — matches Figma's getCSSAsync output style.
	// Skip compression when alpha is partial; keeping the 6-digit base
	// avoids emitting `#0001` for `#0000001a` and similar surprises.
	const base = a < 1 ? `#${r}${g}${b}${to(a)}` : `#${r}${g}${b}`;
	if (a >= 1 && r[0] === r[1] && g[0] === g[1] && b[0] === b[1]) {
		return `#${r[0]}${g[0]}${b[0]}`;
	}
	return base;
}

function blendModeToCss(blendMode: string | undefined): string | null {
	if (!blendMode || blendMode === 'NORMAL' || blendMode === 'PASS_THROUGH') return null;
	return blendMode.toLowerCase().replace(/_/g, '-');
}

function emitTextStyleProps(payload: TextPayload, tokens: DesignTokens): [string, string][] {
	const props: [string, string][] = [];

	const familyId = payload.boundVariables?.fontFamily?.id;
	const familyFallback = quoteFontFamily(payload.fontName.family);
	if (familyId) {
		const cssVar = lookupCssVarById(tokens, familyId);
		// Plugin's getCSSAsync renders the fallback unquoted unless it has spaces — match that.
		props.push(['font-family', cssVar ? `var(${cssVar}, ${familyFallback})` : familyFallback]);
	} else {
		props.push(['font-family', familyFallback]);
	}

	const sizeId = payload.boundVariables?.fontSize?.id;
	const sizeFallback = `${payload.fontSize}px`;
	if (sizeId) {
		const cssVar = lookupCssVarById(tokens, sizeId);
		props.push(['font-size', cssVar ? `var(${cssVar}, ${sizeFallback})` : sizeFallback]);
	} else {
		props.push(['font-size', sizeFallback]);
	}

	const { weight, italic } = mapFontStyle(payload.fontName.style);
	props.push(['font-style', italic ? 'italic' : 'normal']);
	props.push(['font-weight', String(weight)]);

	const ls = payload.letterSpacing;
	if (ls && ls.value !== 0) {
		// Figma's getCSSAsync emits PERCENT letter-spacing as `Xem` (value/100).
		const value = ls.unit === 'PERCENT' ? `${ls.value / 100}em` : `${ls.value}px`;
		props.push(['letter-spacing', value]);
	}

	const lh = payload.lineHeight;
	if (lh.unit === 'PERCENT' && typeof lh.value === 'number') {
		const px = (payload.fontSize * lh.value) / 100;
		const pxLabel = Number.isInteger(px) ? `${px}px` : `${parseFloat(px.toFixed(3))}px`;
		props.push(['line-height', `${lh.value}% /* ${pxLabel} */`]);
	} else if (lh.unit === 'PIXELS' && typeof lh.value === 'number') {
		const pct = (lh.value / payload.fontSize) * 100;
		const pctLabel = Number.isInteger(pct) ? `${pct}%` : `${parseFloat(pct.toFixed(3))}%`;
		props.push(['line-height', `${lh.value}px /* ${pctLabel} */`]);
	}
	// AUTO → omit line-height, matching CSS default `normal`.

	switch (payload.textCase) {
		case 'UPPER':
			props.push(['text-transform', 'uppercase']);
			break;
		case 'LOWER':
			props.push(['text-transform', 'lowercase']);
			break;
		case 'TITLE':
			props.push(['text-transform', 'capitalize']);
			break;
		case 'SMALL_CAPS':
		case 'SMALL_CAPS_FORCED':
			props.push(['font-variant-caps', 'small-caps']);
			break;
		// ORIGINAL → no entry
	}

	switch (payload.textDecoration) {
		case 'UNDERLINE':
			props.push(['text-decoration', 'underline']);
			break;
		case 'STRIKETHROUGH':
			props.push(['text-decoration', 'line-through']);
			break;
		// NONE → no entry
	}

	if (payload.leadingTrim === 'CAP_HEIGHT') {
		// Figma emits the older `leading-trim` / `text-edge` draft names; we
		// emit the renamed CSS Inline Layout 3 properties that actually ship
		// (Chrome 133+, Safari 16.4+).
		props.push(['text-box-trim', 'trim-both']);
		props.push(['text-box-edge', 'cap alphabetic']);
	}

	// Plugin's filterCss sorts properties alphabetically before emit.
	return props.sort((a, b) => a[0].localeCompare(b[0]));
}

function emitPaintStyleProps(name: string, payload: PaintsPayload, tokens: DesignTokens): [string, string][] {
	const props: [string, string][] = [];
	const visible = payload.paints.filter((p) => p.visible !== false);
	if (visible.length === 0) return props;

	// Honor only the first SOLID paint — the project's paint styles are
	// single-paint (the plugin's getCSSAsync also emits one `background`
	// property per style; multi-paint composition is non-trivial and not
	// part of this project's design system).
	const first = visible[0]!;
	if (first.type !== 'SOLID' || !('color' in first) || !first.color) return props;
	const solid = first as SolidPaint;

	const hex = rgbHex(solid.color, solid.opacity ?? 1);
	const colorVarId = solid.boundVariables?.color?.id;
	let backgroundValue: string;
	if (colorVarId) {
		const cssVar = lookupCssVarById(tokens, colorVarId);
		backgroundValue = cssVar ? `var(${cssVar}, ${hex})` : hex;
	} else {
		// Match plugin's rewriteVar convention: unbound paints route through
		// `var(--ns_<paintname>, <hex>)` so the curated CSS can declare a
		// project-only override without changing markup.
		backgroundValue = `var(--ns_${snakeFigmaName(name)}, ${hex})`;
	}
	props.push(['background', backgroundValue]);

	const blend = blendModeToCss(solid.blendMode);
	if (blend) props.push(['background-blend-mode', blend]);

	return props.sort((a, b) => a[0].localeCompare(b[0]));
}

function cssBlock(name: string, props: [string, string][]): string {
	if (props.length === 0) return '';
	const body = props.map(([k, v]) => `\t${k}: ${v};`).join('\n');
	return `.${snakeFigmaName(name)} {\n${body}\n}`;
}

interface VarEntry {
	cssVar: string;
	value: string;
	type: Variable['type'];
}

/* Section order + label for grouping `:root` variables by Figma value type, so
 * the generated file clusters fonts / colors / sizes instead of interleaving
 * them in dump order — far easier to scan. STRING vars in this project are font
 * families, FLOAT vars are sizes / spacing. Any type not listed (none today)
 * falls to the end under its raw type name. */
const VAR_TYPE_SECTIONS: { type: Variable['type']; label: string }[] = [
	{ type: 'STRING', label: 'fonts' },
	{ type: 'COLOR', label: 'colors' },
	{ type: 'FLOAT', label: 'sizes' },
	{ type: 'BOOLEAN', label: 'flags' },
];

/* Emit one `:root { … }` block (prefixed with a `blockLabel` comment so the
 * base and semantic blocks are distinguishable), with its variables grouped by
 * value type under a per-type comment and alphabetized within each group. */
function emitGroupedRoot(entries: VarEntry[], blockLabel: string): string[] {
	if (entries.length === 0) return [];
	const out: string[] = [`/* ${blockLabel} */`, ':root {'];
	let first = true;
	const pushGroup = (group: VarEntry[], label: string) => {
		if (group.length === 0) return;
		if (!first) out.push('');
		first = false;
		out.push(`\t/* ${label} */`);
		for (const e of [...group].sort((a, b) => a.cssVar.localeCompare(b.cssVar))) {
			out.push(`\t${e.cssVar}: ${e.value};`);
		}
	};
	const known = new Set<Variable['type']>();
	for (const { type, label } of VAR_TYPE_SECTIONS) {
		known.add(type);
		pushGroup(
			entries.filter((e) => e.type === type),
			label,
		);
	}
	const leftover = entries.filter((e) => !known.has(e.type));
	for (const type of [...new Set(leftover.map((e) => e.type))]) {
		pushGroup(
			leftover.filter((e) => e.type === type),
			type.toLowerCase(),
		);
	}
	out.push('}');
	return out;
}

export function emitTokensCss(tokens: DesignTokens, options: EmitTokensCssOptions = {}): string {
	const { header = true } = options;
	const divisor = findPxDivisor(tokens);

	const lines: string[] = [];

	if (header) {
		lines.push(`/* @figma-loop-generated-at ${tokens._generatedAt} */`);
		if (tokens._contentHash) {
			lines.push(`/* @figma-loop-content-hash ${tokens._contentHash} — fingerprint of figma_dump.json content; same hash = same data */`);
		}
		lines.push(`/* Source: ${tokens.source.fileName} */`);
		lines.push(`/* Regenerate: \`npm run regen:raw-css\` (reads tmp/figma_dump.json) */`);
		lines.push('');
	}

	// Design-time tokens (`| tech` suffix) and design-time styles are excluded —
	// raw.css is the human-readable view of "what the design system ships." Lint
	// (`design-time-variable`, `design-time-style`) flags any code that binds to
	// them via the JSON registry, which keeps them. raw.css doesn't need to.
	const baseEntries: VarEntry[] = [];
	const semanticEntries: VarEntry[] = [];

	for (const v of Object.values(tokens.variables)) {
		if (isDesignTimeFigmaName(v.figmaName)) continue;
		/* Class-flavored variables (`class_foo`) promote to `.foo` CSS classes
		 * in a separate block below — not `--foo` custom properties. */
		if (isClassFigmaName(v.figmaName)) continue;
		const coll = tokens.collections[v.collection];
		if (!coll) continue;
		const value = variableCssValue(v, coll.defaultMode, tokens, divisor);
		if (value === null) continue;
		const entry: VarEntry = { cssVar: toCssVar(v), value, type: v.type };
		if (isBaseFigmaName(v.figmaName)) baseEntries.push(entry);
		else semanticEntries.push(entry);
	}

	const baseBlock = emitGroupedRoot(baseEntries, 'base tokens — raw values, not consumed directly by components');
	if (baseBlock.length > 0) {
		lines.push(...baseBlock);
		lines.push('');
	}
	const semanticBlock = emitGroupedRoot(semanticEntries, 'semantic tokens — aliases + project values consumed by components');
	if (semanticBlock.length > 0) {
		lines.push(...semanticBlock);
		lines.push('');
	}

	/* Class-flavored variables (`class_foo` in Figma) promote to `.foo` CSS
	 * classes. COLOR values land as `background-color` rules. The production
	 * `.foo` class may be redefined in `design_tokens_overrides.css`; this
	 * section is the Figma-faithful baseline. */
	const classVarsSorted = Object.values(tokens.variables)
		.filter((v) => isClassFigmaName(v.figmaName) && !isDesignTimeFigmaName(v.figmaName))
		.sort((a, b) => bareFigmaName(a.figmaName).localeCompare(bareFigmaName(b.figmaName)));
	const classBlocks: string[] = [];
	for (const v of classVarsSorted) {
		const coll = tokens.collections[v.collection];
		if (!coll) continue;
		const value = variableCssValue(v, coll.defaultMode, tokens, divisor);
		if (value === null) continue;
		if (v.type !== 'COLOR') continue;
		const className = bareFigmaName(v.figmaName);
		classBlocks.push(`.${className} {\n\tbackground-color: ${value};\n}`);
	}
	if (classBlocks.length > 0) {
		lines.push('/* class styles (from class_* Figma variables) */');
		lines.push(...classBlocks);
		lines.push('');
	}

	const stylesSorted = Object.values(tokens.styles).sort((a, b) => a.name.localeCompare(b.name));

	const paintBlocks: string[] = [];
	for (const s of stylesSorted) {
		if (s.type !== 'PAINT') continue;
		if (isDesignTimeFigmaName(s.name)) continue;
		const block = cssBlock(s.name, emitPaintStyleProps(s.name, s.payload as PaintsPayload, tokens));
		if (block) paintBlocks.push(block);
	}
	if (paintBlocks.length > 0) {
		lines.push('/* paint styles */');
		lines.push(...paintBlocks);
		lines.push('');
	}

	const textBlocks: string[] = [];
	for (const s of stylesSorted) {
		if (s.type !== 'TEXT') continue;
		if (isDesignTimeFigmaName(s.name)) continue;
		const block = cssBlock(s.name, emitTextStyleProps(s.payload as TextPayload, tokens));
		if (block) textBlocks.push(block);
	}
	if (textBlocks.length > 0) {
		lines.push('/* text styles */');
		lines.push(...textBlocks);
		lines.push('');
	}

	return (
		lines
			.join('\n')
			.replace(/\n{3,}/g, '\n\n')
			.trimEnd() + '\n'
	);
}
