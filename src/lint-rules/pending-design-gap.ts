import type { NodeRule } from '../lint.js';
import { figmaNodeLink, isTbdLayer } from '../lint.js';

/**
 * Surfaces a warning for every `[tbd]`-marked layer — the designer's signal that the subtree is still being decided. **`[tbd]` is a lint-only signal**: planners and implementers walk through `[tbd]`
 * subtrees normally (translate as any other design); this rule just keeps the gap visible across reviews by counting markers in lint output. Distinct from `[ignore]`, which is a black box for both
 * lint AND code.
 *
 * The walker special-cases `[tbd]`: it dispatches _only_ this rule on the marker node and suppresses every other lint rule on the marker and its subtree (so designer-WIP content doesn't generate
 * noise). That's why this rule's `visit` only inspects the node's own name — the subtree never reaches us, and we never need to peek inside.
 */
export const pendingDesignGapRule: NodeRule = {
	id: 'pending-design-gap',
	description:
		'`[tbd]` layers mark unfinished design — content is pending designer input. Surfaced so the count stays visible until the gap is filled. Lint-only: code implementations walk through `[tbd]` transparently.',
	visit(node, _parent, { ctx, emit }) {
		if (!isTbdLayer(node.name)) return;
		emit({
			severity: 'warn',
			title: 'Pending design gap',
			nodeId: node.id,
			nodeName: node.name,
			nodeType: node.type,
			message: `[${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` is flagged \`[tbd]\` — design gap. Other lint rules are suppressed in this subtree until the designer fills it in. Code translates the subtree normally.`,
		});
	},
};
