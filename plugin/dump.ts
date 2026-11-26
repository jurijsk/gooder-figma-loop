// Design tokens dump pipeline — the `Copy figma_dump.json` and
// `Copy design_tokens_raw.css` buttons share this build, and so does
// `figma-loop pull`, whose snippet (./pull-entry.ts) runs it through
// Figma's MCP tool `use_figma`. The JSON shape is read by
// `packages/figma-loop/src/design-tokens.ts`; the CSS view is emitted
// from the same JSON via `raw-css-emitter.ts`.
//
// Code here runs in two runtimes. The `use_figma` one throws on reading a
// property the node type lacks (the plugin sandbox returns undefined), so
// every optional property is read behind an `in` check.
//
// Public surface:
//   - `buildDesignTokensDump(options)` — full pipeline (fetch + walk + remote
//     resolve + content hash). Returns the JSON plus a kebab-warning
//     list to surface.
//   - `summarizeDump(result)` — one-line status string for the plugin
//     UI's status bar.
//   - `DesignTokensJson` / `KebabWarning` types — used by `plugin.ts`
//     to format console output and cast for `emitTokensCss`.

import { contentHashOf } from '../src/dump-hash.js';
import { kebabToSnake } from '../src/naming.js';
import { STYLE_ID_SLOTS } from './build-utils.js';

/**
 * Variable whose Figma source name carries a `-` after the conventional `base_` prefix is stripped. The plugin auto-snakes the bare name on emission so generated CSS / JSON is clean, but the
 * underlying Figma name is still kebab — the designer needs to fix it. We collect these during the build pass and surface them via `console.warn` + the status line.
 */
export type KebabWarning = {
	id: string;
	figmaName: string;
	bareBefore: string;
	bareAfter: string;
};

/** Strip `base_` prefix WITHOUT snake-casing — used to inspect the bare tail for `-`. */
function rawBareFigmaName(figmaName: string): string {
	const t = figmaName.trim();
	if (t.startsWith('base_')) return t.slice('base_'.length);
	return t;
}

function collectKebabWarning(id: string, figmaName: string): KebabWarning | undefined {
	const raw = rawBareFigmaName(figmaName);
	const { value, wasFixed } = kebabToSnake(raw);
	if (!wasFixed) return undefined;
	return { id, figmaName, bareBefore: raw, bareAfter: value };
}

function rgbHex(c: RGB | RGBA): string {
	const to = (n: number) =>
		Math.round(Math.max(0, Math.min(1, n)) * 255)
			.toString(16)
			.padStart(2, '0');
	const a = 'a' in c ? (c as RGBA).a : 1;
	const base = `#${to(c.r)}${to(c.g)}${to(c.b)}`;
	return a < 1 ? `${base}${to(a)}` : base;
}

function isFigmaAlias(v: unknown): v is VariableAlias {
	return typeof v === 'object' && v !== null && (v as { type?: string }).type === 'VARIABLE_ALIAS';
}

/** `obj[key]` when the object has the property, else `undefined` — never throws, in either runtime. */
function prop<T>(obj: object, key: string): T | undefined {
	return key in obj ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

/* JSON shape — read by packages/figma-loop/src/design-tokens.ts.
 *
 * Modes: a Figma variable collection has 1+ modes (e.g. typography has
 * `font-set-one` / `font-set-two`); each variable in the collection
 * carries one value per mode. The collection's `defaultMode` is the
 * value picked when nothing overrides the choice — consumers default to
 * it. Mode names are unique within a collection (Figma's UI enforces
 * this) so we use them directly as keys instead of internal mode IDs. */
type EmittedValue = string | number | boolean | { alias: string };

type EmittedVariable = {
	/**
	 * Original Figma source name, verbatim (`background | tech`, `base/Color/Brand`, …). Single source of truth — the consumer derives the bare snake_case identifier (`bareFigmaName`) and the CSS
	 * custom-property reference (`toCssVar`) from this.
	 */
	figmaName: string;
	type: VariableResolvedDataType;
	/** Collection name (not the internal Figma collection id). */
	collection: string;
	/** Mode name → value. Values are hex (COLOR), number (FLOAT), JSON-bare (STRING/BOOLEAN), or `{alias: VariableID}`. */
	valuesByMode: Record<string, EmittedValue>;
	/** Omitted when the field is empty or carries Figma's default. */
	scopes?: VariableScope[];
	description?: string;
	codeSyntax?: { [k in CodeSyntaxPlatform]?: string };
	/** `true` when the variable is defined in another Figma file (a team library). */
	remote?: boolean;
};

type EmittedStyle = {
	name: string;
	type: 'PAINT' | 'TEXT' | 'EFFECT' | 'GRID';
	payload: unknown;
	description?: string;
	/** `true` when the style is defined in another Figma file. */
	remote?: boolean;
};

/**
 * Top-level component or component-set entry. Variants inside a set are NOT indexed separately — the set is the unit. Used by `regen-icons` to map an SVG filename → Figma node id when the icon
 * doesn't carry a provenance PI.
 *
 * The scene-tree walk only reaches local masters, so `remote` is always `false` (remote masters live in their library file). The field is part of the schema for forward-compat with a future
 * enumeration over `figma.teamLibrary.*`.
 */
type EmittedComponent = {
	/** Figma node id (e.g. `"1247:4061"`). */
	id: string;
	/** Verbatim Figma name. */
	name: string;
	/** `'component'` for a standalone component or `'set'` for a component-set (variant container). */
	type: 'component' | 'set';
	/** Sourced from a team library. Always `false` — the walk only reaches local masters. */
	remote: boolean;
	/** Published component key (empty string when the component isn't published). */
	key: string;
};

type EmittedCollection = {
	defaultMode: string;
	modes: string[];
	/** `true` when every variable in this collection lives in a team library. */
	remote?: boolean;
	/**
	 * Library display name (e.g. `"Example Library"`) when this is a remote collection AND the library is currently linked to this file. Absent for local collections; absent for remote collections
	 * whose source library isn't subscribed (lint flags those — the binding works at render time but the variable picker can't reach them).
	 */
	library?: string;
};

export type DesignTokensJson = {
	_generatedAt: string;
	/**
	 * Stable fingerprint of the emitted data — FNV-1a 32-bit over a canonicalized (recursively key-sorted) JSON without `_generatedAt` or `_contentHash` themselves. Two runs over identical Figma data
	 * at different times produce identical hashes; any change to the data (variables / styles / collections / `_unresolved`) flips it.
	 *
	 * Same hash is emitted in the CSS header as a comment, so a user pasting both files can confirm they came from the same plugin run:
	 *
	 * - JSON: `"_contentHash": "abc12345"`
	 * - CSS: `/* @figma-loop-content-hash abc12345 *\/`
	 *
	 * Set after all resolution passes complete; absent on intermediate shapes inside `buildJson`.
	 */
	_contentHash?: string;
	source: { fileName: string };
	collections: Record<string, EmittedCollection>;
	variables: Record<string, EmittedVariable>;
	styles: Record<string, EmittedStyle>;
	/**
	 * Top-level component / component-set catalog (variants of a set NOT separately indexed). Optional for backward-compat with dumps from older plugin versions; consumers that need it (e.g.
	 * `regen-icons`) should error with "re-run the plugin" when absent.
	 */
	components?: EmittedComponent[];
	/**
	 * IDs referenced by some node's `boundVariables` / `*StyleId` that the plugin couldn't resolve via `getVariableByIdAsync` / `getStyleByIdAsync` — typically because the source library deleted them.
	 * Lint reports these as errors. Omitted when both lists are empty.
	 */
	_unresolved?: {
		variables: string[];
		styles: string[];
	};
};

type FetchedAll = {
	collections: VariableCollection[];
	variables: Variable[];
	paints: PaintStyle[];
	texts: TextStyle[];
	effects: EffectStyle[];
	grids: GridStyle[];
};

async function fetchAll(): Promise<FetchedAll> {
	const [collections, variables, paints, texts, effects, grids] = await Promise.all([
		figma.variables.getLocalVariableCollectionsAsync(),
		figma.variables.getLocalVariablesAsync(),
		figma.getLocalPaintStylesAsync(),
		figma.getLocalTextStylesAsync(),
		figma.getLocalEffectStylesAsync(),
		figma.getLocalGridStylesAsync(),
	]);
	return { collections, variables, paints, texts, effects, grids };
}

/* Walk every scene node in the file and return the set of variable / style
 * ids referenced by any binding. Style ids are stored bare (trailing `,`
 * stripped) so they match what `cleanStyleId` produces in `buildJson`.
 *
 * Bindings collected:
 *   - `node.boundVariables.*`                 (per-property bindings on a node)
 *   - `node.fills[i].boundVariables.*`        (per-paint variable bindings)
 *   - `node.strokes[i].boundVariables.*`
 *   - `node.effects[i].boundVariables.*`
 *   - `node.{fill,stroke,effect,grid,text}StyleId`
 *
 * Local styles' own `boundVariables` are also harvested so a remote variable
 * referenced *only* through a text/paint/effect style still gets resolved.
 *
 * Style + variable ids that have `figma.mixed` (multi-range text) are
 * skipped — the public plugin API surfaces those via per-range queries, not
 * the flat property, and a single id wouldn't represent the truth.
 *
 * Pages are walked one by one, each after `loadPage` has made its content
 * visible to `findAll` (the manifest declares `documentAccess:
 * "dynamic-page"`, and `use_figma` loads pages incrementally too). */
function harvestBoundVariablesInto(bv: unknown, into: Set<string>): void {
	if (!bv || typeof bv !== 'object') return;
	for (const value of Object.values(bv as Record<string, unknown>)) {
		if (Array.isArray(value)) {
			for (const v of value) if (isFigmaAlias(v)) into.add(v.id);
		} else if (isFigmaAlias(value)) {
			into.add(value.id);
		}
	}
}

interface SceneTreeWalk {
	variableIds: Set<string>;
	styleIds: Set<string>;
	/** Top-level components and component sets — variants of a set are NOT included separately (the set is the unit). Used by `regen-icons` to map an SVG filename to a Figma node id. */
	components: EmittedComponent[];
}

/**
 * Single async pass over the scene tree. Collects every binding id (variables + styles) for downstream remote-resolution AND every top-level component / component-set for the catalog. Doing both in
 * one walk avoids a redundant second `findAll` traversal.
 */
async function walkSceneTree(all: FetchedAll, loadPage: (page: PageNode) => Promise<void>): Promise<SceneTreeWalk> {
	const variableIds = new Set<string>();
	const styleIds = new Set<string>();
	const components: EmittedComponent[] = [];

	const harvestList = (owner: object, key: string) => {
		const paints = prop<readonly object[] | symbol>(owner, key);
		if (!Array.isArray(paints)) return;
		for (const p of paints) {
			const pbv = prop<unknown>(p, 'boundVariables');
			if (pbv) harvestBoundVariablesInto(pbv, variableIds);
		}
	};

	for (const page of figma.root.children) {
		await loadPage(page);
		for (const node of page.findAll()) {
			if (node.type === 'COMPONENT_SET' || (node.type === 'COMPONENT' && node.parent?.type !== 'COMPONENT_SET')) {
				components.push({
					id: node.id,
					name: node.name,
					type: node.type === 'COMPONENT_SET' ? 'set' : 'component',
					remote: node.remote,
					key: node.key,
				});
			}

			const bv = prop<unknown>(node, 'boundVariables');
			if (bv) harvestBoundVariablesInto(bv, variableIds);
			harvestList(node, 'fills');
			harvestList(node, 'strokes');
			harvestList(node, 'effects');

			for (const [key] of STYLE_ID_SLOTS) {
				const id = prop<unknown>(node, key);
				if (typeof id === 'string' && id) styleIds.add(id.replace(/,$/, ''));
			}
		}
	}

	for (const t of all.texts) {
		const tbv = prop<unknown>(t, 'boundVariables');
		if (tbv) harvestBoundVariablesInto(tbv, variableIds);
	}
	for (const p of all.paints) harvestList(p, 'paints');
	for (const e of all.effects) harvestList(e, 'effects');

	return { variableIds, styleIds, components };
}

interface RemoteResolution {
	variables: { id: string; variable: Variable }[];
	styles: { id: string; style: BaseStyle }[];
	collections: VariableCollection[];
	unresolved: { variables: string[]; styles: string[] };
	/**
	 * Library catalog joined against the file's linked team libraries. Maps a remote VariableCollection's published `key` → its `libraryName`. Built by
	 * `figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync`, which returns ONLY libraries the file is currently subscribed to.
	 *
	 * If a remote collection ends up with no entry here, the variable's source library is "not linked" — the binding still resolves at render time (Figma keeps a local subscribed copy), but the library
	 * doesn't appear in the file's variable picker. Lint surfaces that as a warning.
	 *
	 * Empty / missing keys for failed catalog fetches (permissions, API hiccups) are indistinguishable from "library not linked" by design — both lead to the same actionable item: link the library.
	 */
	libraryNameByCollectionKey: Map<string, string>;
}

/* Resolve every harvested id that the local pass didn't already cover. For
 * variables that came from a team library, Figma keeps a "subscribed" copy
 * locally once a node binds to one — `getVariableByIdAsync` returns it with
 * full metadata. Same story for styles via `getStyleByIdAsync`. A null
 * return means the source library deleted the entry after this file bound
 * to it; we record the bare id in `_unresolved` so lint can report it as a
 * dangling binding. */
async function resolveRemotes(boundVarIds: Set<string>, boundStyleIds: Set<string>, localVarIds: Set<string>, localStyleIds: Set<string>): Promise<RemoteResolution> {
	const variables: { id: string; variable: Variable }[] = [];
	const styles: { id: string; style: BaseStyle }[] = [];
	const collectionsById = new Map<string, VariableCollection>();
	const unresolvedVariables: string[] = [];
	const unresolvedStyles: string[] = [];

	for (const id of boundVarIds) {
		if (localVarIds.has(id)) continue;
		let v: Variable | null = null;
		try {
			v = await figma.variables.getVariableByIdAsync(id);
		} catch {
			v = null;
		}
		if (!v) {
			unresolvedVariables.push(id);
			continue;
		}
		variables.push({ id, variable: v });
		if (!collectionsById.has(v.variableCollectionId)) {
			let c: VariableCollection | null = null;
			try {
				c = await figma.variables.getVariableCollectionByIdAsync(v.variableCollectionId);
			} catch {
				c = null;
			}
			if (c) collectionsById.set(c.id, c);
		}
	}

	for (const id of boundStyleIds) {
		if (localStyleIds.has(id)) continue;
		let s: BaseStyle | null = null;
		try {
			s = await figma.getStyleByIdAsync(id);
		} catch {
			s = null;
		}
		if (!s) {
			unresolvedStyles.push(id);
			continue;
		}
		styles.push({ id, style: s });
	}

	const libraryNameByCollectionKey = new Map<string, string>();
	if (collectionsById.size > 0) {
		try {
			const libCollections = await figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync();
			for (const lc of libCollections) libraryNameByCollectionKey.set(lc.key, lc.libraryName);
		} catch (err) {
			// Catalog fetch failed — leave the map empty, every remote
			// collection will appear "unlinked" downstream and lint will
			// surface a warning. That's the correct conservative read.
			console.warn('figma-loop: getAvailableLibraryVariableCollectionsAsync failed', err);
		}
	}

	return {
		variables,
		styles,
		collections: Array.from(collectionsById.values()),
		unresolved: { variables: unresolvedVariables, styles: unresolvedStyles },
		libraryNameByCollectionKey,
	};
}

/* Pick a key for a remote collection in the JSON's `collections` map. The
 * plugin keys collections by their human-readable name; library collections
 * can collide with local ones (e.g. two files both have `global_colors`).
 * On collision, suffix the remote's collection id so both stay
 * round-trippable. The remote variable's `collection` field is set to
 * whichever key won. */
function pickRemoteCollectionKey(collection: VariableCollection, json: DesignTokensJson): string {
	if (!json.collections[collection.name]) return collection.name;
	return `${collection.name} (${collection.id})`;
}

function applyRemoteResolution(json: DesignTokensJson, remote: RemoteResolution, kebabWarnings: KebabWarning[]): void {
	const collectionKeyById = new Map<string, string>();
	for (const c of remote.collections) {
		const key = pickRemoteCollectionKey(c, json);
		const defaultModeName = c.modes.find((m) => m.modeId === c.defaultModeId)?.name ?? c.modes[0]?.name ?? c.defaultModeId;
		const entry: EmittedCollection = {
			defaultMode: defaultModeName,
			modes: c.modes.map((m) => m.name),
			remote: true,
		};
		// `c.key` is the published key of the library collection; matching against
		// the team-library catalog tells us the source library's display name.
		// Absence here means "library not linked to this file" — the binding
		// still works because Figma kept a local subscribed copy, but the user
		// can't browse / re-bind from the variable picker.
		const libraryName = remote.libraryNameByCollectionKey.get(c.key);
		if (libraryName) entry.library = libraryName;
		json.collections[key] = entry;
		collectionKeyById.set(c.id, key);
	}

	for (const { id, variable: v } of remote.variables) {
		const w = collectKebabWarning(id, v.name);
		if (w) kebabWarnings.push(w);
		const collectionKey = collectionKeyById.get(v.variableCollectionId);
		if (!collectionKey) {
			// Couldn't fetch the collection — emit a stub so `hasVariable` is
			// true (the lint rule's main check) even though `resolveVariable`
			// will return undefined for lack of mode info.
			json.variables[id] = {
				figmaName: v.name,
				type: v.resolvedType,
				collection: '__remote_orphan__',
				valuesByMode: {},
				remote: true,
			};
			continue;
		}
		const valuesByMode: Record<string, EmittedValue> = {};
		const collection = remote.collections.find((c) => c.id === v.variableCollectionId)!;
		const modeNameById = new Map(collection.modes.map((m) => [m.modeId, m.name] as const));
		for (const [modeId, raw] of Object.entries(v.valuesByMode)) {
			const modeName = modeNameById.get(modeId) ?? modeId;
			valuesByMode[modeName] = emitValue(raw, v.resolvedType);
		}
		const ev: EmittedVariable = {
			figmaName: v.name,
			type: v.resolvedType,
			collection: collectionKey,
			valuesByMode,
			remote: true,
		};
		if (v.scopes && v.scopes.length > 0 && !(v.scopes.length === 1 && v.scopes[0] === 'ALL_SCOPES')) ev.scopes = v.scopes;
		if (v.description) ev.description = v.description;
		if (v.codeSyntax && Object.keys(v.codeSyntax).length > 0) ev.codeSyntax = v.codeSyntax;
		json.variables[id] = ev;
	}

	for (const { id, style: s } of remote.styles) {
		const cleanId = id.replace(/,$/, '');
		const es: EmittedStyle = {
			name: s.name,
			type: s.type as EmittedStyle['type'],
			payload: stylePayloadFor(s),
			remote: true,
		};
		if (s.description) es.description = s.description;
		json.styles[cleanId] = es;
	}

	if (remote.unresolved.variables.length > 0 || remote.unresolved.styles.length > 0) {
		json._unresolved = {
			variables: remote.unresolved.variables.slice().sort(),
			styles: remote.unresolved.styles.slice().sort(),
		};
	}
}

/* Best-effort payload extraction for a remote style. We don't call
 * getCSSAsync here — that path needs a temporary scene node and the user
 * cares mainly about the name + type for lint resolution. The payload
 * mirrors what `buildJson` writes for local styles. */
function stylePayloadFor(s: BaseStyle): unknown {
	if (s.type === 'PAINT') return { paints: (s as PaintStyle).paints };
	if (s.type === 'TEXT') {
		const t = s as TextStyle;
		const payload: Record<string, unknown> = {
			fontName: t.fontName,
			fontSize: t.fontSize,
			lineHeight: t.lineHeight,
			letterSpacing: t.letterSpacing,
			paragraphIndent: t.paragraphIndent,
			paragraphSpacing: t.paragraphSpacing,
			textCase: t.textCase,
			textDecoration: t.textDecoration,
		};
		const bv = prop<object>(t, 'boundVariables');
		if (bv && Object.keys(bv).length > 0) payload.boundVariables = bv;
		return payload;
	}
	if (s.type === 'EFFECT') return { effects: (s as EffectStyle).effects };
	if (s.type === 'GRID') return { layoutGrids: (s as GridStyle).layoutGrids };
	return {};
}

function emitValue(raw: VariableValue, type: VariableResolvedDataType): EmittedValue {
	if (isFigmaAlias(raw)) return { alias: raw.id };
	switch (type) {
		case 'COLOR':
			return rgbHex(raw as RGBA | RGB);
		case 'FLOAT':
			return raw as number;
		case 'BOOLEAN':
			return raw as boolean;
		case 'STRING':
		default:
			return raw as string;
	}
}

function buildJson(all: FetchedAll, generatedAt: string, fileName: string, kebabWarnings: KebabWarning[]): DesignTokensJson {
	const { collections, variables, paints, texts, effects, grids } = all;

	/* Collection-id → name map and mode-id → name map, used to translate
	 * the Figma identifiers in `variableCollectionId` / `valuesByMode` into
	 * the human-readable names we expose in JSON. */
	const collectionNameById = new Map<string, string>();
	const modeNameById = new Map<string, string>();
	for (const c of collections) {
		collectionNameById.set(c.id, c.name);
		for (const m of c.modes) modeNameById.set(m.modeId, m.name);
	}

	const out: DesignTokensJson = {
		_generatedAt: generatedAt,
		source: { fileName },
		collections: {},
		variables: {},
		styles: {},
	};

	for (const c of collections) {
		const defaultModeName = c.modes.find((m) => m.modeId === c.defaultModeId)?.name ?? c.modes[0]?.name ?? c.defaultModeId;
		out.collections[c.name] = {
			defaultMode: defaultModeName,
			modes: c.modes.map((m) => m.name),
		};
	}

	for (const v of variables) {
		const w = collectKebabWarning(v.id, v.name);
		if (w) kebabWarnings.push(w);
		const collectionName = collectionNameById.get(v.variableCollectionId) ?? v.variableCollectionId;
		const valuesByMode: Record<string, EmittedValue> = {};
		for (const [modeId, raw] of Object.entries(v.valuesByMode)) {
			const modeName = modeNameById.get(modeId) ?? modeId;
			valuesByMode[modeName] = emitValue(raw, v.resolvedType);
		}

		const ev: EmittedVariable = {
			figmaName: v.name,
			type: v.resolvedType,
			collection: collectionName,
			valuesByMode,
		};

		/* Drop scopes when it's empty or just Figma's default ALL_SCOPES.
		 * Keep when it carries an actual restriction (e.g. CORNER_RADIUS,
		 * FONT_SIZE) — that's information the resolver/build step uses. */
		if (v.scopes && v.scopes.length > 0 && !(v.scopes.length === 1 && v.scopes[0] === 'ALL_SCOPES')) {
			ev.scopes = v.scopes;
		}
		if (v.description) ev.description = v.description;
		if (v.codeSyntax && Object.keys(v.codeSyntax).length > 0) ev.codeSyntax = v.codeSyntax;

		out.variables[v.id] = ev;
	}

	/* Figma returns paint/text style IDs with a trailing comma (e.g.
	 * `S:abc...,`) — that's their internal namespace separator. Strip it
	 * here so consumers can compare against IDs they harvest from node
	 * `styles.{fill,text,…}` (which is the bare form). */
	const cleanStyleId = (id: string) => id.replace(/,$/, '');

	for (const s of paints) {
		const es: EmittedStyle = {
			name: s.name,
			type: 'PAINT',
			payload: { paints: s.paints },
		};
		if (s.description) es.description = s.description;
		out.styles[cleanStyleId(s.id)] = es;
	}
	for (const s of texts) {
		const payload: Record<string, unknown> = {
			fontName: s.fontName,
			fontSize: s.fontSize,
			lineHeight: s.lineHeight,
			letterSpacing: s.letterSpacing,
			paragraphIndent: s.paragraphIndent,
			paragraphSpacing: s.paragraphSpacing,
			textCase: s.textCase,
			textDecoration: s.textDecoration,
		};
		// `leadingTrim` is Figma's "Vertical trim" — `CAP_HEIGHT` makes the
		// style render with cap-height-edged metrics. Capture it so the
		// Node-side `emitTokensCss` can reproduce the
		// `text-box-trim: trim-both; text-box-edge: cap alphabetic` pair
		// without depending on `getCSSAsync`. Older API surfaces lack the
		// field — guard the read.
		const lt = prop<'CAP_HEIGHT' | 'NONE'>(s, 'leadingTrim');
		if (lt && lt !== 'NONE') payload.leadingTrim = lt;
		const bv = prop<object>(s, 'boundVariables');
		if (bv && Object.keys(bv).length > 0) payload.boundVariables = bv;
		const es: EmittedStyle = { name: s.name, type: 'TEXT', payload };
		if (s.description) es.description = s.description;
		out.styles[cleanStyleId(s.id)] = es;
	}
	for (const s of effects) {
		const es: EmittedStyle = { name: s.name, type: 'EFFECT', payload: { effects: s.effects } };
		if (s.description) es.description = s.description;
		out.styles[cleanStyleId(s.id)] = es;
	}
	for (const s of grids) {
		const es: EmittedStyle = { name: s.name, type: 'GRID', payload: { layoutGrids: s.layoutGrids } };
		if (s.description) es.description = s.description;
		out.styles[cleanStyleId(s.id)] = es;
	}

	return out;
}

/* CSS emission is shared with the Node-side `npm run regen:raw-css` flow —
 * see `packages/figma-loop/src/raw-css-emitter.ts`. Both produce the same
 * `design_tokens_raw.css` from the JSON document, so plugin output and
 * the repo's regenerated raw.css can't drift. The plugin's JSON shape
 * (`DesignTokensJson` above) is structurally identical to the runtime
 * `DesignTokens` shape declared in `design-tokens.ts`; we cast at the
 * call site rather than maintain two type universes. */

/* Component catalog is harvested by `walkSceneTree` in the same pass as the
 * variable / style binding ids — see above. Consumers that name-match against
 * `json.components` (e.g. `regen-icons` mapping `chevron-down.svg` → Figma
 * node id) should warn and skip when the matched entry's `type ===
 * 'COMPONENT_SET'`: exporting a set flattens N variants into one SVG, which
 * is rarely what an icon caller wants. */

export interface DumpResult {
	json: DesignTokensJson;
	kebabWarnings: KebabWarning[];
}

export interface DumpOptions {
	/** Defaults to `figma.root.name`, which reads "Document" under `use_figma`. */
	fileName?: string;
	/** Makes a page's content visible to `findAll`. The plugin loads every page once up front and passes a no-op; `use_figma` has no `loadAllPagesAsync`, so `pull` passes `figma.setCurrentPageAsync`. */
	loadPage?: (page: PageNode) => Promise<void>;
}

/**
 * Full dump pipeline: fetch local data, build the JSON, walk the scene tree for component catalog + binding ids, resolve remote variables / styles, stamp the content hash. `kebabWarnings` collects
 * kebab-named variables fixed during emission so the caller can surface them in the console + status line.
 */
export async function buildDesignTokensDump(options: DumpOptions = {}): Promise<DumpResult> {
	const now = new Date().toISOString();
	const all = await fetchAll();
	const kebabWarnings: KebabWarning[] = [];
	const json = buildJson(all, now, options.fileName ?? figma.root.name, kebabWarnings);
	const localVarIds = new Set(all.variables.map((v) => v.id));
	const localStyleIds = new Set([...all.paints, ...all.texts, ...all.effects, ...all.grids].map((s) => s.id.replace(/,$/, '')));
	let loadPage = options.loadPage;
	if (!loadPage) {
		await figma.loadAllPagesAsync();
		loadPage = async () => {};
	}
	const tree = await walkSceneTree(all, loadPage);
	json.components = tree.components;
	const remote = await resolveRemotes(tree.variableIds, tree.styleIds, localVarIds, localStyleIds);
	applyRemoteResolution(json, remote, kebabWarnings);
	// Stamp AFTER resolution so the hash fingerprints the final emitted data.
	json._contentHash = contentHashOf(json);
	return { json, kebabWarnings };
}

/** One-line status string for the plugin UI — "42 variables, 8 styles (3 remote vars, 0 remote styles) · 2 kebab-named …". */
export function summarizeDump({ json, kebabWarnings }: DumpResult): string {
	const remoteVarCount = Object.values(json.variables).filter((v) => v.remote).length;
	const remoteStyleCount = Object.values(json.styles).filter((s) => s.remote).length;
	const unresolvedCount = (json._unresolved?.variables.length ?? 0) + (json._unresolved?.styles.length ?? 0);
	const remoteSummary = remoteVarCount + remoteStyleCount > 0 ? ` (${remoteVarCount} remote vars, ${remoteStyleCount} remote styles)` : '';
	const unresolvedSummary = unresolvedCount > 0 ? ` — ${unresolvedCount} dangling` : '';
	const kebabSummary = kebabWarnings.length > 0 ? ` · ${kebabWarnings.length} kebab-named (open Plugins → Development → Open Console)` : '';
	return `${Object.keys(json.variables).length} variables, ${Object.keys(json.styles).length} styles${remoteSummary}${unresolvedSummary}${kebabSummary}`;
}
