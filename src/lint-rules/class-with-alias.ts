import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { isClassFigmaName, toClassName } from '../naming.js';

/**
 * Class-flavored variables (`class_foo` in Figma) promote to a `.foo` CSS class — they carry a literal hex for Figma's canvas preview, but the production CSS class is defined in
 * `design_tokens_overrides.css`. Aliasing a class-flavored variable to another variable doesn't fit that model: there's no `var()` reference for the class side, so the alias can't resolve in CSS, and
 * the binding semantic ("this is the class X") collides with "this variable equals X." Almost always a designer mistake — the intent was either a regular semantic alias (then drop the `class_`
 * prefix) or a literal hex (then unalias).
 *
 * Walks the local-variables registry once per lint run on the first root visit. Remote variables are skipped (fix lives in the source library).
 */
export const classWithAliasRule: NodeRule = {
	id: 'class-with-alias',
	description: 'A `class_`-prefixed variable should hold a literal hex value (Figma canvas preview only); aliasing it to another variable conflicts with its "promote to a CSS class" semantic.',
	setup() {
		return { emitted: false };
	},
	visit(node, parent, { ctx, emit, state }) {
		const s = state as { emitted: boolean };
		if (s.emitted) return;
		if (parent !== undefined) return;
		s.emitted = true;
		if (!ctx.tokens) return;

		for (const [id, v] of Object.entries(ctx.tokens.tokens.variables)) {
			if (v.remote) continue;
			if (!isClassFigmaName(v.figmaName)) continue;
			const hasAlias = Object.values(v.valuesByMode).some((val) => val !== null && typeof val === 'object' && 'alias' in val);
			if (!hasAlias) continue;
			emit({
				severity: 'warn',
				title: 'Class-flavored variable is aliased',
				nodeId: node.id,
				nodeName: v.figmaName,
				nodeType: 'VARIABLE',
				message: `Variable \`${v.figmaName}\` (\`${id}\`) is class-flavored — it should hold a literal hex for Figma's canvas preview and promote to the \`.${toClassName(v)}\` CSS class. It currently aliases another variable, which doesn't fit that model. Either drop the \`class_\` prefix (if you meant a regular semantic alias) or replace the alias with a literal color. (Detected on the linted subtree's [first root](${figmaNodeLink(ctx.fileKey, node.id)}).)`,
			});
		}
	},
};
