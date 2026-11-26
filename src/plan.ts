/**
 * Plan — Figma-to-Vue translation planner.
 *
 * ## What it does
 *
 * Walks the node tree returned by `/v1/files/:key/nodes` and applies the conventions documented in [docs/conventions.md](../docs/conventions.md) to produce a structured inventory: what Vue SFCs,
 * global CSS classes, and bindable properties the Figma source implies, cross-referenced against what already exists in the codebase.
 *
 * - `component-sets` — every unique `componentSetId` → Vue SFC at `app/components/<PascalCase>.vue`
 * - `global-css-classes` — every layer name starting with `.` → CSS class in `public/css/main.css` (or the page-specific stylesheet if linked)
 * - `bindable-properties` — every layer name wrapped in `{…}` → Vue prop / binding name (snake_case preserved)
 *
 * Each finding carries a `status` of `'present'` (already in the codebase) or `'missing'` (needs to be created/defined), plus a deep link back to the Figma node where the requirement was detected.
 *
 * The module is deliberately a mirror of `check.ts`: rules are plain functions, tests drive them through a synthetic `GetFileNodesResponse`, filesystem observation is injected so the core stays pure.
 */

import type { Component, ComponentSet, GetFileNodesResponse, InstanceNode, Node } from '@figma/rest-api-spec';
import type { FigmaClient } from './client.js';
import type { TokenIndex } from './design-tokens.js';
import { figmaNodeLink, isDesignTimeInstance, isIgnoredLayer, isPlaceholderInstance, walkNode } from './lint.js';
import { normalizeKebabLayerClassNames, type LayerClassRewrite } from './blueprint.js';

export type PlanRuleId = 'component-sets' | 'global-css-classes' | 'bindable-properties' | 'placeholder-regions' | 'design-time-states' | 'instance-overrides';

export interface PlanFinding {
	ruleId: PlanRuleId;
	status: 'present' | 'missing';
	/** Short label for the thing (e.g. `ViewHeader.vue`, `.explorer`, `customer_name`). */
	title: string;
	/** Where the thing lives in the codebase (or should live). */
	location: string;
	/** First Figma node where the requirement was detected. */
	nodeId: string;
	nodeName: string;
	nodeType: string;
	figmaLink: string;
	/** Free-form extra context — variant axes, Figma sample value, etc. */
	details?: string;
}

export interface PlanStats {
	nodesVisited: number;
	rulesRun: number;
	findingsByRule: Record<PlanRuleId, number>;
	/** `present` and `missing` counts across all rules, for the summary line. */
	presentCount: number;
	missingCount: number;
}

export interface PlanReport {
	fileKey: string;
	rootIds: string[];
	/** Display name of each root node, parallel to `rootIds`. Empty string when the id didn't resolve in the response. */
	rootNodeNames: string[];
	findings: PlanFinding[];
	stats: PlanStats;
	/**
	 * Auto-corrections applied to `.foo-bar` global-class layer names before the rules ran (`-` → `_`). Surfaced in the Markdown report so the implementer sees the rewrite happened and can clean up the
	 * source name in Figma. Empty when nothing was rewritten.
	 */
	layerClassRewrites: LayerClassRewrite[];
}

/**
 * Filesystem observations the rules need. Kept separate from the rule logic so tests can hand-craft them without hitting a real FS, and so the CLI can swap the default (`resolveInspections`) for an
 * injected one during integration tests.
 */
export interface PlanInspections {
	/** Vue SFC basenames that already exist under `app/components/`, without the `.vue`. */
	existingComponents: Set<string>;
	/** CSS class tokens (without the leading `.`) already defined in the global stylesheet. */
	existingGlobalClasses: Set<string>;
	/**
	 * SVG basenames (without `.svg`) that already exist under the icons directory. When a Figma component's name matches an entry here, the plan reports it as "present as icon" instead of a missing Vue
	 * SFC — avoids false positives for icon components like `panel-right` or `chevron-up`, which in this project live as SVG assets, not SFCs.
	 */
	existingIcons: Set<string>;
	/** Relative display paths used when rendering a missing file's expected location. */
	componentsDir: string;
	globalCssFile: string;
	iconsDir: string;
}

export interface PlanOptions {
	/** Pre-resolved FS observations. Caller (CLI) collects these before calling. */
	inspections: PlanInspections;
	/** Deterministic token index — see `PlanContext.tokens`. */
	tokens?: TokenIndex;
}

/** Rules are plain functions so they're trivial to add. Each rule receives a context bundling the Figma response + inspections, and calls `emit` for every finding it produces. */
export interface PlanRule {
	id: PlanRuleId;
	description: string;
	run(ctx: PlanContext, emit: (f: Omit<PlanFinding, 'ruleId' | 'figmaLink'>) => void): void;
}

export interface PlanContext {
	fileKey: string;
	rootIds: string[];
	roots: GetFileNodesResponse['nodes'][string][];
	componentSets: Record<string, ComponentSet>;
	inspections: PlanInspections;
	/** Deterministic token index built from `tmp/figma_dump.json`. Rules can use it to surface concrete `var(--…)` references for any `boundVariables` / `styles.*` IDs encountered during the walk. */
	tokens?: TokenIndex;
}

/**
 * Identity of the Figma "component unit" a given node refers to. Figma has two shapes: - Component-set: a group of variants (e.g. `Button` with `size`, `appearance`). - Standalone component: a single
 * component with no variants (e.g. `minimap`). Both map to one Vue SFC. This record normalizes the two paths so the rule can treat them uniformly.
 */
interface ComponentIdentity {
	/** Stable key for dedup — `componentSetId` when the component is in a set, else `componentId`. */
	id: string;
	/** Human-readable name — `componentSet.name` when available, else `component.name`. */
	name: string;
}

/* Override-field names that are NOT slot-meaningful. The `instance-overrides`
   rule treats any override entry whose `overriddenFields` are entirely in this
   set as "not a slot override" — they're auto-layout sizing the parent imposes,
   text content the consumer binds via a Vue prop, or styling flowing through
   tokens. The set is conservative: anything that *might* signal a structural
   change (e.g. `visible` — a hidden master-default child) is intentionally
   absent so the rule keeps surfacing it. */
const NON_SLOT_FIELDS = new Set<string>([
	// sizing / auto-layout fit
	'width',
	'height',
	'layoutGrow',
	'layoutAlign',
	'layoutPositioning',
	'primaryAxisSizingMode',
	'counterAxisSizingMode',
	'layoutSizingHorizontal',
	'layoutSizingVertical',
	'paddingLeft',
	'paddingRight',
	'paddingTop',
	'paddingBottom',
	'itemSpacing',
	// text content → Vue prop binding (not slot content)
	'characters',
	'characterStyleOverrides',
	'lineIndentations',
	'lineTypes',
	'styleOverrideTable',
	// styling — usually tokens / theme, not a slot signal
	'fills',
	'strokes',
	'effects',
	'fillStyleId',
	'strokeStyleId',
	'effectStyleId',
	// component-property overrides → Vue props, not slots
	'componentProperties',
	// prototype interactions — irrelevant to slot content
	'transitionDuration',
	'transitionEasing',
	'transitionNodeID',
	// label-only
	'name',
]);

// --- rules ----------------------------------------------------------------

export const RULES: PlanRule[] = [
	{
		id: 'component-sets',
		description:
			'Case-rule for Figma components: a name starting with an uppercase letter (PascalCase) maps to a Vue SFC at app/components/<PascalCase>.vue. A name starting with anything else (lowercase, digit, …) means "reuse an existing Vue component or icon" — no new SFC. The optional `[vue:X]` description marker hints which existing component to use (e.g. `[vue:Icon]` → render via `<Icon/>`). Names starting with `.` are CSS classes (see global-css-classes) and skipped here. `[placeholder]` in the description still means create the SFC as an empty shell (PascalCase only).',
		run(ctx, emit) {
			// Collect one representative node per unique component identity, so
			// the Figma deep link points at the actual place in the subtree —
			// not at the component-set definition (which might be on a
			// different page). Identity = componentSetId when in a set, else
			// componentId (for standalone components without variants).
			// `isShell` is captured here too: when the Figma component (or its
			// set) has `[placeholder]` in its description, the planner reports
			// the SFC as a shell-only to-do.
			const firstSeen = new Map<string, { node: Node; identity: ComponentIdentity; isShell: boolean; description: string }>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isIgnoredLayer(node.name)) return 'skip';
					// `[design-time]` components are NOT Vue SFCs at all — they
					// translate to CSS pseudo-classes on the consuming component
					// (handled by the `design-time-states` rule below). Skip
					// them from the SFC inventory entirely.
					if (isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					const identity = resolveComponentIdentity(node, ctx.componentSets, root);
					if (identity && !firstSeen.has(identity.id)) {
						const isShell = isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets);
						const description = resolveComponentDescription(node, root.components ?? {}, ctx.componentSets);
						firstSeen.set(identity.id, { node, identity, isShell, description });
					}
					// Don't descend into a `[placeholder]`-tagged subtree — its
					// internals aren't going to be implemented, so the plan
					// shouldn't enumerate component-sets nested inside it.
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
				});
			}

			for (const [, { node, identity, isShell, description }] of firstSeen) {
				// `.foo`-named components are CSS classes (handled by
				// global-css-classes). They're not Vue SFCs and not "reuse"
				// findings — skip entirely from the SFC inventory.
				if (identity.name.trim().startsWith('.')) continue;

				const baseDetail = `Figma component: ${identity.name} (${identity.id})`;
				const shellSuffix = isShell ? ' — `[placeholder]` in description: create as empty shell, no internal implementation' : '';
				const iconSlug = identity.name.toLowerCase();
				const asIcon = ctx.inspections.existingIcons.has(iconSlug);

				if (isPascalCaseFigmaName(identity.name)) {
					// PascalCase → Vue SFC. The icon-match short-circuit is
					// intentionally *not* taken here: a PascalCase Figma
					// component asks for a real SFC even if a same-name SVG
					// happens to exist.
					const vueName = figmaNameToVueComponent(identity.name);
					const asVueSfc = ctx.inspections.existingComponents.has(vueName);
					emit({
						status: asVueSfc ? 'present' : 'missing',
						title: `${vueName}.vue`,
						location: `${ctx.inspections.componentsDir}/${vueName}.vue`,
						nodeId: node.id,
						nodeName: node.name,
						nodeType: node.type,
						details: `${baseDetail}${shellSuffix}`,
					});
					continue;
				}

				// Lowercase → reuse an existing Vue component / icon. Do NOT
				// create a new SFC, even if `figmaNameToVueComponent(identity.name)`
				// happens to exist on disk — the lowercase rename is the
				// designer's signal that this isn't an SFC.
				const hint = extractVueHint(description);

				if (asIcon) {
					// Existing icon SVG matches the lowercase Figma name —
					// reuse target is unambiguous.
					emit({
						status: 'present',
						title: `${iconSlug}.svg`,
						location: `${ctx.inspections.iconsDir}/${iconSlug}.svg`,
						nodeId: node.id,
						nodeName: node.name,
						nodeType: node.type,
						details: `Reuse via existing icon: ${identity.name} (${identity.id})`,
					});
					continue;
				}

				const hintText = hint
					? `\`[vue:${hint}]\` hint in component description — render via \`<${hint}/>\``
					: 'no `[vue:…]` hint — pick an existing Vue component / Icon, or add `[vue:X]` to the component description in Figma';
				emit({
					status: 'missing',
					title: `Reuse existing for \`${identity.name}\``,
					location: `(do NOT create a new SFC; use an existing Vue component / icon)`,
					nodeId: node.id,
					nodeName: node.name,
					nodeType: node.type,
					details: `${baseDetail} — ${hintText}`,
				});
			}
		},
	},
	{
		id: 'global-css-classes',
		description: 'Every layer whose name starts with `.` maps to a global CSS class (public/css/main.css).',
		run(ctx, emit) {
			// De-dupe on class name; keep the first layer that introduced it so
			// the link points at something concrete rather than the Nth reuse.
			const firstSeen = new Map<string, Node>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isIgnoredLayer(node.name)) return 'skip';
					if (isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					const cls = classNameFromLayerName(node.name);
					if (cls && !firstSeen.has(cls)) firstSeen.set(cls, node);
				});
			}
			for (const [className, node] of firstSeen) {
				const present = ctx.inspections.existingGlobalClasses.has(className);
				emit({
					status: present ? 'present' : 'missing',
					title: `.${className}`,
					location: ctx.inspections.globalCssFile,
					nodeId: node.id,
					nodeName: node.name,
					nodeType: node.type,
					details: `Seen on ${node.type} "${node.name}"`,
				});
			}
		},
	},
	{
		id: 'bindable-properties',
		description: 'Every layer whose name is `{foo}` maps to a Vue prop / binding named `foo`.',
		run(ctx, emit) {
			const firstSeen = new Map<string, { node: Node; sample?: string }>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isIgnoredLayer(node.name)) return 'skip';
					if (isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					const prop = propNameFromLayerName(node.name);
					if (!prop || firstSeen.has(prop)) return;
					const sample = (node as { characters?: string }).characters;
					firstSeen.set(prop, { node, sample });
				});
			}
			for (const [propName, { node, sample }] of firstSeen) {
				// `status` here is always 'missing' from the planner's
				// perspective — the planner doesn't grep Vue templates to
				// verify the binding was already wired. Emit as a to-do
				// rather than skipping: every bindable prop is something
				// the implementer needs to confirm is not hard-coded.
				emit({
					status: 'missing',
					title: propName,
					location: `(bind in the parent Vue component that renders ${node.type} "${node.name}")`,
					nodeId: node.id,
					nodeName: node.name,
					nodeType: node.type,
					details: sample !== undefined ? `Figma sample: "${sample}"` : undefined,
				});
			}
		},
	},
	{
		id: 'placeholder-regions',
		description:
			'`[ignore]`-prefixed layers map to a `<Placeholder figma-src="…"/>` in the parent Vue; the subtree is not implemented. (`[tbd]` is a separate, lint-only signal — see Rule 4b — and does NOT block enumeration here.)',
		run(ctx, emit) {
			// Walks WITHOUT skipping `[ignore]` subtrees so it can find them,
			// emits one finding per marker, then returns 'skip' so it doesn't
			// descend (an `[ignore]` inside another `[ignore]` is unreachable —
			// only the outermost wins).
			const seen = new Set<string>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (!isIgnoredLayer(node.name)) return;
					if (seen.has(node.id)) return 'skip';
					seen.add(node.id);
					emit({
						status: 'missing',
						title: '<Placeholder/>',
						location: '(in the parent Vue component)',
						nodeId: node.id,
						nodeName: node.name,
						nodeType: node.type,
						details: `add \`figma-src="${figmaNodeLink(ctx.fileKey, node.id)}"\``,
					});
					return 'skip';
				});
			}
		},
	},
	{
		id: 'instance-overrides',
		description:
			"Per Rule 7 (figma.instructions.md): Figma instances inherit the master's children unless explicitly overridden. Default-only instances should be written as `<Vue/>` with no children — the master's defaults belong inside the SFC's `<slot>` fallback. Instances with overrides need slot content passed at the call site for the overridden children only.",
		run(ctx, emit) {
			// Only top-level instances are addressable by the consumer Vue file.
			// Nested-inside-master instances carry an `I…;…` id (Figma's notation
			// for the rendered representation of a child inside another instance)
			// and are owned by their containing master's SFC, not the consumer.
			const seen = new Set<string>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isIgnoredLayer(node.name)) return 'skip';
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (node.type !== 'INSTANCE') return;
					if (node.id.includes(';')) return;
					if (seen.has(node.id)) return;
					seen.add(node.id);

					const identity = resolveComponentIdentity(node, ctx.componentSets, root);
					if (!identity) return;
					const vueName = figmaNameToVueComponent(identity.name);
					const overrides = (node as InstanceNode).overrides ?? [];

					/* `overriddenFields` is a flat bag of property names. Most
					   are NOT slot-meaningful — they're auto-layout sizing the
					   parent imposes, text content the consumer binds via a
					   Vue prop, or styling that flows from tokens. Filter them
					   out so the signal we surface is *structural* changes
					   only: hidden master-default children, swapped child
					   instances, etc. */
					const slotFieldsByEntry = overrides.map((o) => o.overriddenFields.filter((f) => !NON_SLOT_FIELDS.has(f))).filter((arr) => arr.length > 0);

					if (slotFieldsByEntry.length === 0) {
						emit({
							status: 'missing',
							title: `<${vueName}/> — master defaults`,
							location: `(consumer Vue: write \`<${vueName} />\` with no children; the master's defaults belong inside \`${vueName}.vue\`'s \`<slot>\` fallback)`,
							nodeId: node.id,
							nodeName: node.name,
							nodeType: node.type,
							details: overrides.length === 0 ? 'No overrides on this instance' : 'Only prop / sizing / styling overrides — no structural slot changes',
						});
					} else {
						const fields = new Set<string>();
						for (const arr of slotFieldsByEntry) for (const f of arr) fields.add(f);
						const fieldList = [...fields].sort().join(', ');
						emit({
							status: 'missing',
							title: `<${vueName}/> — slot overrides`,
							location: `(consumer Vue: pass overridden children to \`<${vueName}>…</${vueName}>\` as slot content)`,
							nodeId: node.id,
							nodeName: node.name,
							nodeType: node.type,
							details: `${slotFieldsByEntry.length} child node${slotFieldsByEntry.length === 1 ? '' : 's'} with structural changes (${fieldList})`,
						});
					}
				});
			}
		},
	},
	{
		id: 'design-time-states',
		description: '`[design-time]` components (e.g. `:state` enumerators) translate to CSS pseudo-classes on the consuming component, NOT to Vue SFCs.',
		run(ctx, emit) {
			// Walk WITHOUT skipping design-time so we can find the components
			// and emit one to-do per unique identity. `[ignore]`, `[tbd]`,
			// and `[placeholder]` subtrees still take precedence: a design-
			// time instance inside one of those is unreachable in the
			// rendered code anyway.
			const seen = new Set<string>();
			for (const root of ctx.roots) {
				walkNode(root.document, (node) => {
					if (isIgnoredLayer(node.name)) return 'skip';
					if (isPlaceholderInstance(node, root.components ?? {}, ctx.componentSets)) return 'skip';
					if (!isDesignTimeInstance(node, root.components ?? {}, ctx.componentSets)) return;
					const identity = resolveComponentIdentity(node, ctx.componentSets, root);
					if (!identity) return 'skip';
					if (seen.has(identity.id)) return 'skip';
					seen.add(identity.id);
					emit({
						status: 'missing',
						title: `${identity.name} (CSS state)`,
						location: '(implement as CSS pseudo-classes on the consuming component, not as a Vue SFC)',
						nodeId: node.id,
						nodeName: node.name,
						nodeType: node.type,
						details: `Figma component (design-time): ${identity.name} (${identity.id})`,
					});
					return 'skip';
				});
			}
		},
	},
];

// --- helpers --------------------------------------------------------------

/**
 * Return the component identity for a node, or `undefined` if the node isn't backed by a component the dump knows about.
 *
 * Resolution: 1. Node must be a COMPONENT or INSTANCE — other types don't map to SFCs. 2. Look up the component metadata in the root's `components` map (it's per-root, not global, so an instance
 * whose master is in a different file won't appear and we correctly skip it). 3. If that component has a `componentSetId` AND the set appears in the root's `componentSets` map, use the set: Figma
 * groups variants under the set, and one Vue SFC handles all variants. 4. Otherwise the component is standalone (no variants in Figma): the component itself is the identity, and one Vue SFC handles
 * it.
 */
function resolveComponentIdentity(node: Node, componentSets: Record<string, ComponentSet>, root: GetFileNodesResponse['nodes'][string]): ComponentIdentity | undefined {
	if (node.type !== 'COMPONENT' && node.type !== 'INSTANCE') return undefined;
	const componentId = (node as { componentId?: string }).componentId ?? node.id;
	const componentMeta = root.components?.[componentId] as Component | undefined;
	if (!componentMeta) return undefined;
	const setId = componentMeta.componentSetId;
	if (setId && componentSets[setId]) {
		return { id: setId, name: componentSets[setId]!.name };
	}
	return { id: componentId, name: componentMeta.name };
}

/**
 * Pick up the description that drives `[placeholder]` / `[design-time]` / `[vue:X]` decisions for a given node. Mirrors `hasComponentDescTag` (lint.ts) — component-set description shadows the
 * per-variant description so a tag set on the set applies to every variant uniformly.
 */
function resolveComponentDescription(node: Node, components: Record<string, Component>, componentSets: Record<string, ComponentSet>): string {
	if (node.type !== 'COMPONENT' && node.type !== 'INSTANCE') return '';
	const componentId = (node as { componentId?: string }).componentId ?? node.id;
	const cm = components[componentId];
	if (!cm) return '';
	const setId = cm.componentSetId;
	if (setId) {
		const cs = componentSets[setId];
		if (cs?.description) return cs.description;
	}
	return cm.description ?? '';
}

/**
 * `[vue:X]` in a component (or component-set) description = "when consuming this Figma component in code, reuse the existing Vue component `X`." Returns the inner identifier or `undefined`. Tolerates
 * surrounding whitespace inside the brackets. Designed for the lowercase-name branch of the component-sets rule, but the helper is general-purpose.
 */
const VUE_HINT_RE = /\[vue:\s*([A-Za-z_][\w-]*)\s*\]/;
export function extractVueHint(description: string | undefined): string | undefined {
	if (!description) return undefined;
	const m = VUE_HINT_RE.exec(description);
	return m ? m[1]! : undefined;
}

/**
 * The case rule: a Figma component name starting with an uppercase ASCII letter is a real Vue SFC; anything else (lowercase, digit, dot, …) is either a CSS-class node (`.foo`, handled separately) or
 * a "reuse an existing Vue component / icon" case. Matches the project convention where the designer signals SFC-vs-reuse intent at the rename stage in Figma. Trims surrounding whitespace; an
 * empty/whitespace-only name returns false (the `figmaNameToVueComponent` "Unnamed" path is for malformed dumps and shouldn't trigger SFC creation).
 */
export function isPascalCaseFigmaName(name: string): boolean {
	const trimmed = name.trim();
	return trimmed.length > 0 && /^[A-Z]/.test(trimmed);
}

/**
 * Map a Figma component-set name to a Vue SFC basename.
 *
 * 'view-header' → 'ViewHeader' 'button/icon-only' → 'Button' (first `/`-segment is the set, the rest is variant) 'Context Tabs' → 'ContextTabs' 'view_escape' → 'ViewEscape'
 *
 * Case-preserving inside words so names like `GitHub` round-trip verbatim — only the first character of each split segment is force-uppercased.
 */
export function figmaNameToVueComponent(figmaName: string): string {
	const setSegment = (figmaName.split('/')[0] ?? figmaName).trim();
	const parts = setSegment.split(/[\s\-_]+/).filter(Boolean);
	if (parts.length === 0) return 'Unnamed';
	return parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

/** `.foo` → `foo`; anything that's not a `.ident`-shaped layer name → null. */
export function classNameFromLayerName(layerName: string): string | null {
	const trimmed = layerName.trim();
	const m = /^\.([a-zA-Z_][\w-]*)\s*$/.exec(trimmed);
	return m ? m[1]! : null;
}

/** `{foo}` → `foo`; anything else → null. */
export function propNameFromLayerName(layerName: string): string | null {
	const trimmed = layerName.trim();
	const m = /^\{([a-zA-Z_][\w]*)\}\s*$/.exec(trimmed);
	return m ? m[1]! : null;
}

/**
 * Extract the top-level class tokens from a CSS source. Crude but sufficient: strips `/* … *\/` comments, then finds every `.ident` that looks like a class selector. False positives inside strings
 * are rare in a hand-curated main.css and harmless (we'd mark a class "present" that isn't — the worst outcome is under-reporting missing classes).
 */
export function extractCssClasses(css: string): Set<string> {
	const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const out = new Set<string>();
	const re = /\.([a-zA-Z_][\w-]*)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(stripped)) !== null) out.add(m[1]!);
	return out;
}

// --- orchestration --------------------------------------------------------

/** Fetch the node subtrees, then run all rules against a ready-made inspection set. */
export async function planNodes(client: FigmaClient, fileKey: string, nodeIds: string[], opts: PlanOptions): Promise<PlanReport> {
	const response = await client.getNodes(fileKey, nodeIds);
	return runPlanOnResponse(response, fileKey, nodeIds, opts);
}

/** Rules run here — split out so tests can feed a hand-crafted response. */
export function runPlanOnResponse(response: GetFileNodesResponse, fileKey: string, nodeIds: string[], opts: PlanOptions): PlanReport {
	// Auto-correct `.foo-bar` → `.foo_bar` BEFORE the rules walk the tree, so
	// downstream lookups against `existingGlobalClasses` (CSS file) match the
	// snake form the implementer is expected to use.
	const layerClassRewrites = normalizeKebabLayerClassNames(response);
	const roots = nodeIds.map((id) => response.nodes[id]).filter((entry): entry is GetFileNodesResponse['nodes'][string] => Boolean(entry));
	const componentSets = Object.assign({}, ...roots.map((r) => r.componentSets ?? {}));
	const ctx: PlanContext = {
		fileKey,
		rootIds: nodeIds,
		roots,
		componentSets,
		inspections: opts.inspections,
		tokens: opts.tokens,
	};

	const findings: PlanFinding[] = [];
	const findingsByRule: Record<PlanRuleId, number> = {
		'component-sets': 0,
		'global-css-classes': 0,
		'bindable-properties': 0,
		'placeholder-regions': 0,
		'design-time-states': 0,
		'instance-overrides': 0,
	};

	for (const rule of RULES) {
		rule.run(ctx, (partial) => {
			findings.push({
				ruleId: rule.id,
				figmaLink: figmaNodeLink(fileKey, partial.nodeId),
				...partial,
			});
			findingsByRule[rule.id] = (findingsByRule[rule.id] ?? 0) + 1;
		});
	}

	let visited = 0;
	for (const root of roots)
		walkNode(root.document, (node) => {
			visited++;
			if (isIgnoredLayer(node.name)) return 'skip';
			if (isDesignTimeInstance(node, root.components ?? {}, componentSets)) return 'skip';
			if (isPlaceholderInstance(node, root.components ?? {}, componentSets)) return 'skip';
		});

	const presentCount = findings.filter((f) => f.status === 'present').length;
	const missingCount = findings.length - presentCount;

	return {
		fileKey,
		rootIds: nodeIds,
		rootNodeNames: nodeIds.map((id) => (response.nodes[id]?.document as { name?: string } | undefined)?.name ?? ''),
		findings,
		stats: {
			nodesVisited: visited,
			rulesRun: RULES.length,
			findingsByRule,
			presentCount,
			missingCount,
		},
		layerClassRewrites,
	};
}

// --- rendering ------------------------------------------------------------

const RULE_HEADINGS: Record<PlanRuleId, { emoji: string; title: string }> = {
	'component-sets': { emoji: '🧩', title: 'Components' },
	'global-css-classes': { emoji: '🎨', title: 'Global CSS classes' },
	'bindable-properties': { emoji: '🔗', title: 'Bindable properties' },
	'placeholder-regions': { emoji: '🚧', title: 'Placeholder regions' },
	'design-time-states': { emoji: '🎚️', title: 'Design-time CSS states' },
	'instance-overrides': { emoji: '🪟', title: 'Component instances (slot defaults vs. overrides)' },
};

/** Render a PlanReport as Markdown. Each rule gets its own section, sorted so missing items surface first inside a section (they're the actionable ones). */
export function renderPlanMarkdown(report: PlanReport): string {
	const { findings, stats } = report;
	const lines: string[] = [];
	lines.push('# Figma translation plan');
	lines.push('');
	lines.push(`**File:** \`${report.fileKey}\``);
	lines.push(`**Roots:** ${report.rootIds.map((id) => `\`${id}\``).join(', ')}`);
	lines.push(`**Nodes visited:** ${stats.nodesVisited}   **Rules run:** ${stats.rulesRun}   **Findings:** ${findings.length}`);
	lines.push(`**Summary:** ${stats.presentCount} present, ${stats.missingCount} missing.`);
	if (report.layerClassRewrites.length > 0) {
		lines.push('');
		lines.push(`## ⚠️ Layer-class auto-corrections — ${report.layerClassRewrites.length}`);
		lines.push('_Layer names matching `.foo-bar` were rewritten to `.foo_bar` so generated code follows the snake_case convention. Rename in Figma to clear the warning._');
		lines.push('');
		for (const r of report.layerClassRewrites) {
			lines.push(`- \`${r.before}\` → \`${r.after}\` ([${r.nodeType} ${r.nodeId}](${figmaNodeLink(report.fileKey, r.nodeId)}))`);
		}
	}
	lines.push('');

	if (findings.length === 0) {
		lines.push('The subtree produced no plan entries — nothing to add, nothing to wire.');
		lines.push('');
		return lines.join('\n');
	}

	const byRule = groupBy(findings, (f) => f.ruleId);
	// Preserve the declared rule order, not insertion-into-map order.
	for (const ruleId of Object.keys(RULE_HEADINGS) as PlanRuleId[]) {
		const group = byRule.get(ruleId);
		if (!group?.length) continue;
		const heading = RULE_HEADINGS[ruleId];
		const missing = group.filter((f) => f.status === 'missing').length;
		const present = group.length - missing;
		lines.push(`## ${heading.emoji} ${heading.title} — ${present} present, ${missing} missing`);
		const rule = RULES.find((r) => r.id === ruleId);
		if (rule) lines.push(`_${rule.description}_`);
		lines.push('');
		// Missing first: those are the action items.
		const ordered = [...group].sort((a, b) => {
			if (a.status === b.status) return a.title.localeCompare(b.title);
			return a.status === 'missing' ? -1 : 1;
		});
		for (const f of ordered) {
			lines.push(renderFindingLine(f));
		}
		lines.push('');
	}
	return lines.join('\n');
}

function renderFindingLine(f: PlanFinding): string {
	const mark = f.status === 'present' ? '[x]' : '[ ]';
	const locator = `[${f.nodeType} \`${f.nodeName}\`](${f.figmaLink})`;
	const detail = f.details ? ` _${f.details}_` : '';
	return `- ${mark} **${f.title}** → \`${f.location}\` — ${locator}${detail}`;
}

function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
	const out = new Map<K, T[]>();
	for (const item of items) {
		const k = key(item);
		const bucket = out.get(k);
		if (bucket) bucket.push(item);
		else out.set(k, [item]);
	}
	return out;
}
