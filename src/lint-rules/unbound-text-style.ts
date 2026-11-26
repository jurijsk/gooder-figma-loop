import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { isVisible } from './_shared.js';

/**
 * Maximum number of candidate text-style names listed inline before the suggestion truncates with a `… (N total)` tail. Eight keeps short registries fully visible without overwhelming a one-line lint
 * message for projects with many typography variants.
 */
const MAX_LISTED_TEXT_STYLES = 8;

export const unboundTextStyleRule: NodeRule = {
	id: 'unbound-text-style',
	description: 'TEXT nodes must use a text style (no ad-hoc typography).',
	pinningFields: ['inheritTextStyleId'],
	visit(node, _parent, { ctx, emit }) {
		if (node.type !== 'TEXT' || !isVisible(node)) return;
		const styleRef = (node as { styles?: Record<string, string> }).styles?.text;
		if (styleRef) return;
		const candidates = ctx.tokens?.listTextStyles() ?? [];
		const available = formatAvailableTextStyles(candidates);
		emit({
			severity: 'warn',
			title: 'Text style not bound',
			nodeId: node.id,
			nodeName: node.name,
			nodeType: node.type,
			message: `Text [${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` has no typography style. Bind it to a text style.${available}`,
		});
	},
};

function formatAvailableTextStyles(styles: { name: string }[]): string {
	if (styles.length === 0) return '';
	const head = styles.slice(0, MAX_LISTED_TEXT_STYLES).map((s) => `\`${s.name}\``);
	const tail = styles.length > MAX_LISTED_TEXT_STYLES ? `, … (${styles.length} total)` : '';
	return ` Available: ${head.join(', ')}${tail}.`;
}
