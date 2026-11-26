/**
 * Reverse drift audit: code → Figma.
 *
 * `plan` runs Figma → code (given a node, what should exist in the codebase). This is the inverse: every translated SFC carries a header comment with the Figma node it came from (a `node-id` URL +
 * declared name), and this verifies those back-references are still valid — the node exists and its name still matches the SFC. It catches the drift that accumulates as designers rename, delete, or
 * re-id components, which silently makes `blueprint <stale-id>` resolve to the wrong thing.
 *
 * The fetch is injected (see `auditRefs`) so the comparison logic is testable without the network.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFigmaUrl } from './urls.js';

export interface ComponentRef {
	/** SFC name (filename without `.vue`). */
	component: string;
	fileKey: string;
	/** Node id in colon form. */
	id: string;
	/** Name claimed in the `// Figma component…` comment (falls back to the SFC name). */
	declaredName: string;
}

/** Extract the Figma back-reference from one component's source. Returns null when the file has no `node-id` Figma URL in a comment (i.e. it isn't a Figma-translated component). Exported for tests. */
export function parseComponentRef(component: string, source: string): ComponentRef | null {
	const urlMatch = source.match(/https?:\/\/(?:www\.)?figma\.com\/\S*?node-id=[^\s"'`)]+/i);
	if (!urlMatch) return null;
	const parsed = parseFigmaUrl(urlMatch[0]);
	if (!parsed || parsed.nodeIds.length === 0) return null;

	const declLine = source.split(/\r?\n/).find((line) => /Figma component/i.test(line));
	const declaredName = (declLine?.match(/name:\s*([A-Za-z0-9_-]+)/i) ?? declLine?.match(/component(?:[- ]set)?:?\s*([A-Za-z0-9_-]+)\s*\(/i) ?? [])[1] ?? component;
	return { component, fileKey: parsed.fileKey, id: parsed.nodeIds[0]!, declaredName };
}

/** Scan a components directory for SFCs that declare a Figma node. Missing directory → empty list. */
export async function collectComponentRefs(componentsDir: string): Promise<ComponentRef[]> {
	let files: string[];
	try {
		files = (await readdir(componentsDir)).filter((name) => name.endsWith('.vue'));
	} catch {
		return [];
	}
	const refs: ComponentRef[] = [];
	for (const file of files) {
		const ref = parseComponentRef(file.slice(0, -'.vue'.length), await readFile(join(componentsDir, file), 'utf8'));
		if (ref) refs.push(ref);
	}
	return refs;
}

export interface ResolvedNode {
	name: string;
	type: string;
}

export interface AuditRow {
	component: string;
	id: string;
	status: 'live' | 'gone';
	figmaType?: string;
	figmaName?: string;
	nameOk: boolean;
}

export interface AuditResult {
	rows: AuditRow[];
	problems: string[];
}

/**
 * Compare each ref against its live Figma node. `resolve` returns the node, or undefined when the id no longer exists; injecting it keeps this network-free for tests. A name is "ok" when the Figma
 * node's current name equals either the SFC name or the comment's declared name (the latter covers components the designer intentionally keeps lowercase, e.g. `designtime-slot-placeholder`).
 */
export async function auditRefs(refs: ComponentRef[], resolve: (fileKey: string, id: string) => Promise<ResolvedNode | undefined>): Promise<AuditResult> {
	const rows: AuditRow[] = [];
	const problems: string[] = [];
	for (const ref of refs) {
		const node = await resolve(ref.fileKey, ref.id);
		if (!node) {
			rows.push({ component: ref.component, id: ref.id, status: 'gone', nameOk: false });
			problems.push(`${ref.component} (${ref.id}): node is GONE from Figma`);
			continue;
		}
		const nameOk = node.name === ref.component || node.name === ref.declaredName;
		if (!nameOk) problems.push(`${ref.component} (${ref.id}): Figma node is "${node.name}" (${node.type}), not "${ref.component}"`);
		rows.push({ component: ref.component, id: ref.id, status: 'live', figmaType: node.type, figmaName: node.name, nameOk });
	}
	return { rows, problems };
}

/** Render the audit as a fixed-width table sorted by component name. */
export function renderAuditTable(result: AuditResult): string {
	const header = `${'component'.padEnd(27)}${'id'.padEnd(12)}${'status'.padEnd(7)}${'figma type'.padEnd(15)}figma name`;
	const lines = [...result.rows]
		.sort((a, b) => a.component.localeCompare(b.component))
		.map((row) =>
			row.status === 'gone'
				? `${row.component.padEnd(27)}${row.id.padEnd(12)}GONE`
				: `${row.component.padEnd(27)}${row.id.padEnd(12)}${'live'.padEnd(7)}${(row.figmaType ?? '').padEnd(15)}${row.figmaName}${row.nameOk ? '' : '  <= MISMATCH'}`,
		);
	return [header, ...lines].join('\n');
}
