// Content fingerprints for figma_dump.json. Shared by the plugin, the `pull` snippet that runs inside
// Figma, and the Node side of `pull` — all three must hash identically, so this module stays free of
// Node and Figma APIs.

/**
 * Recursively key-sorted clone — the basis of a deterministic serialization. Arrays keep their order (it is meaningful), objects sort their keys (insensitive to the iteration order of the underlying
 * Figma maps, and to how a JSON file was formatted or re-saved).
 */
export function canonicalize(value: unknown): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) return value.map(canonicalize);
	const obj = value as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(obj).sort()) {
		out[key] = canonicalize(obj[key]);
	}
	return out;
}

/** FNV-1a 32-bit. Not cryptographic — a deterministic 8-char fingerprint; `Math.imul` coerces the 32-bit multiplication. */
export function fnv1aHash(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, '0');
}

/** Fingerprint of any JSON value, independent of key order and formatting. */
export function hashOf(value: unknown): string {
	return fnv1aHash(JSON.stringify(canonicalize(value)) ?? 'undefined');
}

/** The dump's `_contentHash`: everything except the timestamp and the hash itself, so the same data gives the same hash whenever it was produced. */
export function contentHashOf(json: { _generatedAt?: unknown; _contentHash?: unknown }): string {
	const { _generatedAt: _ga, _contentHash: _ch, ...rest } = json;
	return hashOf(rest);
}
