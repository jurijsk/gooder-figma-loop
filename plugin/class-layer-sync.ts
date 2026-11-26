// Sync the styling of one `.class` layer to every other layer of the
// same name. Rule 1 in `.github/instructions/figma.instructions.md`: a
// Figma layer whose name starts with `.` carries a global CSS class —
// so every layer sharing that name must render identically. The user
// picks one `.foo` layer as the source, `runClassLayerSync` finds every
// other `.foo` in the file and propagates the source's stylable
// properties (fills, strokes, effects, opacity, radii, padding, style
// references, etc.) onto each match — preserving variable bindings, not
// just resolved values. Size, position, and auto-layout structure are
// intentionally NOT copied: a `.foo` instance's footprint is determined
// by its parent's layout, not by the class.

export type ClassLayerSyncResult =
	| {
			ok: true;
			/** One-line status surfaced in the plugin UI's status bar. */
			summary: string;
			/** Optional payload copied to the clipboard when present. */
			content?: string;
	  }
	| { ok: false; error: string };

/**
 * True when the node's trimmed name starts with `.` followed by at least one more character. Mirrors the convention `plan` / `lint` recognise — single-character `.` is rejected so a stray layer named
 * `.` doesn't register as a class.
 */
export function isClassLayer(node: SceneNode): boolean {
	const t = node.name.trim();
	return t.length > 1 && t.startsWith('.');
}

/** Bare class name with the leading `.` stripped. Returns `''` for nodes that aren't class layers (callers should gate on `isClassLayer` first). */
export function classNameOf(node: SceneNode): string {
	if (!isClassLayer(node)) return '';
	return node.name.trim().slice(1);
}

/**
 * Node types we consider when matching a class layer.
 *
 * `true` ⇒ the type carries its own stylable surface (fills, strokes, radii, typography); we role-model the source onto these targets.
 *
 * `false` ⇒ the type is included in the _search_ so name matches are still surfaced, but `isStylable` keeps the apply-pass from touching it. `GROUP` is excluded because setting fills/strokes on a
 * GROUP cascades to every descendant (Figma's behavior — not what the "shared CSS class" semantic wants). `SECTION` is excluded because sections are organizational, not visual.
 *
 * Other shape-like types (`ELLIPSE`, `STAR`) and component nodes (`COMPONENT`, `COMPONENT_SET`, `INSTANCE`) are intentionally omitted — add them here if a `.foo` class needs to land on one.
 */
const StylableNodeTypes: { [key in NodeType]?: boolean } = {
	RECTANGLE: true,
	LINE: true,
	POLYGON: true,
	VECTOR: true,
	FRAME: true,
	TEXT: true,

	GROUP: false, // you can set some stylable properties to group but it sets the properties to all internal nodes
	SECTION: false, // can be styled but this is not a part of design
};

const StylableNodeTypesArray: NodeType[] = Object.getOwnPropertyNames(StylableNodeTypes) as NodeType[];

type StylableNode = RectangleNode | LineNode | PolygonNode | VectorNode | FrameNode | TextNode | GroupNode | SectionNode;

function isStylable(type: NodeType): boolean {
	return StylableNodeTypes[type] || false;
}

/**
 * Find every node in the file whose name matches `className` (exact match, no trimming). When `className` is omitted, returns every node of a stylable type — useful for callers that want to enumerate
 * the search space without filtering by name.
 *
 * Includes `GROUP` / `SECTION` matches; callers gate the apply-pass on `isStylable`.
 */
function getClassyNodes(className?: string): StylableNode[] {
	const classyNodes = figma.root.findAllWithCriteria({
		types: StylableNodeTypesArray,
	});

	if (!className) {
		return classyNodes as unknown as StylableNode[];
	}

	return classyNodes.filter((n) => n.name === className) as unknown as StylableNode[];
}

/**
 * Stylable scalar fields that can also carry a top-level variable binding (subset of `VariableBindableNodeField` — sizing / position / visibility are excluded). For each field the source's variable
 * binding takes precedence over the raw value: assigning the value alone would lose the binding when source carries one.
 *
 * `strokeWeight` (uniform shortcut) is listed before the per-side fields so that nodes with `IndividualStrokesMixin` end up with the uniform value first, then per-side overrides if the source has
 * them.
 */
const SCALAR_BINDABLE_FIELDS = [
	'opacity',
	'strokeWeight',
	'strokeTopWeight',
	'strokeRightWeight',
	'strokeBottomWeight',
	'strokeLeftWeight',
	'topLeftRadius',
	'topRightRadius',
	'bottomLeftRadius',
	'bottomRightRadius',
	'paddingLeft',
	'paddingTop',
	'paddingRight',
	'paddingBottom',
	'itemSpacing',
	'counterAxisSpacing',
	'gridRowGap',
	'gridColumnGap',
] as const;

/** Stylable scalar fields with no variable binding — just copy the raw value. `cornerRadius` is the uniform shortcut: when source is mixed it's skipped, the per-corner fields above cover that case. */
const SCALAR_PLAIN_FIELDS = ['blendMode', 'strokeAlign', 'strokeCap', 'strokeJoin', 'strokeMiterLimit', 'dashPattern', 'cornerRadius', 'cornerSmoothing'] as const;

/**
 * Stylable array fields. Per-element `boundVariables` (paint.color, effect.color/radius/spread/offsetX/offsetY, layoutGrid bindings) travel inside the array, so a single property assignment preserves
 * every variable binding nested inside.
 */
const ARRAY_FIELDS = ['fills', 'strokes', 'effects', 'layoutGrids'] as const;

/**
 * Style-id fields → the async setter Figma exposes under `documentAccess: dynamic-page` (declared in our manifest). The `*StyleId` properties are READ-ONLY in this mode; writing must go through
 * `setFillStyleIdAsync` / `setStrokeStyleIdAsync` / `setEffectStyleIdAsync` / `setGridStyleIdAsync`. Assigning directly throws at runtime, even though the type checker accepts it. `textStyleId` (TEXT
 * only) takes the same treatment via `setTextStyleIdAsync` and is handled separately because it's type-narrowed to TextNode.
 */
const STYLE_ID_ASYNC_SETTERS: Record<string, string> = {
	fillStyleId: 'setFillStyleIdAsync',
	strokeStyleId: 'setStrokeStyleIdAsync',
	effectStyleId: 'setEffectStyleIdAsync',
	gridStyleId: 'setGridStyleIdAsync',
};

/**
 * Find every other layer in the file whose name matches the source's, then copy the source's stylable properties onto each. `getClassyNodes` narrows the search to types we care about (a
 * `findAllWithCriteria` scan, faster than a full `findAll` predicate sweep); the source itself is filtered out and any non-stylable matches (GROUP / SECTION) are skipped from the apply-pass via
 * `isStylable`.
 */
export async function runClassLayerSync(source: SceneNode): Promise<ClassLayerSyncResult> {
	if (!isStylable(source.type)) {
		return { ok: false, error: `Source layer type "${source.type}" is not stylable` };
	}

	await figma.loadAllPagesAsync();

	const candidates = getClassyNodes(source.name).filter((n) => n.id !== source.id);
	if (candidates.length === 0) {
		return { ok: true, summary: `No other ${source.name} layers to sync.` };
	}

	let updated = 0;
	let skipped = 0;
	let errored = 0;
	for (const target of candidates) {
		if (!isStylable(target.type)) {
			skipped++;
			continue;
		}
		try {
			await applyStylableProperties(source, target as unknown as SceneNode);
			updated++;
		} catch (e) {
			console.warn(`class-layer-sync: failed on ${target.id} "${target.name}":`, e);
			errored++;
		}
	}

	const parts: string[] = [];
	if (skipped > 0) parts.push(`${skipped} skipped (non-stylable type)`);
	if (errored > 0) parts.push(`${errored} errored — see console`);
	const suffix = parts.length ? ` (${parts.join('; ')})` : '';
	return {
		ok: true,
		summary: `Synced ${source.name} with ${updated} other ${source.name}${updated === 1 ? '' : 's'}${suffix}`,
	};
}

async function applyStylableProperties(source: SceneNode, target: SceneNode): Promise<void> {
	// Scalar bindable: prefer source's binding, otherwise copy the raw
	// value (clearing any existing binding on the target first).
	for (const field of SCALAR_BINDABLE_FIELDS) {
		if (!(field in source) || !(field in target)) continue;
		await copyBindableScalar(source, target, field);
	}

	// Scalar plain — direct value copy, skip mixed.
	for (const field of SCALAR_PLAIN_FIELDS) {
		if (!(field in source) || !(field in target)) continue;
		const v = readProp(source, field);
		if (v === figma.mixed) continue;
		trySet(target, field, cloneIfNeeded(v));
	}

	// Array fields — per-element boundVariables travel with the array.
	for (const field of ARRAY_FIELDS) {
		if (!(field in source) || !(field in target)) continue;
		const v = readProp(source, field);
		if (v === figma.mixed || !Array.isArray(v)) continue;
		trySet(target, field, cloneIfNeeded(v));
	}

	// Style ids — see STYLE_ID_ASYNC_SETTERS for the dynamic-page rule.
	for (const [field, setterName] of Object.entries(STYLE_ID_ASYNC_SETTERS)) {
		if (!(field in source) || !(field in target)) continue;
		const v = readProp(source, field);
		if (v === figma.mixed || typeof v !== 'string') continue;
		await callAsyncSetter(target, setterName, v);
	}

	// Text-style id (TEXT → TEXT only). The text style bundles font,
	// size, line-height, letter-spacing in one reference, so copying
	// it propagates all typography without per-field font-loading.
	if (source.type === 'TEXT' && target.type === 'TEXT') {
		const v = readProp(source, 'textStyleId');
		if (typeof v === 'string') {
			try {
				await target.setTextStyleIdAsync(v);
			} catch (e) {
				console.warn(`class-layer-sync: setTextStyleIdAsync failed on ${target.id}:`, e);
			}
		}
	}
}

async function callAsyncSetter(node: SceneNode, setterName: string, value: string): Promise<void> {
	const setter = (node as unknown as Record<string, undefined | ((s: string) => Promise<void>)>)[setterName];
	if (typeof setter !== 'function') return;
	try {
		await setter.call(node, value);
	} catch (e) {
		console.warn(`class-layer-sync: ${setterName} failed on ${node.id}:`, e);
	}
}

async function copyBindableScalar(source: SceneNode, target: SceneNode, field: string): Promise<void> {
	const srcBinding = readBoundVariable(source, field);
	if (srcBinding && srcBinding.type === 'VARIABLE_ALIAS') {
		try {
			const v = await figma.variables.getVariableByIdAsync(srcBinding.id);
			if (v && hasSetBoundVariable(target)) {
				(target as unknown as SetBoundVariable).setBoundVariable(field as never, v);
				return;
			}
		} catch (e) {
			console.warn(`class-layer-sync: cannot resolve variable for ${field}:`, e);
		}
	}
	// Source has no binding (or resolution failed) — drop the target's
	// existing binding (if any) and copy the raw value.
	const tgtBinding = readBoundVariable(target, field);
	if (tgtBinding && hasSetBoundVariable(target)) {
		try {
			(target as unknown as SetBoundVariable).setBoundVariable(field as never, null);
		} catch {
			/* ignore — target rejected the unbind, leave it alone */
		}
	}
	const v = readProp(source, field);
	if (v === figma.mixed) return;
	trySet(target, field, v);
}

interface SetBoundVariable {
	setBoundVariable(field: never, variable: Variable | null): void;
}

function hasSetBoundVariable(node: SceneNode): boolean {
	return typeof (node as unknown as { setBoundVariable?: unknown }).setBoundVariable === 'function';
}

function readBoundVariable(node: SceneNode, field: string): VariableAlias | undefined {
	const bv = (node as unknown as { boundVariables?: Record<string, VariableAlias | undefined> }).boundVariables;
	return bv ? bv[field] : undefined;
}

function readProp(node: SceneNode, prop: string): unknown {
	return (node as unknown as Record<string, unknown>)[prop];
}

function trySet(node: SceneNode, prop: string, value: unknown): void {
	try {
		(node as unknown as Record<string, unknown>)[prop] = value;
	} catch (e) {
		console.warn(`class-layer-sync: cannot set ${prop} on ${node.id}:`, e);
	}
}

function cloneIfNeeded(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (typeof structuredClone === 'function') {
		try {
			return structuredClone(value);
		} catch {
			/* fall through to JSON clone */
		}
	}
	try {
		return JSON.parse(JSON.stringify(value));
	} catch {
		return value;
	}
}
