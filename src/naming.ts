import type { GetFileNodesResponse } from '@figma/rest-api-spec';

/**
 * Replace every `-` with `_`. Used to enforce the project's snake_case rule for variable bare-names (`floating-panel-bg` → `floating_panel_bg`) and for `.layer` global-class names (`.floating-panel`
 * → `.floating_panel`).
 *
 * Scope is intentionally narrow — only `-` → `_`. Other separators that appear in Figma source names (`/` for hierarchy, ` ` for human-readable labels) are NOT touched. The plugin's own `snake()`
 * does broader normalization for emission; this helper is the policy point for the "kebab is a typo, snake is the convention" warning surface.
 */
export function kebabToSnake(name: string): { value: string; wasFixed: boolean } {
	if (!name.includes('-')) return { value: name, wasFixed: false };
	return { value: name.replace(/-/g, '_'), wasFixed: true };
}

/**
 * `true` when the variable's Figma source name marks it as a _base_ token — the `base_` prefix. Base variables emit as `--base_<name>` in CSS (same `--` prefix as semantic vars, with `base_` as an
 * in-name marker), and semantic vars emit as `--<name>`. Tier is also derived from this — `'base'` for matches.
 */
export function isBaseFigmaName(figmaName: string): boolean {
	return figmaName.trim().startsWith('base_');
}

/**
 * `true` when the variable's Figma source name marks it as **class-flavored** — a `class_` prefix means "this variable promotes to a CSS class, not a `var(--…)` custom property". Designers bind frame
 * fills to the variable as usual; the toolchain knows the binding maps to `class="<bare-name>"` in code rather than to a custom property. The COLOR value on the variable is Figma's canvas preview
 * only — production CSS ignores it (the class's actual rendering lives in the project's own stylesheet).
 *
 * Figma can't put a `.` in variable names, so `class_` is the project's agreed marker.
 */
export function isClassFigmaName(figmaName: string): boolean {
	return figmaName.trim().startsWith('class_');
}

/**
 * Snake-case a raw Figma source name — replaces `/`, whitespace, and `-` with `_`, then collapses any other non-word character to `_` and trims leading / trailing `_`. Preserves no Figma decoration:
 * `--brand_primary` becomes `__brand_primary` (the dashes survive as underscores), which is why callers normally want `bareFigmaName` (which also strips the conventional `class_` prefix for
 * class-flavored variables).
 */
export function snakeFigmaName(name: string): string {
	return name
		.replace(/[/\s-]+/g, '_')
		.replace(/[^\w]/g, '_')
		.replace(/^_+|_+$/g, '');
}

/**
 * Bare snake_case identifier for a variable, derived from its Figma source name. Strips the `class_` prefix designers type to mark class-flavored variables; the `base_` prefix on base tokens is
 * intentionally kept in the bare name so the resulting CSS variable carries `base_` as an in-name marker (`--base_<name>`). This is what every consumer uses as the "cleaned" name — display, sort
 * keys, the suffix of `toCssVar`, the bare class identifier for class-flavored variables.
 *
 * Pure function of `figmaName`, so the JSON dump doesn't have to carry it.
 */
export function bareFigmaName(figmaName: string): string {
	const sn = snakeFigmaName(figmaName);
	if (sn.startsWith('class_')) return sn.slice('class_'.length);
	return sn;
}

/**
 * CSS custom-property identifier for a variable, derived from `figmaName`. All non-class variables emit as `--<bare>`; for base tokens the `base_` portion lives inside `<bare>` (so `base_sepia` →
 * `--base_sepia`), making the base/semantic distinction visible in the identifier without relying on a different prefix length. `name` is the `bareFigmaName` of the source — pass it explicitly when
 * you already have it materialised (e.g. on `ResolvedVariable`) to avoid re-snake-casing on every call.
 *
 * Throws on class-flavored variables (`class_<x>`) — they don't have a `var()` reference, callers must compose `class="<bare-name>"` instead.
 */
export function toCssVar(v: { figmaName: string; name?: string }): string {
	if (isClassFigmaName(v.figmaName)) {
		throw new Error(`toCssVar called on class-flavored variable '${v.figmaName}' — use toClassName instead`);
	}
	return `--${v.name ?? bareFigmaName(v.figmaName)}`;
}

/**
 * Bare class identifier for a class-flavored variable. Strips the `class_` prefix and snake-cases the rest. Use to compose `class="<result>"` at binding sites where Figma's fill is bound to a
 * class-flavored variable.
 *
 * Returns the same string as `bareFigmaName` for class-flavored inputs; provided as a separately-named helper so call sites read intent-first.
 */
export function toClassName(v: { figmaName: string; name?: string }): string {
	return v.name ?? bareFigmaName(v.figmaName);
}

/**
 * CSS identifier for a variable in raw form (no `var(...)` wrapping, no markdown). Returns `--foo` / `--base_foo` for normal/base variables, `.foo` for class-flavored variables. Use for messages,
 * logs, and audit reports that need to display "this is what the variable looks like in CSS" without committing to a specific syntactic context.
 */
export function cssIdentifierOf(v: { figmaName: string; name?: string }): string {
	if (isClassFigmaName(v.figmaName)) return `.${toClassName(v)}`;
	return toCssVar(v);
}

export function slugifyIconName(raw: string): string {
	const trimmed = raw.trim().toLowerCase();
	const replaced = trimmed
		.replace(/[\s/\\]+/g, '-')
		.replace(/[^a-z0-9-_]/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');
	return replaced || 'icon';
}

export function normalizeNodeId(id: string): string {
	return id.replace(/-/g, ':');
}

type NodeEntry = GetFileNodesResponse['nodes'][string];

/**
 * Derive the best-effort filename base for a node given its `/v1/files/:key/nodes` response entry.
 *
 * - COMPONENT inside a COMPONENT_SET → `{setName}-{variantValues}`. The variant values come from the component's own name (`prop=value, prop=value`), joined with `-`. This produces stable names like
 *   `logo-symbol-outline` (set + variant) instead of the raw `style=outline`.
 * - Standalone COMPONENT or any other node type → the node's `name` as-is.
 *
 * The result is not yet filesystem-safe — run through `slugifyIconName` before using as a path.
 */
export function resolveExportName(entry: NodeEntry | null | undefined): string {
	if (!entry) return 'icon';
	const doc = entry.document as unknown as { id: string; name: string; type: string };
	if (doc.type === 'COMPONENT') {
		const componentMeta = entry.components?.[doc.id];
		const setId = componentMeta?.componentSetId;
		if (setId) {
			const setMeta = entry.componentSets?.[setId];
			if (setMeta?.name) {
				return `${setMeta.name}-${extractVariantValues(doc.name)}`;
			}
		}
	}
	return doc.name || 'icon';
}

/** Pull the value side out of Figma variant names. `"style=outline"` → `"outline"`; `"size=medium, state=hover"` → `"medium-hover"`. Falls back to the raw name if no `=` is present. */
export function extractVariantValues(componentName: string): string {
	if (!componentName.includes('=')) return componentName;
	const parts = componentName
		.split(/\s*,\s*/)
		.map((pair) => {
			const idx = pair.indexOf('=');
			return idx === -1 ? pair : pair.slice(idx + 1);
		})
		.map((v) => v.trim())
		.filter(Boolean);
	return parts.join('-') || componentName;
}
