import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';

/**
 * Variables whose Figma source name starts with a literal `--`. This was briefly a base-token marker (intended to emit as `----<name>` in CSS), but the four-dash prefix doesn't survive browser
 * DevTools and the convention was retired in favor of `base_<name>`. Designers may still type `--<name>` out of habit; this rule catches that so the file gets cleaned up before the toolchain has to
 * interpret the name.
 *
 * Separate from `kebab-named-variable` because the right fix isn't "replace `-` with `_`" — it's "drop the prefix entirely, or rebrand as `base_<name>` if a base was intended." A generic kebab
 * message would suggest `__<name>`, which is worse than the original.
 *
 * Remote (library) variables are skipped — fix lives in the source file.
 */
export const dashPrefixVariableRule: NodeRule = {
	id: 'dash-prefix-variable',
	description: 'Figma variable names starting with `--` use a retired convention. Rename to `base_<name>` (for base tokens) or plain `<name>` (for semantic tokens).',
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
			const source = v.figmaName.trim();
			if (!source.startsWith('--')) continue;
			const tail = source.replace(/^-+/, '');
			emit({
				severity: 'warn',
				title: 'Retired `--` prefix on Figma variable',
				nodeId: node.id,
				nodeName: source,
				nodeType: 'VARIABLE',
				message: `Variable \`${source}\` (\`${id}\`) starts with \`--\`, which is a retired Figma-naming convention (it used to mark a base token and emit as \`----${tail}\` in CSS). Rename in Figma to \`base_${tail}\` if a base token was intended, or to plain \`${tail}\` for a semantic token. (Detected on the linted subtree's [first root](${figmaNodeLink(ctx.fileKey, node.id)}).)`,
			});
		}
	},
};
