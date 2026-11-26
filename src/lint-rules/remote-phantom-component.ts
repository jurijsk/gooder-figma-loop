import type { InstanceNode, Node } from '@figma/rest-api-spec';
import type { LocalComponentInfo, NodeRule } from '../lint.js';
import { figmaNodeLink, walkNode } from '../lint.js';

interface PhantomRuleState {
	/**
	 * Cross-visit dedup. A phantom can be referenced from many slot owners across the linted scope; we want one actionable bullet per `(phantomComponentId, localComponentId)` pair, not one per usage.
	 * Walker-driven `instanceCount` already handles "how many times this master is used", which covers nesting through component subtrees; this set covers the orthogonal "two unrelated slot owners both
	 * pick the same phantom" case.
	 */
	reportedPairs: Set<string>;
}

export const remotePhantomComponentRule: NodeRule = {
	id: 'remote-phantom-component',
	description:
		'A "phantom" remote component is one Figma marks `remote: true` but whose internal structure matches a local component you already have in this file — clicking *Go to instance* in Figma lands on the local one. The two are duplicate identities (different component IDs, possibly different names) for the same content, fragmenting the design system. Each finding below names one phantom and the local it shadows; swap every phantom usage to the local equivalent so there is a single source of truth.',
	// `mainComponent` is the field name Figma uses in `Overrides.overriddenFields`
	// when a top-level instance overrides a nested instance's INSTANCE_SWAP slot
	// value. Listing it here so an override that swaps in a (different) phantom
	// is also caught.
	pinningFields: ['mainComponent'],
	setup() {
		return { reportedPairs: new Set<string>() } satisfies PhantomRuleState;
	},
	visit(node, _parent, { ctx, emit, state }) {
		if (node.type !== 'INSTANCE') return;
		const instance = node as InstanceNode;
		const props = instance.componentProperties;
		if (!props) return;
		const phantomState = state as PhantomRuleState;
		const children = (node as { children?: Node[] }).children ?? [];

		for (const [propKey, prop] of Object.entries(props)) {
			if (prop.type !== 'INSTANCE_SWAP') continue;
			const phantomId = String(prop.value);
			if (!phantomId) continue;
			const componentMeta = ctx.components[phantomId];
			if (!componentMeta || componentMeta.remote !== true) continue;

			// Find the slot's resolved child INSTANCE in this instance's
			// effective children — its `componentPropertyReferences.mainComponent`
			// is the same `<name>#<id>` key as the slot definition.
			const slotChild = children.find((child) => {
				const refs = (child as { componentPropertyReferences?: Record<string, string> }).componentPropertyReferences;
				return refs?.mainComponent === propKey;
			});
			if (!slotChild) continue;

			// Structural fingerprint: walk the slot-child's subtree (read-only —
			// we're just inspecting ids, not running rules) and look for any id
			// segment that names a node inside a LOCAL component. If we find one,
			// the remote is just a phantom alias of that local. We strip a
			// leading `I` because virtualized instance ids carry one, but the
			// local-component map uses raw master-side ids.
			let matchedLocal: LocalComponentInfo | undefined;
			walkNode(slotChild, (n) => {
				if (matchedLocal) return 'skip';
				for (const seg of n.id.split(';')) {
					const cleanSeg = seg.startsWith('I') ? seg.slice(1) : seg;
					const local = ctx.localComponentByChildId.get(cleanSeg);
					if (local) {
						matchedLocal = local;
						return 'skip';
					}
				}
			});
			if (!matchedLocal) continue;

			const pairKey = `${phantomId}::${matchedLocal.componentId}`;
			if (phantomState.reportedPairs.has(pairKey)) continue;
			phantomState.reportedPairs.add(pairKey);

			// `propKey` is `<name>#<defId>` — strip the `#…` for display.
			const slotName = propKey.includes('#') ? propKey.split('#')[0]! : propKey;
			// When the phantom and the local share the same name (e.g.
			// published `chevron-down` shadowing local `chevron-down`),
			// append the ids to disambiguate the swap suggestion.
			const sameName = componentMeta.name === matchedLocal.componentName;
			const remoteLabel = sameName ? `\`${componentMeta.name}\` (\`${phantomId}\`)` : `\`${componentMeta.name}\``;
			const localLabel = sameName ? `\`${matchedLocal.componentName}\` (\`${matchedLocal.componentId}\`)` : `\`${matchedLocal.componentName}\``;
			const locatorLink = `[${node.name}](${figmaNodeLink(ctx.fileKey, node.id)}) \`${node.id}\``;

			emit({
				severity: 'warn',
				title: 'Phantom remote component',
				nodeId: node.id,
				nodeName: node.name,
				nodeType: node.type,
				message: `\`${slotName}\` property of ${locatorLink} points to *phantom* remote component ${remoteLabel}. Fix by swapping ${remoteLabel} with local ${localLabel}.`,
			});
		}
	},
};
