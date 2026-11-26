import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { canonicalStyleId, isVisible } from './_shared.js';

/**
 * Flags a node that uses a paint / text style marked as design-time (the `| tech` Figma-name suffix — see `TokenIndex.isDesignTime`).
 *
 * Design-time styles exist to communicate intent in Figma; they must not land on shipped layers. This rule's variable counterpart is `design-time-variable`.
 */
export const designTimeStyleRule: NodeRule = {
	id: 'design-time-style',
	description: 'Design-time styles (Figma name ending with `| tech`) must not remain on shipped layers.',
	// Style refs (`inherit*StyleId`) are the override keys that switch which
	// style the node points at — when an override changes any of them, recheck
	// in case the new ref happens to be a design-time style.
	pinningFields: ['inheritFillStyleId', 'inheritStrokeStyleId', 'inheritTextStyleId'],
	visit(node, _parent, { ctx, emit }) {
		if (!isVisible(node)) return;
		const styles = (node as { styles?: Record<string, string> }).styles;
		if (!styles) return;
		// `canonicalStyleId` normalizes REST's `<page>:<node>` form to the
		// `S:<hash>` keys the TokenIndex uses. Falls back to the in-response
		// `ctx.styles` map (which is keyed by REST's own form) for the display
		// name when the JSON registry isn't loaded.
		for (const [slot, rawId] of Object.entries(styles)) {
			const id = canonicalStyleId(rawId, ctx.styles);
			const fromTokens = ctx.tokens?.isDesignTime(id) ?? false;
			const meta = ctx.styles[rawId] ?? ctx.styles[rawId.replace(/,$/, '')];
			const fromResponse = meta ? /\|\s*tech\s*$/i.test(meta.name) : false;
			if (!fromTokens && !fromResponse) continue;
			const displayName = ctx.tokens?.resolveStyle(id)?.name ?? meta?.name ?? id;
			emit({
				severity: 'error',
				title: 'Design-time style on shipped layer',
				nodeId: node.id,
				nodeName: node.name,
				nodeType: node.type,
				message: `[${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` uses design-time style \`${displayName}\` on its ${slot}. Replace it with a shipped style before merging.`,
			});
		}
	},
};
