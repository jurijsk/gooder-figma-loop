import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { isVisible, isVisiblePaint } from './_shared.js';

/**
 * Flags a node whose `boundVariables` reference a design-time variable (a Figma variable whose source name ends with `| tech` — see `TokenIndex.isDesignTime`). Counterpart to `design-time-style`.
 *
 * Why a separate rule from `design-time-style`:
 *
 * - `design-time-style` keys off the literal `node.styles[].name` returned by the REST API, which keeps the `| tech` suffix verbatim.
 * - For variables the suffix lives on `Variable.figmaName` (the verbatim Figma source name; `Variable.name` is snake-cased and mangles the suffix into `___tech`). The check is centralized in
 *   `TokenIndex.isDesignTime`; this rule is just the iteration over a node's variable bindings.
 *
 * No-ops when `ctx.tokens` is undefined — without the JSON registry there's no way to resolve a variable id to its source name.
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
	if (!tokens || !tokens.isDesignTime(id)) return;
	const v = tokens.resolveVariable(id);
	const display = v?.figmaName ?? v?.name ?? id;
	const dedupKey = `${node.id}|${where}|${id}`;
	if (seen.has(dedupKey)) return;
	seen.add(dedupKey);
	emit({
		severity: 'error',
		title: 'Design-time variable on shipped layer',
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` binds to design-time variable \`${display}\`. Replace it with a shipped variable before merging.`,
	});
}

export const designTimeVariableRule: NodeRule = {
	id: 'design-time-variable',
	description: 'Design-time variables (Figma name ending with `| tech`) must not remain on shipped layers (counterpart to `design-time-style` for variables).',
	pinningFields: ['fills', 'strokes', 'inheritFillStyleId', 'inheritStrokeStyleId', 'inheritTextStyleId', 'effects', 'inheritEffectStyleId'],
	setup() {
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
				if (!isVisiblePaint(paint)) return;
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
				if (!isVisiblePaint(paint)) return;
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
