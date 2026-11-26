import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { colorSuggestion, isUnboundSolid, isVisible, paintHex } from './_shared.js';

export const unboundStrokeRule: NodeRule = {
	id: 'unbound-stroke',
	description: 'SOLID strokes must be bound to a variable or a paint style.',
	pinningFields: ['strokes', 'inheritStrokeStyleId'],
	visit(node, _parent, { ctx, emit }) {
		if (!isVisible(node)) return;
		const strokes = (node as { strokes?: unknown }).strokes;
		if (!Array.isArray(strokes) || strokes.length === 0) return;
		const styleRef = (node as { styles?: Record<string, string> }).styles?.stroke;
		for (const paint of strokes) {
			if (isUnboundSolid(paint, styleRef)) {
				const hex = paintHex(paint);
				emit({
					severity: 'warn',
					title: 'Stroke color not bound',
					nodeId: node.id,
					nodeName: node.name,
					nodeType: node.type,
					message: `Stroke on [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` is a raw color (${hex}), not bound to a variable or paint style. Bind it.${colorSuggestion(ctx.tokens, ctx.palette, hex)}`,
				});
			}
		}
	},
};
