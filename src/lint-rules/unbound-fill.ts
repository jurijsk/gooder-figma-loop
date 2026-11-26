import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { colorSuggestion, isUnboundSolid, isVisible, paintHex } from './_shared.js';

export const unboundFillRule: NodeRule = {
	id: 'unbound-fill',
	description: 'SOLID fills must be bound to a variable or a paint style.',
	// `fills` and `inheritFillStyleId` are the two `Overrides.overriddenFields`
	// keys that mean a fill changed locally on this instance — when either
	// appears, re-run the rule on the override-side node to catch override
	// values that are themselves unbound.
	pinningFields: ['fills', 'inheritFillStyleId'],
	visit(node, _parent, { ctx, emit }) {
		if (!isVisible(node)) return;
		const fills = (node as { fills?: unknown }).fills;
		if (!Array.isArray(fills) || fills.length === 0) return;
		const styleRef = (node as { styles?: Record<string, string> }).styles?.fill;
		for (const paint of fills) {
			if (isUnboundSolid(paint, styleRef)) {
				const hex = paintHex(paint);
				emit({
					severity: 'warn',
					title: 'Fill color not bound',
					nodeId: node.id,
					nodeName: node.name,
					nodeType: node.type,
					message: `Fill on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` is a raw color (${hex}), not bound to a variable or paint style. Bind it.${colorSuggestion(ctx.tokens, ctx.palette, hex)}`,
				});
			}
		}
	},
};
