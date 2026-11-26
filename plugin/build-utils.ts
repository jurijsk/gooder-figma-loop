// Reusable Figma helpers shared by plugin feature modules — node *authoring*
// (solidBound, styleComponentSet) and scene-tree *inspection* (pageOf,
// STYLE_ID_SLOTS). Unlike figma-execution.ts (the ad-hoc scratch slot that's
// rewritten per one-off), this module is committed and meant to grow: a helper
// earns a place here once a second module needs it — not on speculation.

/** Remote design-time token (`component | tech`, #9747ff) Figma uses for the variant-set scaffolding frame. */
const COMPONENT_TECH = 'VariableID:be553f152b430f3fe5143052a9b90a767b32e02f/940:12';

/** A SOLID paint whose color is bound to `variable`; `opacity` is applied to the paint directly. */
export function solidBound(variable: Variable, opacity = 1): SolidPaint {
	return figma.variables.setBoundVariableForPaint({ type: 'SOLID', color: { r: 0, g: 0, b: 0 }, opacity }, 'color', variable);
}

/**
 * Style the scaffolding frame Figma wraps around a variant set: a dashed boundary (dash 10 / gap 5) bound to the design-time `component | tech` token — falling back to its literal #9747ff when the
 * remote variable can't be resolved — 5px corners, and 20px padding so the variants sit clear of the edge.
 */
export async function styleComponentSet(set: ComponentSetNode): Promise<void> {
	set.layoutMode = 'VERTICAL';
	set.primaryAxisSizingMode = 'AUTO';
	set.counterAxisSizingMode = 'AUTO';
	set.itemSpacing = 20;
	set.paddingTop = 20;
	set.paddingBottom = 20;
	set.paddingLeft = 20;
	set.paddingRight = 20;
	set.cornerRadius = 5;
	set.dashPattern = [10, 5];
	set.strokeWeight = 1;
	const purple = await figma.variables.getVariableByIdAsync(COMPONENT_TECH);
	set.strokes = [purple ? solidBound(purple, 1) : { type: 'SOLID', color: { r: 151 / 255, g: 71 / 255, b: 1 } }];
}

/** Enclosing page of a node, or null if it isn't parented under one (walks `parent` up to the PAGE). */
export function pageOf(node: BaseNode): PageNode | null {
	let n: BaseNode | null = node;
	while (n && n.type !== 'PAGE') n = n.parent;
	return n as PageNode | null;
}

export type StyleSlot = 'fill' | 'stroke' | 'effect' | 'grid' | 'text';

/** The node `*StyleId` properties paired with a human-readable slot name — the canonical list of style references a node can carry. */
export const STYLE_ID_SLOTS: ReadonlyArray<readonly [string, StyleSlot]> = [
	['fillStyleId', 'fill'],
	['strokeStyleId', 'stroke'],
	['effectStyleId', 'effect'],
	['gridStyleId', 'grid'],
	['textStyleId', 'text'],
];
