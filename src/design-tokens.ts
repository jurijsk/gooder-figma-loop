/**
 * Design-tokens — load and resolve the JSON produced by the gooder-figma-loop plugin (plugin/plugin.ts).
 *
 * The plugin writes `figma_dump.json` to the consumer's `$FIGMA_LOOP_TEMP_DIR` (default `tmp/`) — a flat record keyed by Figma's `VariableID:` / style `S:` strings — which is the deterministic ground
 * truth for "which `var(--…)` to emit for this Figma node binding." Lint, plan, and a future build step all consume this through a `TokenIndex`, so the same lookup powers all three.
 *
 * ## Modes
 *
 * A Figma **variable collection** defines 1+ **modes** (e.g. the `typography` collection in this project has `font-set-one` / `font-set-two` / `font-set-three`). Every variable in the collection
 * carries one value per mode; one mode is the collection's `defaultMode`, picked when nothing overrides the choice. When a variable aliases another in a _different_ collection, the target
 * collection's mode is independently chosen — Figma cascades mode through the rendering context (frame-pinned modes), but at static resolution time we don't have that context, so each alias hop reads
 * from its own collection's `defaultMode`. Callers that need a specific mode can pass `modeName` to `walkAliasChain`; that mode applies only to the **first step** (in the source variable's
 * collection), since cross-collection mode pinning isn't expressible in a single argument.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { bareFigmaName, cssIdentifierOf, isBaseFigmaName, isClassFigmaName, toCssVar } from './naming.js';

export type VariableType = 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN';
export type StyleType = 'PAINT' | 'TEXT' | 'EFFECT' | 'GRID';
export type Tier = 'base' | 'semantic';

export type AliasRef = { alias: string };
export type LeafValue = string | number | boolean;
export type ModeValue = LeafValue | AliasRef;

export interface Collection {
	defaultMode: string;
	modes: string[];
	/** `true` when the collection lives in a team library (every variable in it is remote). */
	remote?: boolean;
	/**
	 * Library name (Figma's user-facing label, e.g. `"Example Library"`) when the collection is remote and the plugin could resolve it via
	 * `figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync`. Absent for local collections and for remote collections whose published library entry the plugin couldn't reach (e.g. permissions
	 * / unpublished library). The Plugin API has no equivalent enumeration for styles, so remote styles never carry this field.
	 */
	library?: string;
}

export interface Variable {
	/**
	 * Original Figma source name, verbatim — e.g. `background | tech`, `base/Color/Brand`, `--ns_aside_inset`. The JSON's single source of truth for everything name-shaped: callers derive the bare
	 * snake_case identifier via `bareFigmaName(figmaName)` and the CSS custom-property reference via `toCssVar({ figmaName })`. The leading `--` / `base_` prefix also tells us whether the variable is
	 * base vs semantic.
	 *
	 * Stays verbatim so the design-time marker (`| tech` suffix) and the `[replace]` prefix survive for lint detection — both rely on the original characters that snake-casing would erase.
	 */
	figmaName: string;
	type: VariableType;
	/** Collection name (key into `DesignTokens.collections`). */
	collection: string;
	valuesByMode: Record<string, ModeValue>;
	scopes?: string[];
	description?: string;
	codeSyntax?: Record<string, string>;
	/**
	 * `true` when the variable is defined in a different Figma file (a team library) and was reached only because some node in _this_ file binds to it. Local variables omit the field. Lint rules use
	 * this to phrase messages and to stay quiet about resolution gaps that are expected for cross-file bindings (e.g. the alias chain may walk into another library we don't have data for).
	 */
	remote?: boolean;
}

export interface Style {
	name: string;
	type: StyleType;
	payload: unknown;
	description?: string;
	/** `true` when the style lives in a team library, see `Variable.remote`. */
	remote?: boolean;
}

/**
 * Top-level component or component-set entry — variants of a set are NOT indexed separately. Used by `regen-icons` to map an SVG filename to a Figma node id when the icon doesn't carry a provenance
 * PI.
 */
export interface Component {
	/** Figma node id (e.g. `"1247:4061"`). */
	id: string;
	/** Verbatim Figma name. */
	name: string;
	/** `'component'` for a standalone component or `'set'` for a component-set (variant container). */
	type: 'component' | 'set';
	/** Sourced from a team library. Always `false` — the plugin only walks local nodes. */
	remote: boolean;
	/** Published component key (empty string when the component isn't published). */
	key: string;
}

export interface DesignTokens {
	_generatedAt: string;
	/**
	 * Stable fingerprint over the emitted data (excludes `_generatedAt` and `_contentHash` themselves). Set by the gooder-figma-loop plugin so a JSON paste and CSS paste from the same run can be paired — the
	 * CSS header carries `/* @figma-loop-content-hash <hash> *\/`, which must equal this value. Optional for backward-compat.
	 */
	_contentHash?: string;
	source: { fileName: string };
	collections: Record<string, Collection>;
	variables: Record<string, Variable>;
	styles: Record<string, Style>;
	/**
	 * Top-level component / component-set catalog (variants of a set NOT indexed separately). Optional for backward-compat with dumps from older plugin versions; consumers that need it should error
	 * with "re-run the plugin" when absent.
	 */
	components?: Component[];
	/**
	 * IDs that _some node in this file binds to_, but that didn't resolve to a variable / style at plugin run time. The expected cause is "the source library deleted the variable / style after this
	 * file bound to it" — Figma keeps the dangling binding on the node, so the id survives but `getVariableByIdAsync` / `getStyleByIdAsync` returns null. Lint surfaces these as errors: the user has to
	 * re-pick a live token in Figma to fix them.
	 *
	 * Optional so files generated by older plugin versions still parse.
	 */
	_unresolved?: {
		variables: string[];
		styles: string[];
	};
}

/** A Variable enriched with its own id and convenience fields. */
export interface ResolvedVariable extends Variable {
	id: string;
	/**
	 * Bare snake_case identifier derived from `figmaName` — leading `--` / `base_` stripped, slashes / spaces / hyphens normalized to `_`. Materialised here so consumer sort/match loops do field
	 * access, not function calls.
	 */
	name: string;
	/** `'base'` when the Figma source name has a `--` or `base_` prefix, else `'semantic'`. */
	tier: Tier;
	/** The variable's collection's `defaultMode` (for fallback lookups). */
	defaultMode: string;
}

export interface ResolvedStyle extends Style {
	id: string;
}

export interface AliasStep {
	variable: ResolvedVariable;
	modeName: string;
	/** Value at this step in `modeName` — alias ref if there's a deeper step, else the terminal leaf. */
	value: ModeValue;
}

export interface AliasChain {
	/** Resolution order: source variable first, terminal last. */
	steps: AliasStep[];
	/** The leaf value reached, or `undefined` if the chain broke (unknown id, missing mode, or cycle). */
	terminal: LeafValue | undefined;
}

export interface TokenIndex {
	readonly tokens: DesignTokens;

	hasVariable(id: string): boolean;
	hasStyle(id: string): boolean;

	/**
	 * `true` when the id is listed in `_unresolved` — some node binds to it but the variable / style itself is gone (deleted from its source library). Distinct from "unknown id" (id not present
	 * anywhere in the JSON), which usually means "re-run the plugin to refresh."
	 */
	isUnresolved(id: string): boolean;

	/**
	 * `true` when the id resolves to a variable or style whose Figma source name carries the project's `| tech` design-time marker — meaning the token exists to communicate intent to designers and must
	 * NOT ship in code. The check runs against `Variable.figmaName` (verbatim Figma name); for styles it runs against `Style.name` (which Figma keeps verbatim). The caller-facing concept is
	 * "design-time"; `| tech` is just the convention designers settled on. Centralizing the check here means lint rules stay declarative — they call `isDesignTime(id)` instead of each repeating the
	 * regex / field-shape choice.
	 */
	isDesignTime(id: string): boolean;

	/**
	 * `true` when the id resolves to a variable or style whose Figma source name begins with `[replace]` (alone or followed by descriptive text: `[replace]`, `[replace] icon-fill`). This is the "must
	 * be overridden at the instance" marker — Figma icon masters ship with `[replace]` as a designer-side signal until a real fill lands; concrete usages MUST override it. Powered by the
	 * `replace-not-overridden` lint rule.
	 *
	 * **Code does NOT preserve `[replace]` fills.** Icons are exported with `--transform auto` so the body becomes `fill="currentColor"` and the consuming context owns the color; the magenta `#ED21FF`
	 * only exists in Figma. An unoverridden `[replace]` instance is a designer-side gap that lint surfaces — not something to hardcode in the SVG.
	 *
	 * Distinct from `isDesignTime`: the design-time `| tech` marker is for variables/styles that must not ship at all. A name carrying both prefixes (`[replace] | tech`) is design-time first —
	 * design-time wins.
	 */
	isReplaceMarker(id: string): boolean;

	resolveVariable(id: string): ResolvedVariable | undefined;
	resolveStyle(id: string): ResolvedStyle | undefined;

	/** `var(--…)` form for a variable id. `undefined` when the id is unknown. */
	cssRefForVariableId(id: string): string | undefined;
	/** Style name as a CSS class identifier. `undefined` when the id is unknown. */
	classNameForStyleId(id: string): string | undefined;

	/**
	 * Walk the alias chain starting at `id`. The first hop reads from `modeName` (defaults to the source variable's collection's `defaultMode`); each subsequent hop reads from the target collection's
	 * `defaultMode`. Stops at a leaf, an unknown id, a mode the variable doesn't carry, or a cycle.
	 */
	walkAliasChain(id: string, modeName?: string): AliasChain | undefined;

	/**
	 * Return every COLOR variable whose terminal value (via `walkAliasChain`) is `hex` (canonicalized to uppercase `#RRGGBB`). Used by lint rules to suggest the right `var(--…)` for a raw color in
	 * Figma. Ordered by project convention: semantic (`--foo`) first, then `--ns_*` placeholders, then base (`--base_foo`) — components must consume semantic tokens, never base directly.
	 *
	 * Variables whose terminal isn't a plain 6-digit hex (8-digit alpha, unresolvable chains, non-string leaves) are excluded so we never suggest a token whose actual value can't equal a SOLID
	 * full-opacity paint.
	 */
	suggestVariablesByHex(hex: string): ResolvedVariable[];

	/**
	 * Return every PAINT style whose payload contains a single visible SOLID paint of full opacity matching `hex`. Mirrors `suggestVariablesByHex` for the cases where a raw color in Figma has a
	 * paint-style equivalent — `unbound-fill` / `unbound-stroke` surface both as alternative remediations (apply the variable, or apply the paint style). Multi-paint and partly-transparent styles are
	 * skipped: they can't equal a single full-opacity SOLID at render time, so a hex match would be misleading.
	 */
	suggestStylesByHex(hex: string): ResolvedStyle[];

	/**
	 * Return every TEXT style in the registry, sorted by name. Used by `unbound-text-style` to enumerate available typography for the designer when a TEXT node has no style binding. Pure read; the
	 * resolver doesn't validate the payload shape.
	 */
	listTextStyles(): ResolvedStyle[];
}

/**
 * Per-consumer temp directory — where gooder-figma-loop writes lint reports, plan reports, raw API dumps (`--keep`), and reads `figma_dump.json` from.
 *
 * Resolved against `process.cwd()`, so this still works once `gooder-figma-loop` is published and consumed from outside this repo. Override via the `FIGMA_LOOP_TEMP_DIR` env var (relative paths resolve
 * against cwd, absolute paths are honored as-is). Default: `tmp/`.
 */
export function figmaLoopTempDir(): string {
	const envDir = process.env.FIGMA_LOOP_TEMP_DIR;
	return resolve(process.cwd(), envDir && envDir.length > 0 ? envDir : 'tmp');
}

/** Path to the `figma_dump.json` the gooder-figma-loop plugin writes — derived from `figmaLoopTempDir()`, so it follows the same env-var override. */
export function defaultDesignTokensPath(): string {
	return resolve(figmaLoopTempDir(), 'figma_dump.json');
}

/**
 * Thrown by `loadDesignTokens` when the file on disk is the stub written by `ensurePrerequisitesOrExit`. Callers can catch this distinctly from "missing file" / "parse failure" and surface a "still a
 * stub" message rather than treating the dump as garbage data.
 */
export class DesignTokensStubError extends Error {
	readonly path: string;
	readonly instructions: string;
	constructor(path: string, instructions: string) {
		super(`figma_dump.json at ${path} is a stub — ${instructions}`);
		this.name = 'DesignTokensStubError';
		this.path = path;
		this.instructions = instructions;
	}
}

/**
 * Synchronous load — the JSON is small and the resolver is used during one-shot CLI runs (lint, plan), not in hot paths. Throws on read or JSON parse failure; throws `DesignTokensStubError` when the
 * file's a `_stub: true` placeholder. Callers that want graceful degradation should wrap in try/catch and treat absence / stub as "no token info available."
 */
export function loadDesignTokens(path?: string): DesignTokens {
	const target = path ?? defaultDesignTokensPath();
	const raw = readFileSync(target, 'utf8');
	const parsed = JSON.parse(raw) as DesignTokens & { _stub?: boolean; _instructions?: string };
	if (parsed._stub) {
		throw new DesignTokensStubError(target, parsed._instructions ?? 'replace by running the gooder-figma-loop plugin in Figma Desktop.');
	}
	return parsed as DesignTokens;
}

function isAlias(v: ModeValue): v is AliasRef {
	return typeof v === 'object' && v !== null && 'alias' in v;
}

function tierForVariable(v: Variable): Tier {
	return isBaseFigmaName(v.figmaName) ? 'base' : 'semantic';
}

/**
 * Source-name suffix that marks a variable / style as design-time-only. Designers type `| tech` at the end of a name (e.g. `background | tech`, `Brand Hover | tech`); the convention pre-dates this
 * resolver and is preserved verbatim — the user-facing term in code is "design-time", but the actual marker stays `| tech` so existing Figma files don't need to change. Trailing whitespace is
 * tolerated.
 */
const DESIGN_TIME_SUFFIX_RE = /\|\s*tech\s*$/i;

/**
 * Source-name prefix that marks a variable / style as a placeholder the instance is expected to override. Designers write `[replace]` at the start of the name (e.g. `[replace]`, `[replace]
 * icon-fill`, `[replace] color`). The `(?=\s|\||$)` lookahead enforces a clean marker so legitimate names like `[replacement]` aren't matched.
 */
const REPLACE_MARKER_RE = /^\[replace\](?=\s|\||$)/i;

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Canonicalize a hex literal to uppercase `#RRGGBB`. Returns `undefined` for anything that isn't a plain 3- or 6-digit hex — 8-digit (alpha) hex is intentionally rejected because the suggestion path
 * matches SOLID paints at full opacity; comparing alpha to plain RGB would surface false positives.
 */
function canonicalizeHex(value: string): string | undefined {
	const m = HEX_RE.exec(value.trim());
	if (!m) return undefined;
	let hex = m[1]!;
	if (hex.length === 3)
		hex = hex
			.split('')
			.map((c) => c + c)
			.join('');
	return '#' + hex.toUpperCase();
}

/**
 * Convert a Figma `{r,g,b}` triple (each channel in `[0, 1]`) to the canonical uppercase `#RRGGBB`. Used by the paint-style suggestion index; inlined to keep design-tokens.ts decoupled from
 * `transform-svg.ts`.
 */
function rgbToCanonicalHex(c: { r: number; g: number; b: number }): string {
	const to = (n: number): string =>
		Math.max(0, Math.min(255, Math.round(n * 255)))
			.toString(16)
			.padStart(2, '0')
			.toUpperCase();
	return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
}

/** Project-convention rank — components must consume semantic tokens (`--foo`), avoid base tokens (`--base_foo`), and `--ns_*` is an explicit "not-yet-promoted placeholder" tier between them. */
function rankByVariable(v: Variable): number {
	if (isBaseFigmaName(v.figmaName)) return 2;
	if (bareFigmaName(v.figmaName).startsWith('ns_')) return 1;
	return 0;
}

export function createTokenIndex(tokens: DesignTokens): TokenIndex {
	function defaultModeFor(collectionName: string): string | undefined {
		return tokens.collections[collectionName]?.defaultMode;
	}

	function resolveVariable(id: string): ResolvedVariable | undefined {
		const v = tokens.variables[id];
		if (!v) return undefined;
		const dm = defaultModeFor(v.collection);
		if (!dm) return undefined;
		return {
			id,
			name: bareFigmaName(v.figmaName),
			tier: tierForVariable(v),
			defaultMode: dm,
			...v,
		};
	}

	function resolveStyle(id: string): ResolvedStyle | undefined {
		const s = tokens.styles[id];
		if (!s) return undefined;
		return { id, ...s };
	}

	function cssRefForVariableId(id: string): string | undefined {
		const v = tokens.variables[id];
		if (!v) return undefined;
		/* Class-flavored variables don't have a `var()` reference — they're
		 * meant to be composed via `class="<name>"`. Callers asking for a
		 * CSS-VALUE reference get undefined and should suggest class
		 * composition instead via `cssIdentifierOf`. */
		if (isClassFigmaName(v.figmaName)) return undefined;
		return `var(${toCssVar(v)})`;
	}

	function classNameForStyleId(id: string): string | undefined {
		const s = tokens.styles[id];
		return s?.name;
	}

	function walkAliasChain(id: string, modeName?: string): AliasChain | undefined {
		const start = resolveVariable(id);
		if (!start) return undefined;
		const steps: AliasStep[] = [];
		const visited = new Set<string>();
		let currentId: string = id;
		let currentMode: string = modeName ?? start.defaultMode;

		// Bounded loop just in case visited-set logic ever misses a cycle.
		for (let i = 0; i < 32; i++) {
			if (visited.has(currentId)) return { steps, terminal: undefined };
			visited.add(currentId);

			const v = resolveVariable(currentId);
			if (!v) return { steps, terminal: undefined };
			const value = v.valuesByMode[currentMode];
			if (value === undefined) {
				// Mode not carried by this variable. The chain is structurally
				// broken at this point — record the step and bail.
				steps.push({ variable: v, modeName: currentMode, value: { alias: '__unresolved__' } });
				return { steps, terminal: undefined };
			}
			steps.push({ variable: v, modeName: currentMode, value });
			if (!isAlias(value)) return { steps, terminal: value };
			// Hop: read from the target's own collection's defaultMode.
			currentId = value.alias;
			const next = resolveVariable(currentId);
			if (!next) {
				// Target id unknown. Push a sentinel "unresolved" step so the
				// caller can see where the chain broke.
				return { steps, terminal: undefined };
			}
			currentMode = next.defaultMode;
		}
		return { steps, terminal: undefined };
	}

	// Build the hex → variables index lazily on first lookup. Walking every
	// COLOR variable is cheap (O(n) over a few hundred entries) but pointless
	// for callers that never call `suggestVariablesByHex` (most CLI commands).
	let hexIndex: Map<string, ResolvedVariable[]> | undefined;
	function buildHexIndex(): Map<string, ResolvedVariable[]> {
		const map = new Map<string, ResolvedVariable[]>();
		for (const id of Object.keys(tokens.variables)) {
			const v = resolveVariable(id);
			if (!v || v.type !== 'COLOR') continue;
			const chain = walkAliasChain(id);
			if (!chain || typeof chain.terminal !== 'string') continue;
			const hex = canonicalizeHex(chain.terminal);
			if (!hex) continue;
			const list = map.get(hex);
			if (list) list.push(v);
			else map.set(hex, [v]);
		}
		for (const list of map.values()) {
			list.sort((a, b) => {
				const ra = rankByVariable(a);
				const rb = rankByVariable(b);
				if (ra !== rb) return ra - rb;
				return cssIdentifierOf(a).localeCompare(cssIdentifierOf(b));
			});
		}
		return map;
	}

	function suggestVariablesByHex(hex: string): ResolvedVariable[] {
		const key = canonicalizeHex(hex);
		if (!key) return [];
		hexIndex ??= buildHexIndex();
		return hexIndex.get(key)?.slice() ?? [];
	}

	// Paint-style index: same hex-keyed lookup as suggestVariablesByHex but for
	// PAINT styles whose `payload.paints` is a single visible opaque SOLID.
	let paintHexIndex: Map<string, ResolvedStyle[]> | undefined;
	function buildPaintHexIndex(): Map<string, ResolvedStyle[]> {
		const map = new Map<string, ResolvedStyle[]>();
		for (const id of Object.keys(tokens.styles)) {
			const s = resolveStyle(id);
			if (!s || s.type !== 'PAINT') continue;
			const paints = (s.payload as { paints?: unknown[] } | undefined)?.paints;
			if (!Array.isArray(paints) || paints.length !== 1) continue;
			const p = paints[0] as {
				type?: string;
				visible?: boolean;
				opacity?: number;
				blendMode?: string;
				color?: { r: number; g: number; b: number; a?: number };
			};
			if (p.type !== 'SOLID') continue;
			if (p.visible === false) continue;
			if (p.opacity !== undefined && p.opacity < 1) continue;
			if (p.color?.a !== undefined && p.color.a < 1) continue;
			if (p.blendMode && p.blendMode !== 'NORMAL') continue;
			if (!p.color) continue;
			const hex = rgbToCanonicalHex(p.color);
			const list = map.get(hex);
			if (list) list.push(s);
			else map.set(hex, [s]);
		}
		// Styles have no semantic/base tier — sort by name for stable output.
		for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
		return map;
	}

	function suggestStylesByHex(hex: string): ResolvedStyle[] {
		const key = canonicalizeHex(hex);
		if (!key) return [];
		paintHexIndex ??= buildPaintHexIndex();
		return paintHexIndex.get(key)?.slice() ?? [];
	}

	let textStyleList: ResolvedStyle[] | undefined;
	function listTextStyles(): ResolvedStyle[] {
		if (!textStyleList) {
			const out: ResolvedStyle[] = [];
			for (const id of Object.keys(tokens.styles)) {
				const s = resolveStyle(id);
				if (s && s.type === 'TEXT') out.push(s);
			}
			out.sort((a, b) => a.name.localeCompare(b.name));
			textStyleList = out;
		}
		return textStyleList.slice();
	}

	const unresolvedVariableIds = new Set(tokens._unresolved?.variables ?? []);
	const unresolvedStyleIds = new Set(tokens._unresolved?.styles ?? []);

	function isDesignTime(id: string): boolean {
		const v = tokens.variables[id];
		if (v) return DESIGN_TIME_SUFFIX_RE.test(v.figmaName);
		const s = tokens.styles[id];
		if (s) return DESIGN_TIME_SUFFIX_RE.test(s.name);
		return false;
	}

	function isReplaceMarker(id: string): boolean {
		const v = tokens.variables[id];
		if (v) return REPLACE_MARKER_RE.test(v.figmaName);
		const s = tokens.styles[id];
		if (s) return REPLACE_MARKER_RE.test(s.name);
		return false;
	}

	return {
		tokens,
		hasVariable: (id) => Boolean(tokens.variables[id]),
		hasStyle: (id) => Boolean(tokens.styles[id]),
		isUnresolved: (id) => unresolvedVariableIds.has(id) || unresolvedStyleIds.has(id),
		isDesignTime,
		isReplaceMarker,
		resolveVariable,
		resolveStyle,
		cssRefForVariableId,
		classNameForStyleId,
		walkAliasChain,
		suggestVariablesByHex,
		suggestStylesByHex,
		listTextStyles,
	};
}
