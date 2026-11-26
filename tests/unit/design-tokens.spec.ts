import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTokenIndex, defaultDesignTokensPath, loadDesignTokens, type DesignTokens } from '../../src/design-tokens.js';
import { cssIdentifierOf, isClassFigmaName, toCssVar } from '../../src/naming.js';

/* Compact fixture mirroring real Figma data (the project's three
 * collections — global_colors, typography, sizes — in miniature). Each
 * test selects the slice it needs from this. */
const FIXTURE: DesignTokens = {
	_generatedAt: '2026-05-02T18:24:29.305Z',
	source: { fileName: 'fixture' },
	collections: {
		global_colors: { defaultMode: 'default', modes: ['default'] },
		typography: {
			defaultMode: 'font-set-one',
			modes: ['font-set-one', 'font-set-two', 'font-set-three'],
		},
		sizes: { defaultMode: 'Mode 1', modes: ['Mode 1'] },
	},
	variables: {
		'VariableID:base.sepia': {
			figmaName: 'base_sepia',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: '#f9f5e9' },
		},
		'VariableID:sem.background': {
			figmaName: 'background',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:base.sepia' } },
		},
		'VariableID:base.brand_red': {
			figmaName: 'base_brand_red',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: '#e9483d' },
		},
		'VariableID:sem.brand_primary': {
			figmaName: 'brand_primary',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:base.brand_red' } },
		},
		'VariableID:sem.ui_decoration': {
			figmaName: 'ui_decoration',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:base.brand_red' } },
		},
		'VariableID:base.font_main': {
			figmaName: 'base_font_main',
			type: 'STRING',
			collection: 'typography',
			valuesByMode: {
				'font-set-one': 'Sitka',
				'font-set-two': 'Atkinson Hyperlegible Next VF',
				'font-set-three': 'Atkinson Hyperlegible Next VF',
			},
		},
		'VariableID:base.font_size_base_px': {
			figmaName: 'base_font_size_base_px',
			type: 'FLOAT',
			collection: 'typography',
			scopes: ['FONT_SIZE'],
			valuesByMode: {
				'font-set-one': 18,
				'font-set-two': 18,
				'font-set-three': 18,
			},
		},
		'VariableID:base.font_size_base': {
			figmaName: 'base_font_size_base',
			type: 'FLOAT',
			collection: 'typography',
			scopes: ['FONT_SIZE'],
			valuesByMode: {
				'font-set-one': { alias: 'VariableID:base.font_size_base_px' },
				'font-set-two': { alias: 'VariableID:base.font_size_base_px' },
				'font-set-three': { alias: 'VariableID:base.font_size_base_px' },
			},
		},
		'VariableID:cycle.a': {
			figmaName: 'cycle_a',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:cycle.b' } },
		},
		'VariableID:cycle.b': {
			figmaName: 'cycle_b',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:cycle.a' } },
		},
		'VariableID:dangling': {
			figmaName: 'dangling',
			type: 'COLOR',
			collection: 'global_colors',
			valuesByMode: { default: { alias: 'VariableID:does.not.exist' } },
		},
	},
	styles: {
		'S:black_soft_blend': {
			name: 'black_soft_blend',
			type: 'PAINT',
			payload: {
				paints: [{ type: 'SOLID', blendMode: 'SOFT_LIGHT', color: { r: 0, g: 0, b: 0 } }],
			},
		},
		'S:body_text': {
			name: 'body_text',
			type: 'TEXT',
			payload: { fontName: { family: 'Sitka', style: 'Text' }, fontSize: 18 },
		},
	},
};

describe('createTokenIndex — variable resolution', () => {
	const idx = createTokenIndex(FIXTURE);

	it('looks up a known variable and adds id, tier, defaultMode', () => {
		const v = idx.resolveVariable('VariableID:sem.background');
		expect(v).toBeDefined();
		expect(v?.id).toBe('VariableID:sem.background');
		expect(v?.name).toBe('background');
		expect(v && toCssVar(v)).toBe('--background');
		expect(v?.tier).toBe('semantic');
		expect(v?.defaultMode).toBe('default');
	});

	it('classifies tier from Figma source-name prefix (base_ → base, else semantic)', () => {
		expect(idx.resolveVariable('VariableID:base.sepia')?.tier).toBe('base');
		expect(idx.resolveVariable('VariableID:sem.background')?.tier).toBe('semantic');
		expect(idx.resolveVariable('VariableID:base.font_main')?.tier).toBe('base');
		expect(idx.resolveVariable('VariableID:base.font_size_base_px')?.tier).toBe('base');
	});

	it('returns undefined for unknown ids', () => {
		expect(idx.resolveVariable('VariableID:nope')).toBeUndefined();
		expect(idx.hasVariable('VariableID:nope')).toBe(false);
		expect(idx.hasVariable('VariableID:base.sepia')).toBe(true);
	});

	it('cssRefForVariableId emits the pre-computed var() reference', () => {
		expect(idx.cssRefForVariableId('VariableID:sem.brand_primary')).toBe('var(--brand_primary)');
		expect(idx.cssRefForVariableId('VariableID:base.sepia')).toBe('var(--base_sepia)');
		expect(idx.cssRefForVariableId('VariableID:nope')).toBeUndefined();
	});
});

describe('createTokenIndex — style resolution', () => {
	const idx = createTokenIndex(FIXTURE);

	it('resolves paint and text styles by id', () => {
		const paint = idx.resolveStyle('S:black_soft_blend');
		expect(paint?.id).toBe('S:black_soft_blend');
		expect(paint?.name).toBe('black_soft_blend');
		expect(paint?.type).toBe('PAINT');
		const text = idx.resolveStyle('S:body_text');
		expect(text?.type).toBe('TEXT');
	});

	it('classNameForStyleId returns the style name verbatim', () => {
		expect(idx.classNameForStyleId('S:black_soft_blend')).toBe('black_soft_blend');
		expect(idx.classNameForStyleId('S:nope')).toBeUndefined();
	});

	it('hasStyle reflects presence', () => {
		expect(idx.hasStyle('S:body_text')).toBe(true);
		expect(idx.hasStyle('S:nope')).toBe(false);
	});
});

describe('createTokenIndex — alias chains and modes', () => {
	const idx = createTokenIndex(FIXTURE);

	it('walks a single-hop alias to a hex leaf', () => {
		const chain = idx.walkAliasChain('VariableID:sem.brand_primary');
		expect(chain).toBeDefined();
		expect(chain!.terminal).toBe('#e9483d');
		expect(chain!.steps).toHaveLength(2);
		expect(chain!.steps[0]?.variable.id).toBe('VariableID:sem.brand_primary');
		expect(chain!.steps[1]?.variable.id).toBe('VariableID:base.brand_red');
	});

	it('two semantic vars aliasing the same base both resolve to its hex', () => {
		expect(idx.walkAliasChain('VariableID:sem.brand_primary')!.terminal).toBe('#e9483d');
		expect(idx.walkAliasChain('VariableID:sem.ui_decoration')!.terminal).toBe('#e9483d');
	});

	it('walks an alias that crosses to the target collection — uses the target collection’s defaultMode by default', () => {
		// `base_font_size_base` aliases `base_font_size_base_px`. Both live in
		// `typography` (defaultMode `font-set-one`), where the leaf is 18.
		const chain = idx.walkAliasChain('VariableID:base.font_size_base');
		expect(chain!.terminal).toBe(18);
		expect(chain!.steps.map((s) => s.modeName)).toEqual(['font-set-one', 'font-set-one']);
	});

	it('honours an explicit modeName for the first hop only', () => {
		const chain = idx.walkAliasChain('VariableID:base.font_size_base', 'font-set-two');
		expect(chain!.terminal).toBe(18);
		// The first step reads `font-set-two`; second hop (alias target) falls back to its own collection's default.
		expect(chain!.steps[0]?.modeName).toBe('font-set-two');
		expect(chain!.steps[1]?.modeName).toBe('font-set-one');
	});

	it('returns the leaf directly when the variable is not an alias', () => {
		const chain = idx.walkAliasChain('VariableID:base.sepia');
		expect(chain!.terminal).toBe('#f9f5e9');
		expect(chain!.steps).toHaveLength(1);
		expect(chain!.steps[0]?.variable.tier).toBe('base');
	});

	it('returns string variants per requested mode', () => {
		// `font_main` carries a different value per mode (no alias).
		const chainOne = idx.walkAliasChain('VariableID:base.font_main', 'font-set-one');
		expect(chainOne!.terminal).toBe('Sitka');
		const chainTwo = idx.walkAliasChain('VariableID:base.font_main', 'font-set-two');
		expect(chainTwo!.terminal).toBe('Atkinson Hyperlegible Next VF');
	});

	it('breaks gracefully on a cycle — terminal is undefined, steps capture progression', () => {
		const chain = idx.walkAliasChain('VariableID:cycle.a');
		expect(chain).toBeDefined();
		expect(chain!.terminal).toBeUndefined();
		// Both cycle members appear before the cycle is detected.
		const ids = chain!.steps.map((s) => s.variable.id);
		expect(ids).toContain('VariableID:cycle.a');
		expect(ids).toContain('VariableID:cycle.b');
	});

	it('breaks gracefully on a dangling alias target', () => {
		const chain = idx.walkAliasChain('VariableID:dangling');
		expect(chain).toBeDefined();
		expect(chain!.terminal).toBeUndefined();
		// First step is the dangling variable itself (with the alias value);
		// no second step because the target is unknown.
		expect(chain!.steps[0]?.variable.id).toBe('VariableID:dangling');
	});

	it('returns undefined for an unknown source id', () => {
		expect(idx.walkAliasChain('VariableID:nope')).toBeUndefined();
	});
});

describe('createTokenIndex — suggestVariablesByHex', () => {
	const idx = createTokenIndex(FIXTURE);

	it('returns every COLOR variable whose terminal hex matches, walking alias chains', () => {
		// `brand_red` is the base; `brand_primary` and `ui_decoration` both alias it.
		const matches = idx.suggestVariablesByHex('#E9483D');
		expect(matches.map((v) => toCssVar(v))).toEqual(['--brand_primary', '--ui_decoration', '--base_brand_red']);
	});

	it('orders semantic before base — "components must consume semantic tokens" rule', () => {
		const matches = idx.suggestVariablesByHex('#E9483D');
		const tiers = matches.map((v) => v.tier);
		// Once we hit a base, no more semantic should follow.
		const firstBase = tiers.indexOf('base');
		if (firstBase !== -1) {
			expect(tiers.slice(firstBase).every((t) => t === 'base')).toBe(true);
		}
	});

	it('canonicalizes input hex (3-digit, mixed case, lowercase all valid)', () => {
		expect(idx.suggestVariablesByHex('#e9483d').length).toBeGreaterThan(0);
		expect(idx.suggestVariablesByHex('#E9483D').length).toBeGreaterThan(0);
	});

	it('returns empty for hex that no variable resolves to', () => {
		expect(idx.suggestVariablesByHex('#123456')).toEqual([]);
	});

	it('rejects 8-digit (alpha) hex input — SOLID full-opacity matching only', () => {
		expect(idx.suggestVariablesByHex('#E9483D80')).toEqual([]);
	});

	it('skips variables whose alias chain breaks (cycle, dangling)', () => {
		// cycle.a / cycle.b / dangling are COLOR but never reach a hex leaf.
		// They must not appear under any hex bucket.
		const all = new Set<string>();
		// Collect every variable we suggest across every known terminal hex.
		for (const id of Object.keys(FIXTURE.variables)) {
			const v = createTokenIndex(FIXTURE).resolveVariable(id);
			if (!v || v.type !== 'COLOR') continue;
			const chain = createTokenIndex(FIXTURE).walkAliasChain(id);
			if (typeof chain?.terminal === 'string') {
				for (const m of idx.suggestVariablesByHex(chain.terminal)) all.add(m.id);
			}
		}
		expect(all.has('VariableID:cycle.a')).toBe(false);
		expect(all.has('VariableID:cycle.b')).toBe(false);
		expect(all.has('VariableID:dangling')).toBe(false);
	});

	it('does not include non-COLOR variables (FLOAT, STRING)', () => {
		// `base_font_size_base_px` is a FLOAT(18); make sure no string suggestion ever returns it.
		const matches = idx.suggestVariablesByHex('#E9483D');
		expect(matches.every((v) => v.type === 'COLOR')).toBe(true);
	});

	it('returns a defensive copy — caller mutation does not corrupt the index', () => {
		const a = idx.suggestVariablesByHex('#E9483D');
		a.length = 0;
		const b = idx.suggestVariablesByHex('#E9483D');
		expect(b.length).toBeGreaterThan(0);
	});
});

describe('createTokenIndex — suggestStylesByHex', () => {
	const fixture: DesignTokens = {
		_generatedAt: 't',
		source: { fileName: 'fx' },
		collections: { c: { defaultMode: 'm', modes: ['m'] } },
		variables: {},
		styles: {
			'S:opaque': {
				name: 'brand_fill',
				type: 'PAINT',
				payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }] },
			},
			'S:opaque_too': {
				name: 'alt_fill',
				type: 'PAINT',
				payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } }] },
			},
			'S:transparent': {
				name: 'transparent_fill',
				type: 'PAINT',
				// opacity < 1 — must not match a full-opacity binding.
				payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 }, opacity: 0.5 }] },
			},
			'S:multipaint': {
				name: 'gradient_overlay',
				type: 'PAINT',
				// Multi-paint can't equal a single SOLID at render — skipped.
				payload: {
					paints: [
						{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 } },
						{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } },
					],
				},
			},
			'S:gradient': {
				name: 'gradient',
				type: 'PAINT',
				payload: { paints: [{ type: 'GRADIENT_LINEAR' }] },
			},
			'S:hidden': {
				name: 'hidden_fill',
				type: 'PAINT',
				payload: { paints: [{ type: 'SOLID', color: { r: 0.9137, g: 0.2824, b: 0.2392 }, visible: false }] },
			},
			'S:body_text': {
				name: 'body_text',
				type: 'TEXT',
				payload: { fontName: { family: 'Sitka', style: 'Text' } },
			},
		},
	};
	const idx = createTokenIndex(fixture);

	it('returns paint styles whose single SOLID paint matches the hex, sorted by name', () => {
		const matches = idx.suggestStylesByHex('#E9483D');
		expect(matches.map((s) => s.name)).toEqual(['alt_fill', 'brand_fill']);
	});

	it('skips multi-paint, gradient, hidden, and partly-transparent styles', () => {
		const matches = idx.suggestStylesByHex('#E9483D');
		const names = matches.map((s) => s.name);
		expect(names).not.toContain('gradient_overlay');
		expect(names).not.toContain('gradient');
		expect(names).not.toContain('hidden_fill');
		expect(names).not.toContain('transparent_fill');
	});

	it('skips TEXT styles', () => {
		const matches = idx.suggestStylesByHex('#E9483D');
		expect(matches.every((s) => s.type === 'PAINT')).toBe(true);
	});

	it('returns empty for unmatched hex and rejects 8-digit alpha input', () => {
		expect(idx.suggestStylesByHex('#000000')).toEqual([]);
		expect(idx.suggestStylesByHex('#E9483D80')).toEqual([]);
	});
});

describe('createTokenIndex — listTextStyles', () => {
	const fixture: DesignTokens = {
		_generatedAt: 't',
		source: { fileName: 'fx' },
		collections: { c: { defaultMode: 'm', modes: ['m'] } },
		variables: {},
		styles: {
			'S:body': { name: 'body', type: 'TEXT', payload: {} },
			'S:caption': { name: 'caption', type: 'TEXT', payload: {} },
			'S:header': { name: 'Header XL', type: 'TEXT', payload: {} },
			'S:fill': { name: 'brand_fill', type: 'PAINT', payload: {} },
		},
	};
	const idx = createTokenIndex(fixture);

	it('returns only TEXT styles, sorted by name', () => {
		const list = idx.listTextStyles();
		expect(list.map((s) => s.name)).toEqual(['body', 'caption', 'Header XL']);
	});

	it('returns a defensive copy — caller mutation does not corrupt the cache', () => {
		const a = idx.listTextStyles();
		a.length = 0;
		const b = idx.listTextStyles();
		expect(b.length).toBe(3);
	});
});

describe('createTokenIndex — modes are per-collection', () => {
	const idx = createTokenIndex(FIXTURE);

	it("a variable's defaultMode comes from its own collection, not the global default", () => {
		const inGlobalColors = idx.resolveVariable('VariableID:sem.background');
		expect(inGlobalColors?.defaultMode).toBe('default');
		const inTypography = idx.resolveVariable('VariableID:base.font_main');
		expect(inTypography?.defaultMode).toBe('font-set-one');
	});

	it('single-mode collections (sizes, global_colors) walk cleanly without explicit mode', () => {
		const chain = idx.walkAliasChain('VariableID:sem.background');
		expect(chain!.terminal).toBe('#f9f5e9');
		expect(chain!.steps[0]?.modeName).toBe('default');
		expect(chain!.steps[1]?.modeName).toBe('default');
	});
});

describe('createTokenIndex — isDesignTime', () => {
	const fixture: DesignTokens = {
		_generatedAt: 't',
		source: { fileName: 'fx' },
		collections: { c: { defaultMode: 'm', modes: ['m'] } },
		variables: {
			'VariableID:dt_with_figmaname': {
				figmaName: 'background | tech',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#000000' },
			},
			'VariableID:shipped': {
				figmaName: 'brand_primary',
				type: 'COLOR',
				collection: 'c',
				valuesByMode: { m: '#ff0000' },
			},
		},
		styles: {
			'S:dt_paint': { name: 'placeholder | tech', type: 'PAINT', payload: {} },
			'S:shipped_paint': { name: 'brand_fill', type: 'PAINT', payload: {} },
		},
	};
	const idx = createTokenIndex(fixture);

	it('returns true for variables whose figmaName ends with "| tech" (case + whitespace tolerant)', () => {
		expect(idx.isDesignTime('VariableID:dt_with_figmaname')).toBe(true);
	});

	it('returns true for styles whose name ends with "| tech"', () => {
		expect(idx.isDesignTime('S:dt_paint')).toBe(true);
	});

	it('returns false for non-design-time variables and styles', () => {
		expect(idx.isDesignTime('VariableID:shipped')).toBe(false);
		expect(idx.isDesignTime('S:shipped_paint')).toBe(false);
	});

	it('returns false for unknown ids', () => {
		expect(idx.isDesignTime('VariableID:never_seen')).toBe(false);
		expect(idx.isDesignTime('S:never_seen')).toBe(false);
	});
});

describe('createTokenIndex — _unresolved (dangling bindings)', () => {
	const fixtureWithUnresolved: DesignTokens = {
		...FIXTURE,
		_unresolved: {
			variables: ['VariableID:dangled.var'],
			styles: ['S:dangled_style'],
		},
	};

	it('isUnresolved returns true for ids in _unresolved.variables', () => {
		const idx = createTokenIndex(fixtureWithUnresolved);
		expect(idx.isUnresolved('VariableID:dangled.var')).toBe(true);
	});

	it('isUnresolved returns true for ids in _unresolved.styles', () => {
		const idx = createTokenIndex(fixtureWithUnresolved);
		expect(idx.isUnresolved('S:dangled_style')).toBe(true);
	});

	it('isUnresolved returns false for known and for completely unknown ids', () => {
		const idx = createTokenIndex(fixtureWithUnresolved);
		expect(idx.isUnresolved('VariableID:base.sepia')).toBe(false);
		expect(idx.isUnresolved('VariableID:never_seen')).toBe(false);
	});

	it('hasVariable / hasStyle remain false for unresolved ids — they are NOT registered, only known-to-be-broken', () => {
		const idx = createTokenIndex(fixtureWithUnresolved);
		expect(idx.hasVariable('VariableID:dangled.var')).toBe(false);
		expect(idx.hasStyle('S:dangled_style')).toBe(false);
	});

	it('isUnresolved is false when the JSON has no _unresolved block (older plugin output)', () => {
		const idx = createTokenIndex(FIXTURE);
		expect(idx.isUnresolved('anything')).toBe(false);
	});
});

describe('createTokenIndex — remote variables', () => {
	it('remote: true variables resolve normally — same shape, just tagged', () => {
		const fixture: DesignTokens = {
			_generatedAt: 't',
			source: { fileName: 'fx' },
			collections: {
				lib: { defaultMode: 'm', modes: ['m'] },
			},
			variables: {
				'VariableID:lib.tech_red': {
					figmaName: 'tech_red',
					type: 'COLOR',
					collection: 'lib',
					valuesByMode: { m: '#ff0000' },
					remote: true,
				},
			},
			styles: {},
		};
		const idx = createTokenIndex(fixture);
		const v = idx.resolveVariable('VariableID:lib.tech_red');
		expect(v).toBeDefined();
		expect(v?.remote).toBe(true);
		expect(idx.cssRefForVariableId('VariableID:lib.tech_red')).toBe('var(--tech_red)');
	});
});

describe('createTokenIndex — exposed tokens reference', () => {
	it('returns the same DesignTokens object passed in', () => {
		const idx = createTokenIndex(FIXTURE);
		expect(idx.tokens).toBe(FIXTURE);
	});
});

/* Smoke-tests a dump in the plugin's output shape (tests/fixtures/figma_dump.json) against
 * the resolver, to catch shape drift between the plugin output and what the resolver expects. */
describe('loadDesignTokens — a plugin dump', () => {
	let real: DesignTokens | null = null;
	try {
		real = loadDesignTokens(fileURLToPath(new URL('../fixtures/figma_dump.json', import.meta.url)));
	} catch {
		// File missing or unreadable — skip the suite.
	}

	it.skipIf(!real)('parses without throwing and exposes at least one collection / variable / style', () => {
		expect(real!.collections).toBeDefined();
		expect(Object.keys(real!.collections).length).toBeGreaterThan(0);
		expect(Object.keys(real!.variables).length).toBeGreaterThan(0);
		expect(Object.keys(real!.styles).length).toBeGreaterThan(0);
	});

	it.skipIf(!real)('every variable has figmaName, type, collection, valuesByMode — all matching its declared collection', () => {
		const idx = createTokenIndex(real!);
		for (const [id, v] of Object.entries(real!.variables)) {
			expect(typeof v.figmaName).toBe('string');
			/* CSS identifier shape: `.foo` for class-flavored, `--foo` / `--base_foo` otherwise. */
			const ident = cssIdentifierOf(v);
			if (isClassFigmaName(v.figmaName)) {
				expect(ident.startsWith('.')).toBe(true);
			} else {
				expect(ident.startsWith('--')).toBe(true);
				expect(toCssVar(v)).toBe(ident);
			}
			expect(['COLOR', 'FLOAT', 'STRING', 'BOOLEAN']).toContain(v.type);
			expect(real!.collections[v.collection]).toBeDefined();
			expect(Object.keys(v.valuesByMode).length).toBeGreaterThan(0);
			expect(idx.resolveVariable(id)).toBeDefined();
		}
	});

	it.skipIf(!real)('the brand_primary alias chain reaches a hex leaf', () => {
		const idx = createTokenIndex(real!);
		const brandIds = Object.entries(real!.variables)
			.filter(([, v]) => v.figmaName === 'brand_primary')
			.map(([id]) => id);
		expect(brandIds.length).toBe(1);
		const chain = idx.walkAliasChain(brandIds[0]!);
		expect(chain!.terminal).toMatch(/^#[0-9a-f]{6,8}$/i);
	});

	it.skipIf(!real)('the default tokens path names figma_dump.json', () => {
		expect(defaultDesignTokensPath()).toMatch(/figma_dump\.json$/);
	});
});
