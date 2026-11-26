// Hidden "Audit style usage" button — walks every scene node in the file
// and produces a Markdown report of which paint / text / effect / grid
// styles are bound where. Used to investigate JSON entries that appear
// to have no scene-node usage. The plugin UI's trigger button is in
// `ui.html` with `display: none`; flip the inline style off to re-expose.

import { pageOf, STYLE_ID_SLOTS, type StyleSlot } from './build-utils.js';

type Hit = { nodeId: string; nodeName: string; nodeType: string; page: string; slot: StyleSlot };

export async function buildStyleAudit(): Promise<string> {
	await figma.loadAllPagesAsync();

	const usage = new Map<string, Hit[]>();
	let totalBindings = 0;
	for (const node of figma.root.findAll()) {
		const pageName = pageOf(node)?.name ?? '';

		const lookup = node as unknown as Record<string, unknown>;
		for (const [key, slot] of STYLE_ID_SLOTS) {
			const id = lookup[key];
			if (typeof id !== 'string' || !id) continue;
			const cleanId = id.replace(/,$/, '');
			const list = usage.get(cleanId);
			const hit: Hit = { nodeId: node.id, nodeName: node.name, nodeType: node.type, page: pageName, slot };
			if (list) list.push(hit);
			else usage.set(cleanId, [hit]);
			totalBindings++;
		}
	}

	const lines: string[] = [];
	lines.push('# Style Usage Audit');
	lines.push('');
	lines.push(`File: ${figma.root.name}`);
	lines.push(`Walked: ${figma.root.findAll().length} nodes`);
	lines.push(`Total style bindings: ${totalBindings} across ${usage.size} unique styles`);
	lines.push('');

	// Sort by usage count descending so the heaviest hitters surface first.
	const entries = Array.from(usage.entries()).sort((a, b) => b[1].length - a[1].length);
	for (const [id, hits] of entries) {
		let name = '(unresolved)';
		let isRemote = false;
		try {
			const s = await figma.getStyleByIdAsync(id);
			if (s) {
				name = s.name;
				isRemote = s.remote;
			}
		} catch {
			/* leave as unresolved */
		}
		lines.push(`## ${name}${isRemote ? '  *(remote)*' : ''} — ${hits.length} usage${hits.length === 1 ? '' : 's'}`);
		lines.push(`- ID: \`${id}\``);
		const SHOW_LIMIT = 25;
		for (const h of hits.slice(0, SHOW_LIMIT)) {
			lines.push(`- [${h.slot}] ${h.nodeType} **${h.nodeName}** (\`${h.nodeId}\`) on page _${h.page}_`);
		}
		if (hits.length > SHOW_LIMIT) lines.push(`- … and ${hits.length - SHOW_LIMIT} more`);
		lines.push('');
	}

	return lines.join('\n');
}
