/**
 * Check — design-hygiene linter for a Figma node subtree.
 *
 * ## What it does
 *
 * Walks the node tree returned by `/v1/files/:key/nodes` and runs a small set of rules that assert the subtree is ready to be implemented as Vue:
 *
 * - `default-layer-name` — no auto-generated names like "Frame 42"
 * - `unbound-fill` — every SOLID fill is bound to a variable or a paint style
 * - `unbound-stroke` — every SOLID stroke is bound to a variable or a paint style
 * - `unbound-text-style` — every TEXT node uses a text style
 * - `design-time-style` — no paint/text styles whose Figma name ends with "| tech" (design-time-only placeholders must not land in code)
 * - `design-time-variable` — same, but for variables (resolved via TokenIndex)
 *
 * Output is a structured report; callers (the CLI, the Vue-implementation workflow) render it to Markdown via `renderReportMarkdown` or consume the `findings[]` array directly. Each finding carries a
 * deep link back to the Figma node so the designer can click through to the offending layer.
 *
 * The module is deliberately small and rule-based — rules are plain functions, trivial to add, suppress (`--suppress <id>`), or test.
 */

import type { Component, ComponentSet, GetFileNodesResponse, HasChildrenTrait, InstanceNode, Node, Style } from '@figma/rest-api-spec';
import type { FigmaClient } from './client.js';
import type { Palette } from './palette.js';
import type { TokenIndex } from './design-tokens.js';
import { RULES } from './lint-rules/index.js';

export { RULES };

/** Type guard for nodes that carry a `children` array (FRAME-likes, COMPONENT, INSTANCE, …). */
function hasChildren(node: Node): node is Node & HasChildrenTrait {
	return 'children' in node && Array.isArray((node as { children?: unknown }).children);
}

export interface Finding {
	ruleId: string;
	severity: 'error' | 'warn';
	/** Short structured label for programmatic consumers (CSV exports, CI summaries, group-by-title views). Not used by `renderReportMarkdown` — rules write their own full bullet into `message`. */
	title: string;
	nodeId: string;
	nodeName: string;
	nodeType: string;
	/**
	 * Full Markdown bullet content for this finding (the part after the leading `- `). Each rule writes the phrasing that best communicates its idea, including the inline `[label](url)` to the
	 * offending node. The renderer is intentionally dumb — it just emits `- ${message}`.
	 */
	message: string;
	figmaLink: string;
	/**
	 * Where this finding originated relative to the inheritance tree:
	 *
	 * - `'master'` — the visited node is the source of truth: a node inside a component master (fix propagates to every instance), or the instance node itself (its own properties: componentProperties,
	 *   name, etc., as set on this specific instance).
	 * - `'override'` — the visited node is a sub-node inside an instance's effective tree where one of the rule's `pinningFields` appears in the instance's `Overrides.overriddenFields`. Fix is local to
	 *   that one instance.
	 *
	 * Optional for backwards-compat: legacy outer-loop rules don't tag this.
	 */
	kind?: 'master' | 'override';
	/**
	 * For `kind: 'master'` findings emitted while walking a component master subtree: the number of times that master is referenced (via INSTANCE nodes) in the linted scope. Used by the renderer for
	 * prioritization — a fill bug in a master with `instanceCount: 23` shows up before one with `instanceCount: 1`. Undefined for override findings and for findings on instance nodes that aren't
	 * themselves inside a master walk (top-level user-subtree instances — those are 1:1 with the usage).
	 */
	instanceCount?: number;
}

export interface LintStats {
	nodesVisited: number;
	rulesRun: number;
	findingsByRule: Record<string, number>;
}

export interface LintReport {
	fileKey: string;
	rootIds: string[];
	/** Display name of each root node, parallel to `rootIds`. Empty string when the id didn't resolve in the response. */
	rootNodeNames: string[];
	findings: Finding[];
	stats: LintStats;
	suppressed: string[];
}

export interface LintContext {
	fileKey: string;
	rootIds: string[];
	/** One entry per requested root id — `{document, styles, components, componentSets}`. */
	roots: GetFileNodesResponse['nodes'][string][];
	/**
	 * Style lookup keyed by REST's `<page>:<node>` form (its own encoding for local styles in `node.styles.<slot>`). Each entry carries `{key, name, styleType, remote, …}` — the `key` field is the
	 * published-key hash that `figma_dump.json` keys by, so this map is the bridge between REST refs and the registry. Merged from the full file's top-level `styles` map and every root's per-root
	 * `styles` map; the per-root overrides shadow the file-level entries when both are present (identical data either way, but root-local takes precedence on principle).
	 */
	styles: Record<string, Style>;
	/** Merged component lookup. */
	components: Record<string, Component>;
	/** Merged component-set lookup. */
	componentSets: Record<string, ComponentSet>;
	/** Project token palette; when provided, color rules append a suggested `var(--…)` name. */
	palette?: Palette;
	/**
	 * Deterministic token index built from `tmp/figma_dump.json`. Rules use it to look up `boundVariables` / `styles.{fill,text,…}` IDs against the project's variable + style registry — that's the
	 * source of truth for "which `var(--…)` does this Figma binding emit." Absent when the JSON isn't available (fresh checkout before the plugin has run).
	 */
	tokens?: TokenIndex;
	/**
	 * Component master document Node by `componentId`. Built from the full file fetch (`lintNodes` calls `getFile` and walks the document for `COMPONENT` nodes). The walker uses this to dive into a
	 * master subtree the first time it sees an INSTANCE referencing it, so each master is linted once at the source of truth and instance findings reduce to "the per-instance overrides that diverge
	 * from master." Empty when the caller can't supply a file fetch (the walker then degrades to linting only what's directly visible in the requested subtree).
	 */
	masterById: Map<string, Node>;
	/**
	 * Map from a master node id (any descendant of a local COMPONENT) → the local COMPONENT it belongs to. Used by `remote-phantom-component`: when an INSTANCE of a `remote: true` component has
	 * children whose ids end in `;<masterChildId>`, looking up that id here reveals the local component it actually descends from. Built by `buildLocalComponentChildMap` over the full file tree
	 * (fetched by `lintNodes`); empty when the caller didn't fetch the file.
	 */
	localComponentByChildId: Map<string, LocalComponentInfo>;
	/**
	 * Per-component rule opt-outs parsed from `[-<rule-id>:<name>]` tags in component / component-set descriptions. Entries look like `auto-layout-child-sizing:explorer-group-header`. Built by
	 * `parseRuleSuppressions` over the file's component metadata. Rules call `isRuleSuppressedForInstance(node, ruleId, ctx)` before emitting.
	 */
	ruleSuppressionsByComponent: Set<string>;
}

export interface LocalComponentInfo {
	componentId: string;
	componentName: string;
}

/**
 * Per-finding emit hook handed to rules. Rules supply everything except `ruleId`, `figmaLink`, `kind`, and `instanceCount` — those are filled in by the orchestrator/walker so rule code stays focused
 * on what makes the node violate.
 */
export type EmitFinding = (f: Omit<Finding, 'ruleId' | 'figmaLink' | 'kind' | 'instanceCount'>) => void;

/** Context handed to `NodeRule.visit` invocations. */
export interface NodeRuleVisitCtx {
	ctx: LintContext;
	/** `'master'` when visiting in a master-walk or instance-as-node position; `'override'` when visiting an overridden sub-node. Most rules don't need to branch on this. */
	kind: 'master' | 'override';
	/**
	 * `true` when the visited node lives **inside** a `COMPONENT` / `COMPONENT_SET` definition without crossing an `INSTANCE` boundary along the way. Master content is design-system _definition_; rules
	 * that distinguish "definition" from "concrete usage" (e.g. `replace-not-overridden`) consult this flag.
	 *
	 * Crossing into an `INSTANCE` flips this back to `false` — an instance inside a master is a concrete usage, not a definition, so the master designer must commit its bindings rather than leave them
	 * on placeholders. Independent of `currentMasterCid` / `kind`: those track "are findings aggregated to a master?" / "is this an override?", which are orthogonal questions.
	 */
	isMasterContent: boolean;
	emit: EmitFinding;
	/**
	 * Per-rule state object created by `NodeRule.setup` and threaded into each `visit` call within this `runRulesOnResponse` invocation. Use for cross-visit state — pre-built indexes, dedup sets,
	 * counters. Rules that don't define `setup` see `undefined` here.
	 */
	state: unknown;
}

/**
 * The walker-driven rule shape. Pure: just inspect a node and decide if it violates. The walker handles ordering (master subtrees first, instance node second, overrides last), `instanceCount`
 * aggregation, and dedup.
 */
export interface NodeRule {
	id: string;
	description: string;
	/**
	 * Field names from `Overrides.overriddenFields` that mean "this rule's concern is locally diverged here." When the walker encounters an override entry whose `overriddenFields` intersects this list,
	 * it re-runs `visit` on the overridden sub-node with `kind: 'override'`. Rules with no `pinningFields` are master-walk-only.
	 */
	pinningFields?: string[];
	/**
	 * Optional one-shot hook called before any `visit` invocation, given the fully-built `LintContext`. Return value is threaded into each `visit` call as `vctx.state`. Used by rules that need
	 * cross-visit state — e.g. `remote-phantom-component`'s "have I already reported this `(phantom, local)` pair?" dedup set.
	 */
	setup?(ctx: LintContext): unknown;
	/** Inspect one node. Called once per visited node during the unified walk; called again per overridden sub-node when the rule's pinning fields appear in an override entry. */
	visit(node: Node, parent: Node | undefined, vctx: NodeRuleVisitCtx): void;
}

/** Every rule is a `NodeRule`, driven by the single walker. */
export type Rule = NodeRule;

/**
 * Walk a full-file document tree and record, for every local COMPONENT, the id of every node in its subtree. Powers the `remote-phantom-component` rule: when an INSTANCE of a `remote: true` component
 * has a child with id `I<inst>;<masterChildId>` (or deeper) and `<masterChildId>` matches a node inside a local COMPONENT, the remote is almost certainly a phantom wrapper around that local component
 * (Figma's "Go to instance" lands on the local one even though the API reports the master as remote).
 *
 * Walks into COMPONENT_SETs too — Figma stores variant components inside the set, and a phantom can match any of them.
 */
export function buildLocalComponentChildMap(rootDocument: Node): Map<string, LocalComponentInfo> {
	const map = new Map<string, LocalComponentInfo>();
	// Walk only into COMPONENT nodes — not COMPONENT_SETs. A SET's variants
	// are themselves COMPONENTs and will be visited during the outer walk's
	// recursion, so each variant ends up as the registered master for its own
	// descendants. Visiting the SET first would clobber that with the SET's
	// id, which isn't the granularity callers want for matching virtual
	// instance children.
	walkNode(rootDocument, (node) => {
		if (node.type !== 'COMPONENT') return;
		const masterId = node.id;
		const masterName = node.name;
		walkNode(node, (descendant) => {
			if (descendant.id === masterId) return;
			// Always overwrite — `walkNode` is depth-first parent-then-children,
			// so a nested COMPONENT (rare but legal) will be visited later in
			// the outer walk and the rewrite ensures the deepest master wins.
			map.set(descendant.id, { componentId: masterId, componentName: masterName });
		});
	});
	return map;
}

/** Result of a `walkNode` visitor — return `'skip'` to prune descent. */
export type WalkVisitResult = void | 'skip';

/**
 * Walk a node and all descendants (via `.children`), invoking `visit` for each. The visitor receives the current node and (when not the root) its parent. Returning `'skip'` suppresses recursion into
 * the current node's subtree (the node itself is still considered visited).
 */
export function walkNode(node: Node, visit: (n: Node, parent?: Node) => WalkVisitResult, parent?: Node): void {
	if (visit(node, parent) === 'skip') return;
	const children = (node as { children?: Node[] }).children;
	if (children) {
		for (const child of children) walkNode(child, visit, node);
	}
}

/**
 * Layer-name convention: `[ignore]` (alone) or `[ignore] <description>` marks a subtree as a black box — the implementer drops a `<Placeholder/>` in the Vue parent and does not translate the
 * contents. Both `check` and `plan` stop descending past these layers so the rest of the rules don't fire on the subtree's internals. Lint treats it as fully silent.
 */
const IGNORED_LAYER_RE = /^\[ignore\](\s|$)/;
export function isIgnoredLayer(name: string): boolean {
	return IGNORED_LAYER_RE.test(name.trim());
}

/**
 * Layer-name convention: `[tbd]` (alone) or `[tbd] <description>` marks a design gap — the designer hasn't decided what goes here yet. **`[tbd]` is a lint-only signal**: planners and implementers
 * walk through `[tbd]` subtrees as if the marker weren't there (translate as any other design). Distinct from `[ignore]`, which is a black box for both lint AND code.
 *
 * The lint walker special-cases `[tbd]`: it dispatches _only_ the `pending-design-gap` rule on the marker node so the gap stays visible in lint output, then suppresses every other rule on the marker
 * and its subtree (so designer-WIP content doesn't generate noise). See `runUnifiedWalk`.
 */
const TBD_LAYER_RE = /^\[tbd\](\s|$)/;
export function isTbdLayer(name: string): boolean {
	return TBD_LAYER_RE.test(name.trim());
}

/**
 * Component-description convention: a Figma component (or component-set) whose description contains `[placeholder]` is meant to be created in code as an empty Vue SFC shell — same place/dimensions as
 * in Figma, no internal implementation. Both `check` and `plan` stop descending into instances of such components so internal lint/inventory doesn't fire on a subtree that isn't going to be
 * translated.
 *
 * Difference vs. `isIgnoredLayer`:
 *
 * - `[ignore]` is on a **layer name** → the implementer drops a `<Placeholder figma-src="…"/>` element in the parent (no SFC).
 * - `[placeholder]` is on a **component description** → the implementer still creates `Foo.vue`, just empty.
 */
const PLACEHOLDER_TAG_RE = /\[placeholder\]/i;
export function isPlaceholderInstance(node: Node, components: Record<string, Component>, componentSets: Record<string, ComponentSet>): boolean {
	return hasComponentDescTag(node, components, componentSets, PLACEHOLDER_TAG_RE);
}

/**
 * Component-description convention: `[design-time]` marks a component (e.g. a `:state` enumerator showing hover/active/selected variants) that exists **only** to communicate states to the
 * designer/implementer — it must NOT be created as a Vue SFC. The states it documents become CSS pseudo-classes (`:hover`, `:active`, `&.selected`, …) on the consuming component instead.
 *
 * Both `check` and `plan` skip the entire subtree of a `[design-time]` instance: `check` doesn't lint inside it (the layers aren't going to be translated), `plan` doesn't enumerate
 * components/classes/props inside it, and the `design-time-states` plan rule emits one to-do per unique design-time component telling the implementer where to apply the CSS states.
 */
const DESIGN_TIME_TAG_RE = /\[design-time\]/i;
export function isDesignTimeInstance(node: Node, components: Record<string, Component>, componentSets: Record<string, ComponentSet>): boolean {
	return hasComponentDescTag(node, components, componentSets, DESIGN_TIME_TAG_RE);
}

function hasComponentDescTag(node: Node, components: Record<string, Component>, componentSets: Record<string, ComponentSet>, re: RegExp): boolean {
	if (node.type !== 'COMPONENT' && node.type !== 'INSTANCE') return false;
	const componentId = (node as { componentId?: string }).componentId ?? node.id;
	const cm = components[componentId];
	if (!cm) return false;
	if (cm.description && re.test(cm.description)) return true;
	const setId = cm.componentSetId;
	if (setId) {
		const cs = componentSets[setId];
		if (cs?.description && re.test(cs.description)) return true;
	}
	return false;
}

/**
 * Per-component rule opt-out via tags placed in component (or component-set) descriptions. Format: `[-<rule-id>:<component-or-set-name>]`. Multiple tags may appear in one description.
 *
 * Example. The designer puts `[-auto-layout-child-sizing:explorer-group-header]` in `explorer-group-header`'s component description. The walker, before emitting an `auto-layout-child-sizing` finding
 * on any INSTANCE whose master (or master's set) is named `explorer-group-header`, looks up the entry `auto-layout-child-sizing:explorer-group-header` in this set and skips the emit if present.
 *
 * Mechanism is generic across rules; rules opt-in by calling `isRuleSuppressedForInstance` before emitting.
 */
const SUPPRESSION_TAG_RE = /\[-([\w-]+):([^\]]+)\]/g;

export function parseRuleSuppressions(components: Record<string, Component>, componentSets: Record<string, ComponentSet>): Set<string> {
	const out = new Set<string>();
	const collect = (desc: string | undefined): void => {
		if (!desc) return;
		// Reset lastIndex per call — `RE.exec` is stateful on `g`-flag regexes.
		SUPPRESSION_TAG_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = SUPPRESSION_TAG_RE.exec(desc)) !== null) {
			const ruleId = m[1]!.trim();
			const target = m[2]!.trim();
			if (ruleId && target) out.add(`${ruleId}:${target}`);
		}
	};
	for (const c of Object.values(components)) collect(c.description);
	for (const cs of Object.values(componentSets)) collect(cs.description);
	return out;
}

/** True when `node` is an INSTANCE whose master (or master's set) name has been opted out of `ruleId` via a `[-<ruleId>:<name>]` tag in some component description in this file. */
export function isRuleSuppressedForInstance(node: Node, ruleId: string, ctx: LintContext): boolean {
	if (node.type !== 'INSTANCE') return false;
	const componentId = (node as { componentId?: string }).componentId;
	if (!componentId) return false;
	const cm = ctx.components[componentId];
	if (!cm) return false;
	const sup = ctx.ruleSuppressionsByComponent;
	if (sup.has(`${ruleId}:${cm.name}`)) return true;
	if (cm.componentSetId) {
		const cs = ctx.componentSets[cm.componentSetId];
		if (cs && sup.has(`${ruleId}:${cs.name}`)) return true;
	}
	return false;
}

export interface LintOptions {
	/** Rule ids to skip entirely. */
	suppress?: string[];
	/** Token palette — when provided, color rules append a `Suggested: var(--…)` hint. */
	palette?: Palette;
	/** Deterministic token index from figma_dump.json — see `LintContext.tokens`. */
	tokens?: TokenIndex;
	/**
	 * Pre-built map for the `remote-phantom-component` rule. `lintNodes` builds this from the same full-file fetch it does for `masterById`. Tests pass it directly to keep `runRulesOnResponse`
	 * synchronous.
	 */
	localComponentByChildId?: Map<string, LocalComponentInfo>;
	/**
	 * Pre-built component-master index. `lintNodes` builds this by walking the full file's document for `COMPONENT` nodes; tests pass it directly so they can exercise the master/instance walker without
	 * the network. When absent the walker degrades to "lint only what's directly visible in the requested subtree" — masters never get walked, so master-level findings for issues that live inside a
	 * component don't fire.
	 */
	masterById?: Map<string, Node>;
	/**
	 * Full file's top-level `styles` map (from `getFile`). Merged into `LintContext.styles` so that style refs encountered while walking a master subtree on a different page than the requested roots
	 * still find their bridge entries (each root only carries the styles its own subtree references; cross-page masters need the file-level map to translate `node.styles.fill = "<page>:<node>"` to a
	 * registry hash).
	 */
	fileStyles?: Record<string, Style>;
}

/**
 * Fetch the node subtrees and run every rule (minus `suppress`). Returns a structured report; the CLI renders it as Markdown. Always fetches the full file in parallel with `getNodes` to build the
 * master/local-component indexes the unified walker depends on; if the file fetch fails the whole `lintNodes` call rejects (rules that need the file would otherwise quietly under-report).
 */
export async function lintNodes(client: FigmaClient, fileKey: string, nodeIds: string[], opts: LintOptions = {}): Promise<LintReport> {
	const [response, fileResponse] = await Promise.all([client.getNodes(fileKey, nodeIds), client.getFile(fileKey)]);
	const masterById = buildMasterIndex(fileResponse.document as Node);
	const localComponentByChildId = buildLocalComponentChildMap(fileResponse.document as Node);
	const fileStyles = (fileResponse as { styles?: Record<string, Style> }).styles;
	return runRulesOnResponse(response, fileKey, nodeIds, { ...opts, masterById, localComponentByChildId, fileStyles });
}

/**
 * Walk a document tree and index every `COMPONENT` node (variants inside a `COMPONENT_SET` are themselves `COMPONENT`s and end up in the map directly). The walker uses this to dive into a master
 * subtree the first time it sees an INSTANCE referencing it.
 */
export function buildMasterIndex(rootDocument: Node): Map<string, Node> {
	const map = new Map<string, Node>();
	walkNode(rootDocument, (node) => {
		if (node.type === 'COMPONENT') map.set(node.id, node);
	});
	return map;
}

/** Split out so tests can hand-craft a `GetFileNodesResponse` without hitting the network. Pass `opts.masterById` to exercise the unified walker's master/instance/override behaviour. */
export function runRulesOnResponse(response: GetFileNodesResponse, fileKey: string, nodeIds: string[], opts: LintOptions = {}): LintReport {
	const suppress = new Set((opts.suppress ?? []).map((s) => s.trim()).filter(Boolean));
	const roots = nodeIds.map((id) => response.nodes[id]).filter((entry): entry is GetFileNodesResponse['nodes'][string] => Boolean(entry));
	const components: Record<string, Component> = Object.assign({}, ...roots.map((r) => r.components ?? {}));
	const componentSets: Record<string, ComponentSet> = Object.assign({}, ...roots.map((r) => r.componentSets ?? {}));
	const ctx: LintContext = {
		fileKey,
		rootIds: nodeIds,
		roots,
		masterById: opts.masterById ?? new Map(),
		localComponentByChildId: opts.localComponentByChildId ?? new Map(),
		styles: Object.assign({}, opts.fileStyles ?? {}, ...roots.map((r) => r.styles ?? {})),
		components,
		componentSets,
		ruleSuppressionsByComponent: parseRuleSuppressions(components, componentSets),
		palette: opts.palette,
		tokens: opts.tokens,
	};

	const findings: Finding[] = [];
	const findingsByRule: Record<string, number> = {};
	const rulesToRun = RULES.filter((r) => !suppress.has(r.id));
	let visited = 0;
	for (const root of ctx.roots)
		walkNode(root.document, (node) => {
			visited++;
			if (isIgnoredLayer(node.name)) return 'skip';
			if (isTbdLayer(node.name)) return 'skip';
			if (isDesignTimeInstance(node, ctx.components, ctx.componentSets)) return 'skip';
			if (isPlaceholderInstance(node, ctx.components, ctx.componentSets)) return 'skip';
		});

	const recordFinding = (rule: Rule, partial: Omit<Finding, 'ruleId' | 'figmaLink'>) => {
		const finding: Finding = {
			ruleId: rule.id,
			figmaLink: figmaNodeLink(fileKey, partial.nodeId),
			...partial,
		};
		findings.push(finding);
		findingsByRule[rule.id] = (findingsByRule[rule.id] ?? 0) + 1;
		return finding;
	};

	// All rules now flow through the unified walk (master subtrees first,
	// instance node second, overrides last), which also tags master-
	// originated findings with their componentId so we can patch
	// `instanceCount` after the walk completes.
	if (rulesToRun.length) runUnifiedWalk(ctx, rulesToRun, recordFinding);

	return {
		fileKey,
		rootIds: nodeIds,
		rootNodeNames: nodeIds.map((id) => (response.nodes[id]?.document as { name?: string } | undefined)?.name ?? ''),
		findings,
		stats: { nodesVisited: visited, rulesRun: rulesToRun.length, findingsByRule },
		suppressed: [...suppress],
	};
}

/**
 * The unified walker. Walks the user's requested roots; on each INSTANCE, dives into the component master first (deduped by `componentId` — once per master per `runRulesOnResponse` call), then lints
 * the instance node itself, then the overrides. NodeRules are pure functions of `(node, parent)`; the walker handles ordering, dedup, override pinning, and `instanceCount` aggregation.
 */
function runUnifiedWalk(ctx: LintContext, nodeRules: NodeRule[], recordFinding: (rule: Rule, partial: Omit<Finding, 'ruleId' | 'figmaLink'>) => Finding): void {
	const seenMasters = new Set<string>();
	const instanceCounts = new Map<string, number>();
	// Findings that need `instanceCount` patched in once the walk knows the
	// final count for each master. The walker stamps `kind` at emit time but
	// can't know the final `instanceCount` until every instance has been
	// counted, so we collect references and patch at the end.
	const pending: Array<{ finding: Finding; masterCid: string | undefined }> = [];
	// Per-rule state slots populated by `NodeRule.setup` (if defined). One
	// `state` slot per rule, threaded into every `visit` call within this
	// run via `vctx.state`. Rules that don't declare `setup` get `undefined`.
	const ruleState = new Map<string, unknown>();
	for (const rule of nodeRules) ruleState.set(rule.id, rule.setup ? rule.setup(ctx) : undefined);

	const dispatch = (node: Node, parent: Node | undefined, kind: 'master' | 'override', currentMasterCid: string | undefined, isMasterContent: boolean) => {
		for (const rule of nodeRules) {
			rule.visit(node, parent, {
				ctx,
				kind,
				isMasterContent,
				state: ruleState.get(rule.id),
				emit: (partial) => {
					const finding = recordFinding(rule, partial);
					finding.kind = kind;
					if (kind === 'master' && currentMasterCid) pending.push({ finding, masterCid: currentMasterCid });
				},
			});
		}
	};

	// Dispatch ONE rule, looked up by id. Used for the `[tbd]` carve-out: we
	// want exactly the `pending-design-gap` warning to fire on the marker
	// node, while every other rule is suppressed for that node and its
	// subtree. Calling `dispatch` (which iterates all rules) and relying on
	// each rule to opt out wouldn't scale as new rules are added.
	const dispatchSingle = (node: Node, parent: Node | undefined, ruleId: string, currentMasterCid: string | undefined, isMasterContent: boolean) => {
		const rule = nodeRules.find((r) => r.id === ruleId);
		if (!rule) return;
		rule.visit(node, parent, {
			ctx,
			kind: 'master',
			isMasterContent,
			state: ruleState.get(rule.id),
			emit: (partial) => {
				const finding = recordFinding(rule, partial);
				finding.kind = 'master';
				if (currentMasterCid) pending.push({ finding, masterCid: currentMasterCid });
			},
		});
	};

	const dispatchOverride = (node: Node, parent: Node | undefined, overriddenFields: string[]) => {
		for (const rule of nodeRules) {
			if (!rule.pinningFields?.length) continue;
			if (!rule.pinningFields.some((f) => overriddenFields.includes(f))) continue;
			rule.visit(node, parent, {
				ctx,
				kind: 'override',
				// Overrides are sub-nodes inside an INSTANCE's effective
				// subtree — INSTANCE breaks master content, so overridden
				// sub-nodes are always concrete usages.
				isMasterContent: false,
				state: ruleState.get(rule.id),
				emit: (partial) => {
					const finding = recordFinding(rule, partial);
					finding.kind = 'override';
					// Override findings aren't aggregated per-master — they're
					// 1:1 with the override-bearing instance, so no patch.
				},
			});
		}
	};

	const walk = (node: Node, parent: Node | undefined, currentMasterCid: string | undefined, isMasterContent: boolean): void => {
		if (isIgnoredLayer(node.name)) return;
		if (isDesignTimeInstance(node, ctx.components, ctx.componentSets)) return;
		if (isPlaceholderInstance(node, ctx.components, ctx.componentSets)) return;

		// Compute the "are we inside a master definition?" flag for THIS
		// node. INSTANCE breaks the chain (a usage, not a definition);
		// COMPONENT / COMPONENT_SET starts (or continues) the chain.
		// Anything else inherits from the parent.
		let inside: boolean;
		if (node.type === 'INSTANCE') inside = false;
		else if (node.type === 'COMPONENT' || node.type === 'COMPONENT_SET') inside = true;
		else inside = isMasterContent;

		if (isTbdLayer(node.name)) {
			// `[tbd]` is a lint-only design-gap signal. Fire ONLY the
			// pending-design-gap rule on the marker so the gap stays visible,
			// then stop — every other lint rule is suppressed in this subtree
			// (designer-WIP content shouldn't generate noise). Plan and code
			// implementations walk through `[tbd]` transparently; this carve-
			// out is lint-side only.
			dispatchSingle(node, parent, 'pending-design-gap', currentMasterCid, inside);
			return;
		}

		if (node.type === 'COMPONENT_SET') {
			// A COMPONENT_SET is the Figma grouping frame that holds variant
			// COMPONENTs side-by-side for designer reference (the dashed
			// magenta outline you see around a set in Figma). Its own visual
			// properties — strokes, fills, background, frame-level layout —
			// are scaffolding and never ship to code; only the variant
			// COMPONENTs inside it do. Recurse into the variants without
			// dispatching rules on the SET node itself, so rules like
			// `unbound-stroke`, `design-time-variable`, etc. don't fire on
			// what's structurally just a grouping container.
			if (hasChildren(node)) {
				for (const child of node.children) walk(child as Node, node, currentMasterCid, inside);
			}
			return;
		}

		if (node.type === 'INSTANCE') {
			handleInstance(node as InstanceNode, parent, currentMasterCid);
			return;
		}
		dispatch(node, parent, 'master', currentMasterCid, inside);
		if (hasChildren(node)) {
			for (const child of node.children) walk(child as Node, node, currentMasterCid, inside);
		}
	};

	const handleInstance = (node: InstanceNode & Node, parent: Node | undefined, currentMasterCid: string | undefined): void => {
		const cid = node.componentId;
		// 1. Walk the master subtree first (deepest-first ordering — root
		//    causes appear above per-instance findings in the report).
		//    Start with `isMasterContent: false`; the walker flips to true
		//    on entering the master COMPONENT itself.
		if (cid && !seenMasters.has(cid)) {
			seenMasters.add(cid);
			const master = ctx.masterById.get(cid);
			if (master) walk(master, undefined, cid, false);
		}
		// 2. Bump the usage count for `instanceCount` on master findings.
		if (cid) instanceCounts.set(cid, (instanceCounts.get(cid) ?? 0) + 1);
		// 3. Lint the INSTANCE node itself. Always `isMasterContent: false`
		//    — an instance is a concrete usage, never a definition, even
		//    when it lives inside another master's subtree.
		dispatch(node, parent, 'master', currentMasterCid, false);
		// 4. Process overrides — most local divergence, runs last so override
		//    bullets appear after the master's root-cause bullets in the
		//    finding stream.
		const overrides = node.overrides;
		if (!overrides?.length) return;
		// Build a quick id → {node, parent} index over the instance's
		// effective subtree so we can locate each override target without
		// re-walking per override.
		const byId = new Map<string, { node: Node; parent: Node | undefined }>();
		walkNode(node, (n, p) => {
			byId.set(n.id, { node: n, parent: p });
		});
		for (const entry of overrides) {
			const sub = byId.get(entry.id);
			if (!sub) continue;
			dispatchOverride(sub.node, sub.parent, entry.overriddenFields);
		}
	};

	for (const root of ctx.roots) walk(root.document as Node, undefined, undefined, false);

	// Patch instanceCount on master findings now that all usages are counted.
	for (const { finding, masterCid } of pending) {
		const count = instanceCounts.get(masterCid!);
		if (count !== undefined) finding.instanceCount = count;
	}
}

export function figmaNodeLink(fileKey: string, nodeId: string): string {
	// Instance sub-node ids look like `I750:2577;94:11002` — URL form uses dashes
	// for every colon, so use a global replace, not just the first match.
	return `https://www.figma.com/design/${fileKey}/?node-id=${nodeId.replace(/:/g, '-')}`;
}

/**
 * Three-way categorization of findings for the report layout. Reflects where the fix lives:
 *
 * - `'component'` — issue lives in a component master subtree. Fixing it once propagates to every instance that uses the master. These findings carry an `instanceCount` so readers can prioritize by
 *   blast radius.
 * - `'override'` — issue lives in a per-instance override (one of the instance's `overrides[]` entries diverging from master). Fix is local to that one instance.
 * - `'other'` — everything else: findings on instance nodes the user placed directly (their own `componentProperties`, etc.), and on ordinary subtree nodes (FRAMEs, VECTORs) that aren't inside any
 *   component master.
 */
function categoryOf(f: Finding): 'component' | 'override' | 'other' {
	if (f.kind === 'master' && f.instanceCount !== undefined) return 'component';
	if (f.kind === 'override') return 'override';
	return 'other';
}

/** " (affects 23 instances)" suffix; empty unless `instanceCount` is meaningful (≥ 2). */
function instanceCountSuffix(f: Finding): string {
	if (f.instanceCount && f.instanceCount > 1) return ` (affects ${f.instanceCount} instances)`;
	return '';
}

/**
 * Render a `LintReport` as Markdown. Top-level structure mirrors the fix-priority order requested by the project owner:
 *
 * ## Component issues          — root causes in the design system
 *
 *     ### `<rule-id>` — N findings
 *       - …  (affects 23 instances)
 *       - …  (affects 5 instances)
 *
 * ## Instance override issues  — per-instance divergences from master
 *
 *     ### `<rule-id>` — N findings
 *       - …
 *
 * ## Other issues              — top-level subtree findings
 *
 *     ### `<rule-id>` — N findings
 *       - …
 *
 * Within `Component issues` a rule's findings are sorted by `instanceCount` desc — biggest blast radius first. The other two sections preserve insertion order. Empty sections are omitted entirely.
 */
export function renderReportMarkdown(report: LintReport): string {
	const { findings, stats } = report;
	const lines: string[] = [];
	lines.push(`# Figma design check`);
	lines.push('');
	lines.push(`**File:** \`${report.fileKey}\``);
	lines.push(`**Roots:** ${report.rootIds.map((id) => `\`${id}\``).join(', ')}`);
	lines.push(`**Nodes visited:** ${stats.nodesVisited}   **Rules run:** ${stats.rulesRun}   **Findings:** ${findings.length}`);
	if (report.suppressed.length) {
		lines.push(`**Suppressed rules:** ${report.suppressed.map((s) => `\`${s}\``).join(', ')}`);
	}
	lines.push('');

	if (findings.length === 0) {
		lines.push('All rules passed. The subtree is ready to implement.');
		lines.push('');
		return lines.join('\n');
	}

	const errors = findings.filter((f) => f.severity === 'error').length;
	const warns = findings.filter((f) => f.severity === 'warn').length;
	lines.push(`**Severity:** ${errors} error${errors === 1 ? '' : 's'}, ${warns} warning${warns === 1 ? '' : 's'}.`);
	lines.push('');

	// `pending-design-gap` findings are informational design-tracking
	// reminders, not actionable defects — keep them out of the priority
	// sections (Component / Override / Other) and render them in their own
	// trailing section at the very bottom of the report so the actionable
	// stuff stays at the top.
	const trailingRuleIds = new Set<string>(['pending-design-gap']);
	const trailing = findings.filter((f) => trailingRuleIds.has(f.ruleId));
	const mainFindings = findings.filter((f) => !trailingRuleIds.has(f.ruleId));

	const sections: Array<{ heading: string; findings: Finding[]; sortByInstanceCount: boolean }> = [
		{ heading: '## Component issues', findings: mainFindings.filter((f) => categoryOf(f) === 'component'), sortByInstanceCount: true },
		{ heading: '## Instance override issues', findings: mainFindings.filter((f) => categoryOf(f) === 'override'), sortByInstanceCount: false },
		{ heading: '## Other issues', findings: mainFindings.filter((f) => categoryOf(f) === 'other'), sortByInstanceCount: false },
	];

	for (const section of sections) {
		if (section.findings.length === 0) continue;
		lines.push(section.heading);
		lines.push('');
		const byRule = groupBy(section.findings, (f) => f.ruleId);
		for (const [ruleId, group] of byRule) {
			const rule = RULES.find((r) => r.id === ruleId);
			const sev = group.some((g) => g.severity === 'error') ? '❌' : '⚠️';
			lines.push(`### ${sev} \`${ruleId}\` — ${group.length} finding${group.length === 1 ? '' : 's'}`);
			if (rule) lines.push(`_${rule.description}_`);
			lines.push('');
			const ordered = section.sortByInstanceCount ? [...group].sort((a, b) => (b.instanceCount ?? 0) - (a.instanceCount ?? 0)) : group;
			for (const f of ordered) {
				// Each rule writes its own self-contained Markdown bullet
				// content into `message` (with inline `[label](url)` to the
				// offending node). The renderer just appends a count suffix
				// when the finding has reach > 1.
				lines.push(`- ${f.message}${instanceCountSuffix(f)}`);
			}
			lines.push('');
		}
	}

	if (trailing.length > 0) {
		lines.push('## Design gaps');
		lines.push('');
		const byRule = groupBy(trailing, (f) => f.ruleId);
		for (const [ruleId, group] of byRule) {
			const rule = RULES.find((r) => r.id === ruleId);
			lines.push(`### ⚠️ \`${ruleId}\` — ${group.length} finding${group.length === 1 ? '' : 's'}`);
			if (rule) lines.push(`_${rule.description}_`);
			lines.push('');
			for (const f of group) lines.push(`- ${f.message}${instanceCountSuffix(f)}`);
			lines.push('');
		}
	}
	return lines.join('\n');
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
