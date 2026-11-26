import type { NodeRule } from '../lint.js';
import { figmaNodeLink } from '../lint.js';
import { isDefaultName, isVisible } from './_shared.js';

export const defaultLayerNameRule: NodeRule = {
	id: 'default-layer-name',
	description: 'Layers should be renamed from Figma defaults (e.g. "Frame 42", "Rectangle 7").',
	pinningFields: ['name'],
	visit(node, _parent, { ctx, emit }) {
		if (!isVisible(node)) return;
		if (!isDefaultName(node.name)) return;
		emit({
			severity: 'warn',
			title: 'Default layer name',
			nodeId: node.id,
			nodeName: node.name,
			nodeType: node.type,
			message: `[${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\` still carries Figma's auto-generated name. Rename it to something meaningful.`,
		});
	},
};
