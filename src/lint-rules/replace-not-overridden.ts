import type { Node } from '@figma/rest-api-spec';
import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { canonicalStyleId, isVisible, isVisiblePaint } from './_shared.js';

/**
 * Flags ANY binding whose target variable / style is marked `[replace]` (Figma source name begins with `[replace]`). Counterpart to `design-time-variable` / `design-time-style`: those forbid `| tech`
 * markers everywhere; `[replace]` is _expected_ on a master (the loud placeholder signaling "consumer, commit this") and _required to be overridden_ at every concrete usage of that master.
 *
 * "Any binding" means it spans the full bindable surface — not just fills. A `[replace]` marker can be applied to:
 *
 * - Paint / text / effect / grid styles via `node.styles.<slot>`
 * - Top-level boundVariables (cornerRadius, opacity, minHeight, paddingLeft, itemSpacing, characters / text content, …)
 * - Per-paint variable bindings on `fills[i]` / `strokes[i]`
 * - Per-effect variable bindings on `effects[i]` (shadow color, etc.)
 *
 * Per-instance precision: the walker silences the rule on master ink (via `isMasterContent`) and dispatches it on each INSTANCE node. For each visited INSTANCE, the rule walks the _rendered_ subtree
 * (Figma's REST API applies that instance's overrides, so each rendered descendant carries the effective binding for THIS specific usage). A leak on rendered child means the consumer didn't override
 * here.
 *
 * The walk stops at nested INSTANCE boundaries — those have their own dispatch via the main walker, so checking their children would double-count. The check itself runs on the rendered position, so
 * the Figma deep link points exactly at the leaking node.
 *
 * Defers to `design-time-{variable,style}`: when a name carries both prefixes (`[replace] | tech`), the design-time rule wins and this rule stays silent for that id, so the message isn't doubled.
 */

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

type RuleCtx = Parameters<NodeRule['visit']>[2]['ctx'];
type RuleEmit = Parameters<NodeRule['visit']>[2]['emit'];
type RuleNode = Parameters<NodeRule['visit']>[0];

function emitVariableFinding(ctx: RuleCtx, emit: RuleEmit, node: RuleNode, where: string, id: string) {
	const v = ctx.tokens?.resolveVariable(id);
	const display = v?.figmaName ?? v?.name ?? id;
	emit({
		severity: 'error',
		title: 'Replace marker not overridden',
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` binds to \`${display}\` — a \`[replace]\` placeholder. The binding must be overridden at this concrete usage.`,
	});
}

function emitStyleFinding(ctx: RuleCtx, emit: RuleEmit, node: RuleNode, where: string, id: string) {
	const s = ctx.tokens?.resolveStyle(id);
	const display = s?.name ?? id;
	emit({
		severity: 'error',
		title: 'Replace marker not overridden',
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` uses style \`${display}\` — a \`[replace]\` placeholder. The binding must be overridden at this concrete usage.`,
	});
}

/** Walk the rendered subtree of an INSTANCE — visit the instance node itself, then every rendered descendant, stopping at nested INSTANCE boundaries (each has its own dispatch via the main walker). */
function walkRenderedSubtree(start: Node, visit: (n: Node) => void): void {
	visit(start);
	const stack: Node[] = [...((start as { children?: Node[] }).children ?? [])];
	while (stack.length > 0) {
		const n = stack.pop()!;
		visit(n);
		if (n.type === 'INSTANCE') continue;
		const children = (n as { children?: Node[] }).children;
		if (children) stack.push(...children);
	}
}

export const replaceNotOverriddenRule: NodeRule = {
	id: 'replace-not-overridden',
	description:
		'`[replace]`-marked variables / styles are placeholders the master uses to communicate "consumer, commit a real value here" — for any bindable property (fill, stroke, text content, corner radius, padding, effect color, etc.). A binding still resolving to a `[replace]` marker outside a master subtree means the consumer forgot to override.',
	pinningFields: ['fills', 'strokes', 'effects', 'inheritFillStyleId', 'inheritStrokeStyleId', 'inheritTextStyleId', 'inheritEffectStyleId'],
	visit(node, _parent, { ctx, isMasterContent, emit }) {
		if (isMasterContent) return; // master placeholders are expected; only fire at concrete usages
		if (!isVisible(node)) return;
		const tokens = ctx.tokens;
		if (!tokens) return;

		const checkOne = (target: Node) => {
			// Helper: emit only when id resolves to a [replace] marker AND
			// is not also `| tech` (design-time rule wins for double-marked names).
			const checkVariable = (where: string, id: string) => {
				if (!tokens.isReplaceMarker(id) || tokens.isDesignTime(id)) return;
				emitVariableFinding(ctx, emit, target, where, id);
			};
			const checkStyle = (where: string, id: string) => {
				if (!tokens.isReplaceMarker(id) || tokens.isDesignTime(id)) return;
				emitStyleFinding(ctx, emit, target, where, id);
			};

			// 1. Direct style references on the node (`styles.fill`, `.stroke`, `.text`, …).
			const styles = (target as { styles?: Record<string, string> }).styles;
			if (styles) {
				for (const [key, raw] of Object.entries(styles)) {
					if (typeof raw !== 'string') continue;
					const id = canonicalStyleId(raw, ctx.styles);
					checkStyle(`\`styles.${key}\``, id);
				}
			}

			// 2. Top-level `boundVariables` on the node.
			const bv = (target as { boundVariables?: Record<string, unknown> }).boundVariables;
			if (bv) {
				for (const [key, value] of Object.entries(bv)) {
					const id = aliasId(value);
					if (id) checkVariable(`\`boundVariables.${key}\``, id);
				}
			}

			// 3. Per-paint variable bindings on fills / strokes (skip invisible paints).
			const fills = (target as { fills?: unknown[] }).fills;
			if (Array.isArray(fills)) {
				fills.forEach((paint, i) => {
					if (!isVisiblePaint(paint)) return;
					const bvOnPaint = (paint as { boundVariables?: Record<string, unknown> }).boundVariables;
					if (!bvOnPaint) return;
					for (const [key, value] of Object.entries(bvOnPaint)) {
						const id = aliasId(value);
						if (id) checkVariable(`\`fills[${i}].boundVariables.${key}\``, id);
					}
				});
			}

			const strokes = (target as { strokes?: unknown[] }).strokes;
			if (Array.isArray(strokes)) {
				strokes.forEach((paint, i) => {
					if (!isVisiblePaint(paint)) return;
					const bvOnPaint = (paint as { boundVariables?: Record<string, unknown> }).boundVariables;
					if (!bvOnPaint) return;
					for (const [key, value] of Object.entries(bvOnPaint)) {
						const id = aliasId(value);
						if (id) checkVariable(`\`strokes[${i}].boundVariables.${key}\``, id);
					}
				});
			}

			// 4. Per-effect variable bindings (shadow colors, blur radii, etc.).
			//    Effects use the same `visible` convention as paints.
			const effects = (target as { effects?: unknown[] }).effects;
			if (Array.isArray(effects)) {
				effects.forEach((effect, i) => {
					if (!isVisiblePaint(effect)) return;
					const bvOnEffect = (effect as { boundVariables?: Record<string, unknown> }).boundVariables;
					if (!bvOnEffect) return;
					for (const [key, value] of Object.entries(bvOnEffect)) {
						const id = aliasId(value);
						if (id) checkVariable(`\`effects[${i}].boundVariables.${key}\``, id);
					}
				});
			}
		};

		// For an INSTANCE, walk the rendered subtree (REST has applied this
		// instance's overrides, so each rendered descendant carries the
		// effective binding for THIS specific usage). Stop at nested
		// instance boundaries — they get their own dispatch.
		if (node.type === 'INSTANCE') {
			walkRenderedSubtree(node, checkOne);
			return;
		}

		// Non-instance node at user level: just check this node.
		checkOne(node);
	},
};
