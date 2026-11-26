// "Goto" + "Search" — the URL / id-list / component-name combo input in
// the plugin UI. URLs and id lists route through `gotoNodes` (resolve,
// switch page if needed, select, zoom). Free-text component names route
// through `searchByName`. Both helpers also feed the class-layer action
// flow, which uses `resolveSelectable` to map the user's selected node
// id back to a SceneNode before running the cascade.

import { pageOf } from './build-utils.js';

/* Resolve a node id (colon form) to a selectable scene node.
 *
 * `getNodeByIdAsync` directly accepts top-level scene ids like `44:33`. For
 * deep-nested instance children — IDs of the form `I<outer>;<inner>;...` that
 * the CLI emits — Figma's API only resolves the outermost scene node, so we
 * fall back to the first `;`-segment after the leading `I`. That points at the
 * containing instance, which is what's actually selectable in the canvas. */
export async function resolveSelectable(id: string): Promise<SceneNode | null> {
	let node: BaseNode | null = null;
	try {
		node = await figma.getNodeByIdAsync(id);
	} catch {
		/* invalid id format — fall through to the I-prefix fallback */
	}
	if (!node && id.startsWith('I')) {
		const first = id.slice(1).split(';')[0];
		if (first) {
			try {
				node = await figma.getNodeByIdAsync(first);
			} catch {
				/* still no joy — caller treats as missing */
			}
		}
	}
	if (!node || node.type === 'DOCUMENT' || node.type === 'PAGE') return null;
	return node as SceneNode;
}

/* Resolve, group by page, switch page if needed, select, and zoom into view.
 *
 * Selection is restricted to one page at a time (Figma rejects mixed-page
 * selections), so when matches span pages we prefer the current page; if
 * nothing on the current page matches, we switch to the page that owns the
 * first match. Anything on a non-target page is reported as "missing" for
 * this run — the user can paste those ids again after the switch. */
export async function gotoNodes(ids: string[]): Promise<{ selected: number; missing: string[]; crossPage?: string }> {
	const missing: string[] = [];
	const found: { id: string; node: SceneNode; page: PageNode }[] = [];
	for (const id of ids) {
		const node = await resolveSelectable(id);
		const page = node ? pageOf(node) : null;
		if (!node || !page) {
			missing.push(id);
			continue;
		}
		found.push({ id, node, page });
	}
	if (found.length === 0) return { selected: 0, missing };

	const onCurrent = found.filter((f) => f.page === figma.currentPage);
	const targetPage = onCurrent.length > 0 ? figma.currentPage : found[0]!.page;
	const selectable = found.filter((f) => f.page === targetPage).map((f) => f.node);
	for (const f of found) if (f.page !== targetPage) missing.push(f.id);

	let crossPage: string | undefined;
	if (targetPage !== figma.currentPage) {
		await figma.setCurrentPageAsync(targetPage);
		crossPage = targetPage.name;
	}
	figma.currentPage.selection = selectable;
	if (selectable.length > 0) figma.viewport.scrollAndZoomIntoView(selectable);
	return { selected: selectable.length, missing, crossPage };
}

/* Match policy: case-insensitive. Exact matches win over substring matches;
 * within each tier, COMPONENT_SET wins over COMPONENT (a set is the natural
 * "parent" handle when a component lives inside variants).
 *
 * `loadAllPagesAsync` is required because the manifest declares
 * `documentAccess: 'dynamic-page'`. Repeated calls are cheap once loaded. */
export type SearchMatch = { id: string; name: string; type: 'COMPONENT' | 'COMPONENT_SET'; pageName: string };

export async function searchByName(query: string): Promise<SearchMatch[]> {
	if (!query) return [];
	await figma.loadAllPagesAsync();
	const q = query.toLowerCase();
	const exact: SearchMatch[] = [];
	const partial: SearchMatch[] = [];
	const nodes = figma.root.findAllWithCriteria({ types: ['COMPONENT', 'COMPONENT_SET'] });
	for (const n of nodes) {
		const lc = n.name.toLowerCase();
		const isExact = lc === q;
		if (!isExact && !lc.includes(q)) continue;
		const page = pageOf(n);
		if (!page) continue;
		const entry: SearchMatch = { id: n.id, name: n.name, type: n.type as SearchMatch['type'], pageName: page.name };
		(isExact ? exact : partial).push(entry);
	}
	const setFirst = (a: SearchMatch, b: SearchMatch) => (a.type === 'COMPONENT_SET' ? 0 : 1) - (b.type === 'COMPONENT_SET' ? 0 : 1);
	exact.sort(setFirst);
	partial.sort(setFirst);
	return [...exact, ...partial];
}
