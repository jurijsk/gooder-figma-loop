import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { canonicalStyleId, isVisible } from './_shared.js';

/**
 * Flags any `boundVariables` / `styles.*` reference whose ID is missing from the project's deterministic token registry (figma_dump.json, loaded as a `TokenIndex` on `ctx.tokens`).
 *
 * This is the deterministic counterpart to `unbound-fill` / `unbound-text-style`: those check that _something_ is bound; this checks that what's bound actually exists in the token system. It catches:
 *
 * - Paint/text/effect/grid style references to deleted styles
 * - Variable aliases to renamed/deleted variables
 *
 * The rule is a graceful no-op when `ctx.tokens` is undefined (e.g. a fresh checkout that hasn't run the gooder-figma-loop plugin yet) — the deterministic check just isn't available, and we fall back to
 * whatever other rules can say.
 *
 * Style ids are normalized via `canonicalStyleId` before lookup: REST returns local refs in `<page>:<node>` form while the registry keys by `S:<hash>`, and the file-level styles map carried in
 * `ctx.styles` is the bridge.
 */

type RuleCtx = Parameters<NodeRule['visit']>[2]['ctx'];
type RuleEmit = Parameters<NodeRule['visit']>[2]['emit'];
type RuleNode = Parameters<NodeRule['visit']>[0];

function emitVariableFinding(ctx: RuleCtx, emit: RuleEmit, node: RuleNode, where: string, id: string) {
	const dangling = ctx.tokens?.isUnresolved(id) ?? false;
	const title = dangling ? 'Dangling variable binding' : 'Unknown variable binding';
	const detail = dangling
		? // The id is in figma_dump.json's `_unresolved` block — the plugin saw the binding
			// but `getVariableByIdAsync` returned null, i.e. the source variable was deleted from
			// its library after this file bound to it. The fix is in Figma, not the plugin.
			`refers to a variable that was deleted from its source library. Open the node in Figma and rebind it to a live variable.`
		: // The id is nowhere in the JSON — usually means the plugin's data is stale and the
			// variable exists but hasn't been picked up yet, or the binding is invalid.
			`is not present in figma_dump.json. Re-run the gooder-figma-loop plugin (it now picks up library variables that any node binds to) or fix the binding in Figma.`;
	emit({
		severity: 'error',
		title,
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` references variable \`${id}\`, which ${detail}`,
	});
}

function emitStyleFinding(ctx: RuleCtx, emit: RuleEmit, node: RuleNode, where: string, id: string) {
	const dangling = ctx.tokens?.isUnresolved(id) ?? false;
	const title = dangling ? 'Dangling style binding' : 'Unknown style binding';
	const detail = dangling
		? `refers to a style that was deleted from its source library. Open the node in Figma and rebind it to a live style.`
		: `is not present in figma_dump.json. Re-run the gooder-figma-loop plugin or fix the binding in Figma.`;
	emit({
		severity: 'error',
		title,
		nodeId: node.id,
		nodeName: node.name,
		nodeType: node.type,
		message: `${where} on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` references style \`${id}\`, which ${detail}`,
	});
}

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

export const unknownTokenBindingRule: NodeRule = {
	id: 'unknown-token-binding',
	description: '`boundVariables` / `styles.*` references must resolve in figma_dump.json. Catches drift after a variable or style is renamed/deleted in Figma.',
	pinningFields: ['fills', 'strokes', 'inheritFillStyleId', 'inheritStrokeStyleId', 'inheritTextStyleId', 'effects', 'inheritEffectStyleId'],
	visit(node, _parent, { ctx, emit }) {
		const tokens = ctx.tokens;
		if (!tokens) return;
		if (!isVisible(node)) return;

		// 1. Direct style references on the node (`styles.fill`, `.stroke`, `.text`, …).
		const styles = (node as { styles?: Record<string, string> }).styles;
		if (styles) {
			for (const [key, raw] of Object.entries(styles)) {
				if (typeof raw !== 'string') continue;
				const id = canonicalStyleId(raw, ctx.styles);
				if (!tokens.hasStyle(id)) emitStyleFinding(ctx, emit, node, `\`styles.${key}\``, id);
			}
		}

		// 2. Top-level `boundVariables` on the node — used for nodes whose
		// own properties (e.g. cornerRadius, opacity, characters) bind to
		// a variable directly rather than through a fill/stroke.
		const bv = (node as { boundVariables?: Record<string, unknown> }).boundVariables;
		if (bv) {
			for (const [key, value] of Object.entries(bv)) {
				const id = aliasId(value);
				if (id && !tokens.hasVariable(id)) emitVariableFinding(ctx, emit, node, `\`boundVariables.${key}\``, id);
			}
		}

		// 3. Per-paint variable bindings on fills/strokes (where most colour
		// bindings live). Each fill is `{type, color, boundVariables: {color: alias}, …}`.
		const fills = (node as { fills?: unknown[] }).fills;
		if (Array.isArray(fills)) {
			fills.forEach((paint, i) => {
				const bvOnPaint = (paint as { boundVariables?: Record<string, unknown> }).boundVariables;
				if (!bvOnPaint) return;
				for (const [key, value] of Object.entries(bvOnPaint)) {
					const id = aliasId(value);
					if (id && !tokens.hasVariable(id)) emitVariableFinding(ctx, emit, node, `\`fills[${i}].boundVariables.${key}\``, id);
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
					if (id && !tokens.hasVariable(id)) emitVariableFinding(ctx, emit, node, `\`strokes[${i}].boundVariables.${key}\``, id);
				}
			});
		}
	},
};
