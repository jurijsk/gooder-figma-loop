import type { InstanceNode } from '@figma/rest-api-spec';
import type { NodeRule } from '../lint.js';
import { figmaNodeLink, isRuleSuppressedForInstance } from '../lint.js';
import { autoLayoutMode, isVisible } from './_shared.js';

const RULE_ID = 'auto-layout-child-sizing';

/**
 * Phrase what's wrong on each axis in plain English. Returns `{ phrase, correction }` where `phrase` slots into `[name] {phrase}.` and `correction` is a sentence like `switch to \`hug``or`switch to
 * `fill` and `hug``. The corrective Figma values (`fill`, `hug`) are rendered as code spans so they look like the literal toggles in Figma's sidebar.
 */
function describeViolation(h: string | undefined, v: string | undefined): { phrase: string; correction: string } {
	const issues: string[] = [];
	const corrections: string[] = [];
	if (h === 'FIXED') {
		issues.push('a fixed width');
		corrections.push('`fill`');
	} else if (h === 'HUG') {
		issues.push('width hugged to content');
		corrections.push('`fill`');
	}
	if (v === 'FIXED') {
		issues.push('a fixed height');
		corrections.push('`hug`');
	} else if (v === 'FILL') {
		issues.push('a height that fills the parent');
		corrections.push('`hug`');
	}
	return {
		phrase: issues.length ? `has ${issues.join(' and ')}` : `has unexpected sizing (got H:${h ?? '?'} V:${v ?? '?'})`,
		correction: corrections.length ? `switch to ${corrections.join(' and ')}` : 'switch to `fill` and `hug`',
	};
}

export const autoLayoutChildSizingRule: NodeRule = {
	id: RULE_ID,
	description:
		'Inside a vertical auto-layout parent, non-floating children should fill horizontal and hug vertical. (Horizontal-flow parents are not checked — the right sizing for siblings sitting side-by-side depends on whether the child is an icon, text, button, etc., so we leave it to the designer.) Per-component opt-out: add `[-auto-layout-child-sizing:<component-or-set-name>]` to the component (or component-set) description if the sizing is intentional for that component.',
	// When an override changes one of these on a virtualized child, the
	// effective sizing differs from master and must be re-checked. NOTE
	// (TODO): if a parent INSTANCE's `layoutMode` is itself overridden,
	// every direct child of that parent should be re-evaluated against the
	// new mode — the walker doesn't yet propagate parent-side overrides
	// down to children. Acceptable gap for now: parent-mode overrides are
	// rare in practice. Revisit if this rule starts under-reporting.
	pinningFields: ['layoutSizingHorizontal', 'layoutSizingVertical', 'layoutPositioning'],
	visit(node, parent, { ctx, emit }) {
		if (!isVisible(node)) return;
		if (!parent) return;
		// Only vertical-flow parents have a single right answer (H:FILL V:HUG).
		// Horizontal-flow children's correct sizing is context-dependent —
		// flagging them produces too many false positives.
		if (autoLayoutMode(parent) !== 'VERTICAL') return;
		// Floating children are positioned absolutely and opt out of auto-layout flow.
		const positioning = (node as { layoutPositioning?: string }).layoutPositioning;
		if (positioning === 'ABSOLUTE') return;
		const h = (node as { layoutSizingHorizontal?: string }).layoutSizingHorizontal;
		const v = (node as { layoutSizingVertical?: string }).layoutSizingVertical;
		// `layoutSizing*` is only populated on direct auto-layout children. If both
		// are missing, this node isn't actually subject to auto-layout sizing
		// (e.g. a vector inside a non-auto-layout group nested under auto-layout).
		if (h === undefined && v === undefined) return;
		if (h === 'FILL' && v === 'HUG') return;
		// Per-component opt-out. Designer says "this component's sizing is
		// intentional in its consumer layouts" by tagging the master/set
		// description with `[-auto-layout-child-sizing:<name>]`.
		if (isRuleSuppressedForInstance(node, RULE_ID, ctx)) return;

		const { phrase, correction } = describeViolation(h, v);
		const nodeLink = `[${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\``;

		// Build the opt-out hint when the violator is an INSTANCE we know
		// the master of — link to the component (or set, when there is one)
		// because that's where the description tag goes. For non-INSTANCE
		// violators the hint is omitted; just describe the issue and the fix.
		let optOutHint = '';
		if (node.type === 'INSTANCE') {
			const componentId = (node as InstanceNode).componentId;
			const cm = componentId ? ctx.components[componentId] : undefined;
			if (cm) {
				const setId = cm.componentSetId;
				const set = setId ? ctx.componentSets[setId] : undefined;
				const tagTarget = set?.name ?? cm.name;
				const linkId = setId ?? componentId;
				const linkLabel = set ? 'component set' : 'component';
				optOutHint = `, or add \`[-${RULE_ID}:${tagTarget}]\` to the [${linkLabel}](${figmaNodeLink(ctx.fileKey, linkId!)}) description to opt out (if the sizing is intentional)`;
			}
		}

		// `correction` already starts with `switch to …` (lower-case, since
		// it's intended to slot mid-sentence). At the start of a new sentence
		// it gets capitalized.
		const sentenceCorrection = correction.charAt(0).toUpperCase() + correction.slice(1);
		emit({
			severity: 'warn',
			title: 'Auto-layout sizing not fill/hug',
			nodeId: node.id,
			nodeName: node.name,
			nodeType: node.type,
			// Skip the `${node.type}` prefix — for this rule the issue is
			// universally about a child's sizing inside a vertical parent,
			// regardless of whether the child is an INSTANCE, FRAME, GROUP,
			// etc. The layer name in the link is enough; the type doesn't
			// disambiguate anything useful.
			message: `${nodeLink} ${phrase}. ${sentenceCorrection}${optOutHint}.`,
		});
	},
};
