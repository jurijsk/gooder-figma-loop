/**
 * Blueprint — `getNodes` post-processed for downstream consumption.
 *
 * Today the post-processing step is one transform: **style-id canonicalization**. The REST API encodes a node's style references as `node.styles.<slot> = "<page>:<node>"` (the local style-instance
 * position) while the rest of the toolchain — `figma_dump.json`, `lint`, `plan` — keys styles by their published `S:<hash>`. Without canonicalization, the same style appears under two different keys
 * depending on where you look it up; lookups against the registry silently miss. We rewrite every `node.styles.*` value in place to the `S:<hash>` form so consumers have one canonical key.
 *
 * ## Mutation
 *
 * `canonicalizeStyleRefs` mutates the response in place — the input object is the output. CLI usage is one-shot so mutation is fine; if a future caller needs immutability they can deep-clone first.
 */

import type { GetFileNodesResponse, Node, Style } from '@figma/rest-api-spec';
import { canonicalStyleId } from './lint-rules/_shared.js';
import { walkNode } from './lint.js';
import { kebabToSnake } from './naming.js';

/** One auto-correction made by `normalizeKebabLayerClassNames`. Surfaced to the CLI so it can warn on stderr; the rewrite itself has already been applied to the response tree. */
export interface LayerClassRewrite {
	nodeId: string;
	nodeType: string;
	before: string;
	after: string;
}

/** Match `.foo-bar` style class layer names — leading `.`, identifier-shaped tail, optional trailing whitespace. */
const GLOBAL_CLASS_LAYER_RE = /^\.([a-zA-Z_][\w-]*)\s*$/;

/**
 * Walk the response tree and rewrite every `.foo-bar`-shaped layer name to `.foo_bar`. The Figma file is the source of truth for naming, but designers occasionally mistype `-` instead of `_`; left
 * alone, those names propagate into Vue templates and CSS classes that don't match the project's snake_case convention. Auto-fixing here keeps the generated blueprint / plan output clean while `lint`
 * still surfaces the typos so they get fixed upstream in Figma.
 *
 * Returns one entry per rewrite so the CLI can surface them on stderr. Mutates the response in place — same convention as `canonicalizeStyleRefs`.
 */
export function normalizeKebabLayerClassNames(response: GetFileNodesResponse): LayerClassRewrite[] {
	const rewrites: LayerClassRewrite[] = [];
	for (const root of Object.values(response.nodes ?? {})) {
		if (!root || typeof root !== 'object' || !root.document) continue;
		walkNode(root.document as Node, (node) => {
			const m = GLOBAL_CLASS_LAYER_RE.exec(node.name.trim());
			if (!m) return;
			const inner = m[1]!;
			const { value, wasFixed } = kebabToSnake(inner);
			if (!wasFixed) return;
			const before = node.name;
			(node as { name: string }).name = `.${value}`;
			rewrites.push({ nodeId: node.id, nodeType: node.type, before, after: `.${value}` });
		});
	}
	return rewrites;
}

/**
 * Walk every node in the response tree and rewrite each `node.styles[<slot>]` from REST's `<page>:<node>` form to the published `S:<hash>` form. Trailing-comma stripping is folded in (REST sometimes
 * emits e.g. `"S:abc,"` with a stray comma). The file-level styles map (per-root `styles`) is the bridge that powers the translation; merged across roots so a style referenced under one root but
 * defined on another still resolves.
 *
 * Already-canonical refs (`S:<hash>` form) pass through unchanged. Unknown refs (no entry in the bridge map and not already prefixed `S:`) also pass through — leaving the original string in place is
 * the conservative choice; downstream lookups will simply miss, which is the same outcome as if we hadn't touched the field.
 *
 * Variable ids (`VariableID:<…>`) need no canonicalization — REST and the registry already agree on that form.
 */
export function canonicalizeStyleRefs(response: GetFileNodesResponse): GetFileNodesResponse {
	const roots = Object.values(response.nodes ?? {});
	const ctxStyles: Record<string, Style> = Object.assign({}, ...roots.map((r) => (r as { styles?: Record<string, Style> } | null)?.styles ?? {}));
	for (const root of roots) {
		if (!root || typeof root !== 'object' || !root.document) continue;
		walkNode(root.document as Node, (node) => {
			const styles = (node as { styles?: Record<string, string> }).styles;
			if (!styles) return;
			for (const [slot, raw] of Object.entries(styles)) {
				if (typeof raw !== 'string' || !raw) continue;
				styles[slot] = canonicalStyleId(raw, ctxStyles);
			}
		});
	}
	return response;
}
