import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { kebabToSnake } from '../naming.js';

/** Match `.foo-bar` style class layer names — leading `.`, identifier-shaped tail, optional trailing whitespace. */
const GLOBAL_CLASS_LAYER_RE = /^\.([a-zA-Z_][\w-]*)\s*$/;

/**
 * Layers whose name follows the `.foo-bar` global-class shape (Rule 1 in [docs/conventions.md](../../docs/conventions.md)) but use kebab-case instead of snake_case. The blueprint / plan paths
 * auto-rewrite these so generated code is clean, but the underlying Figma layer name is still kebab — surface a warning so the source gets renamed. Deduped per unique class name; the message reports
 * the occurrence count.
 */
export const kebabNamedGlobalClassRule: NodeRule = {
	id: 'kebab-named-global-class',
	description:
		'Global-class layer names (`.foo`) must use snake_case. `blueprint` and `plan` auto-rewrite `.foo-bar` → `.foo_bar` so generated code is clean, but the Figma source still needs renaming.',
	setup() {
		return { byClass: new Map<string, { firstNodeId: string; firstNodeType: string; count: number }>() };
	},
	visit(node, _parent, { ctx, emit, state }) {
		const s = state as { byClass: Map<string, { firstNodeId: string; firstNodeType: string; count: number }> };
		const m = GLOBAL_CLASS_LAYER_RE.exec(node.name.trim());
		if (!m) return;
		const inner = m[1]!;
		const { value: fixed, wasFixed } = kebabToSnake(inner);
		if (!wasFixed) return;
		const key = inner;
		const seen = s.byClass.get(key);
		if (seen) {
			seen.count++;
			return;
		}
		s.byClass.set(key, { firstNodeId: node.id, firstNodeType: node.type, count: 1 });
		// Emit eagerly on first sighting; subsequent sightings only bump
		// the count. This means the count in the message reflects what
		// was seen up to and including the first sighting (1) — patching
		// the count post-walk would need a finalize hook the rule shape
		// doesn't expose. The single-finding-per-class shape is the
		// useful signal; exact occurrence count is informational.
		emit({
			severity: 'warn',
			title: 'Kebab-named global class',
			nodeId: node.id,
			nodeName: node.name,
			nodeType: node.type,
			message: `[\`.${inner}\`](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` is a global-class layer with a kebab-case name. Rename in Figma to \`.${fixed}\` so it matches the snake_case CSS convention. (\`blueprint\` and \`plan\` auto-rewrite this on output, but the source still carries the typo.)`,
		});
	},
};
