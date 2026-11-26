import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { kebabToSnake } from '../naming.js';
import { cssIdentifierOf } from './_shared.js';

/**
 * Strip the conventional Figma source-name `base_` prefix WITHOUT snake-casing, so the bare tail can be inspected for stray `-` characters. Mirrors the plugin's `rawBareFigmaName` — kept here as a
 * small local copy because the plugin lives in a separate compile unit and isn't importable from the Node-side lint rules.
 */
function rawBareFigmaName(figmaName: string): string {
	const t = figmaName.trim();
	if (t.startsWith('base_')) return t.slice('base_'.length);
	return t;
}

/**
 * Variables whose Figma source name carries a `-` after stripping the `base_` prefix. The plugin auto-snakes the bare name on emission (so `floating-panel-bg` becomes `--floating_panel_bg` in CSS),
 * but the underlying Figma name is still kebab — designers see one form in Figma, code sees another. This rule walks the local-variables registry once per lint run (on the first root visit) and emits
 * one warning per offender so the source name can be cleaned up upstream.
 *
 * Remote (library) variables are skipped — their source name lives in another file and renaming requires opening that file. Lint focuses on what the user can fix from the file they're currently
 * linting.
 */
export const kebabNamedVariableRule: NodeRule = {
	id: 'kebab-named-variable',
	description: 'Variable Figma source names must use snake_case (`-` is not allowed). Plugin auto-fixes the emitted CSS, but the source name should also be cleaned up so Figma + code agree.',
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
			const source = v.figmaName;
			// `--`-prefixed names are `dash-prefix-variable`'s concern (it
			// suggests `base_<name>` or plain `<name>`); skipping here keeps the
			// kebab rule from proposing `__<name>`, which would be a worse rename.
			if (source.trim().startsWith('--')) continue;
			const raw = rawBareFigmaName(source);
			const { value: fixed, wasFixed } = kebabToSnake(raw);
			if (!wasFixed) continue;
			emit({
				severity: 'warn',
				title: 'Kebab-named variable',
				nodeId: node.id,
				nodeName: source,
				nodeType: 'VARIABLE',
				message: `Variable \`${source}\` (\`${id}\`) uses \`-\` in its Figma source name. Rename in Figma to \`${fixed}\` so the source matches the snake_case convention. The plugin already emits \`${cssIdentifierOf(v)}\` in CSS, but the Figma name should also be cleaned up. (Detected on the linted subtree's [first root](${figmaNodeLink(ctx.fileKey, node.id)}).)`,
			});
		}
	},
};
