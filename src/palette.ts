/**
 * Palette — parse a project's design-token CSS file into a hex → token-name lookup the `lint` rules use to suggest replacements for raw colors.
 *
 * ## Why CSS
 *
 * `/v1/files/:key/variables/local` is Enterprise-gated at Figma. The REST scope `file_variables:read` is only offered on Enterprise plans. For non-Enterprise projects the same information already
 * lives in the repo's committed token CSS (e.g. `public/css/design_tokens.css`). We parse that directly — no API call, no plan dependency, no drift between "what the lint suggests" and "what the Vue
 * code actually references."
 *
 * ## What's parsed
 *
 * - `--name: #RRGGBB;` → direct hex declaration
 * - `--name: var(--other);` → reference; resolved transitively
 * - Anything else (sizes, fonts, gradients, 8-digit hex with alpha) → skipped
 *
 * ## Name preference
 *
 * A single hex typically has multiple tokens pointing at it (a semantic alias plus the underlying base). The project convention says components must consume semantic tokens, never base tokens
 * directly. Base tokens are marked by a `base_` infix immediately after the `--` prefix (`--base_foo`). Suggestions are ordered:
 *
 * 1. Semantic — `--foo` that is NOT `--ns_*` and NOT `--base_*`
 * 2. Ns — `--ns_foo` (not-yet-promoted placeholders)
 * 3. Base — `--base_foo` (fallback, explicitly discouraged)
 */

export interface Palette {
	/** Returns token names matching `hex` (uppercase `#RRGGBB`), best-first. */
	suggestFor(hex: string): string[];
	/** Number of tokens indexed — useful for diagnostics and tests. */
	size: number;
}

/** Build a `Palette` from a CSS source string. */
export function parsePaletteCss(source: string): Palette {
	const raw = extractDeclarations(source);
	const resolved = resolveReferences(raw);

	const byHex = new Map<string, string[]>();
	for (const [name, value] of resolved) {
		const hex = normalizeHex(value);
		if (!hex) continue;
		const list = byHex.get(hex);
		if (list) list.push(name);
		else byHex.set(hex, [name]);
	}
	for (const list of byHex.values()) {
		list.sort(compareTokenPreference);
	}

	return {
		size: byHex.size,
		suggestFor(hex) {
			const key = normalizeHex(hex);
			return key ? (byHex.get(key)?.slice() ?? []) : [];
		},
	};
}

// --- internals ------------------------------------------------------------

/** `--name[...]: value;` — base tokens carry a `base_` infix (`--base_foo`). */
const DECL_RE = /(--[A-Za-z_][\w-]*)\s*:\s*([^;]+);/g;

function extractDeclarations(source: string): Map<string, string> {
	// Drop `/* ... */` blocks first so trailing comments after the semicolon
	// (and multi-line license headers at the top) can't confuse the regex.
	const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '');
	const out = new Map<string, string>();
	let m: RegExpExecArray | null;
	DECL_RE.lastIndex = 0;
	while ((m = DECL_RE.exec(stripped)) !== null) {
		// Last-wins: the CSS file may redeclare a token under a narrower selector.
		out.set(m[1]!, m[2]!.trim());
	}
	return out;
}

const VAR_REF_RE = /^var\(\s*(--[A-Za-z_][\w-]*)\s*\)$/;

/** Resolve `var(--other)` values transitively. Cycles are broken by a visited set per lookup. Names that never bottom out at a literal are dropped. */
function resolveReferences(raw: Map<string, string>): Map<string, string> {
	const resolved = new Map<string, string>();
	for (const name of raw.keys()) {
		const value = resolveOne(name, raw, new Set());
		if (value !== null) resolved.set(name, value);
	}
	return resolved;
}

function resolveOne(name: string, raw: Map<string, string>, seen: Set<string>): string | null {
	if (seen.has(name)) return null;
	seen.add(name);
	const value = raw.get(name);
	if (value === undefined) return null;
	const refMatch = VAR_REF_RE.exec(value);
	if (!refMatch) return value;
	return resolveOne(refMatch[1]!, raw, seen);
}

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Normalize a hex literal to uppercase `#RRGGBB`. Returns null for anything that isn't a plain 3- or 6-digit hex — 8-digit (alpha) hex is intentionally skipped because the linter matches SOLID paints
 * at full opacity; comparing an alpha hex to a plain RGB would produce false positives.
 */
export function normalizeHex(value: string): string | null {
	const trimmed = value.trim();
	const m = HEX_RE.exec(trimmed);
	if (!m) return null;
	let hex = m[1]!;
	if (hex.length === 3) {
		hex = hex
			.split('')
			.map((c) => c + c)
			.join('');
	}
	return '#' + hex.toUpperCase();
}

function compareTokenPreference(a: string, b: string): number {
	const rank = (name: string): number => {
		// `--base_` infix marks a base token. Checked first; `--ns_` and the
		// default semantic bucket fall through below.
		if (name.startsWith('--base_')) return 2;
		if (name.startsWith('--ns_')) return 1;
		return 0; // semantic — highest priority
	};
	const ra = rank(a);
	const rb = rank(b);
	if (ra !== rb) return ra - rb;
	return a.localeCompare(b);
}
