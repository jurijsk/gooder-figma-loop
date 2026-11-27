import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { cssIdentifierOf, isVisible } from './_shared.js';

/**
 * Flags `boundVariables` references whose variable resolves to a remote (library) collection whose source library is NOT linked to this Figma file. The binding still renders correctly — Figma keeps a
 * subscribed local copy of any library variable a node binds to — but the variable doesn't appear in the file's variable picker, so a designer can't browse to it or re-bind cleanly. That's a quality
 * issue worth surfacing, but not an error: nothing is broken yet.
 *
 * The rule reads `Collection.remote` + `Collection.library` (populated by the gooder-figma-loop plugin's library catalog pass via `figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync`). When
 * `remote === true && !library`, we emit a warning. Locally-defined collections never trip the rule.
 *
 * No-ops when `ctx.tokens` is undefined, same graceful-degradation pattern as `unknown-token-binding` — fresh checkouts where the plugin hasn't run yet stay quiet rather than tripping every binding.
 */
type RuleCtx = Parameters<NodeRule['visit']>[2]['ctx'];
type RuleEmit = Parameters<NodeRule['visit']>[2]['emit'];
type RuleNode = Parameters<NodeRule['visit']>[0];

interface AliasLike {
	type?: string;
	id?: string;
}

function aliasId(v: unknown): string | undefined {
	if (!v || typeof v !== 'object') return undefined;
	const a = v as AliasLike;
	if (a.type === 'VARIABLE_ALIAS' && typeof a.id === 'string') return a.id;
	return undefined;
}

function checkVariableId(ctx: RuleCtx, emit: RuleEmit, node: RuleNode, where: string, id: string, seen: Set<string>): void {
	const tokens = ctx.tokens;
	if (!tokens) return;
	const v = tokens.resolveVariable(id);
	if (!v) return;
	const collection = tokens.tokens.collections[v.collection];
	if (!collection?.remote) return;
	if (collection.library) return;
	const dedupKey = `${node.id}|${where}|${id}`;
	if (seen.has(dedupKey)) return;
	seen.add(dedupKey);
	const display = v.figmaName;
	emit({
		severity: 'warn',
		title: 'Variable from an unlinked library',
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` binds to \`${display}\` (\`${cssIdentifierOf(v)}\`), whose source library is not linked to this file. The binding still resolves at render time, but the variable picker can't reach it. Link the library in Figma → "Libraries…" so designers can browse / rebind.`,
	});
}

export const unlinkedLibraryVariableRule: NodeRule = {
	id: 'unlinked-library-variable',
	description: "A binding resolved to a remote variable, but the source library is not linked to this Figma file. Renders fine, but the variable picker can't reach it — link the library in Figma.",
	pinningFields: ['fills', 'strokes', 'inheritFillStyleId', 'inheritStrokeStyleId', 'inheritTextStyleId', 'effects', 'inheritEffectStyleId'],
	setup() {
		// Per-run dedup so the same (node, location, variable) doesn't surface
		// twice when the walker hits both the master and an override entry.
		return new Set<string>();
	},
	visit(node, _parent, { ctx, emit, state }) {
		if (!isVisible(node)) return;
		const seen = state as Set<string>;

		const bv = (node as { boundVariables?: Record<string, unknown> }).boundVariables;
		if (bv) {
			for (const [key, value] of Object.entries(bv)) {
				const id = aliasId(value);
				if (id) checkVariableId(ctx, emit, node, `\`boundVariables.${key}\``, id, seen);
			}
		}

		const fills = (node as { fills?: unknown[] }).fills;
		if (Array.isArray(fills)) {
			fills.forEach((paint, i) => {
				const bvOnPaint = (paint as { boundVariables?: Record<string, unknown> }).boundVariables;
				if (!bvOnPaint) return;
				for (const [key, value] of Object.entries(bvOnPaint)) {
					const id = aliasId(value);
					if (id) checkVariableId(ctx, emit, node, `\`fills[${i}].boundVariables.${key}\``, id, seen);
				}
			});
		}

		const strokes = (node as { strokes?: unknown[] }).strokes;
		if (Array.isArray(strokes)) {
			strokes.forEach((paint, i) => {
				const bvOnPaint = (paint as { boundVariables?: Record<string, unknown> }).boundVariables;
				if (!bvOnPaint) return;
				for (const [key, value] of Object.entries(bvOnPaint)) {
					const id = aliasId(value);
					if (id) checkVariableId(ctx, emit, node, `\`strokes[${i}].boundVariables.${key}\``, id, seen);
				}
			});
		}
	},
};
