import { describe, expect, it } from 'vitest';
import { emitTokensCss } from '../../src/raw-css-emitter.js';
import { snakeFigmaName } from '../../src/naming.js';
import type { DesignTokens } from '../../src/design-tokens.js';

/**
 * Compact fixture covering the cases the emitter has to get right:
 *
 * - Base + semantic + design-time variables in distinct blocks
 * - Alias resolution in base FLOAT (base_font_size_base → base_font_size_base_px → 1rem)
 * - Alias preservation in semantic vars (--background → var(--base_sepia))
 * - Paint style with SOLID + blend mode + ns_ wrapper
 * - Paint style with bound color variable
 * - Text style with bound font-family + font-size + textCase + leadingTrim
 * - Design-time text style segregated into its own section
 */
function makeFixture(overrides: Partial<DesignTokens> = {}): DesignTokens {
	return {
		_generatedAt: '2026-05-05T00:00:00.000Z',
		_contentHash: 'deadbeef',
		source: { fileName: 'test-fixture' },
		collections: {
			global_colors: { defaultMode: 'default', modes: ['default'] },
			typography: { defaultMode: 'mode-a', modes: ['mode-a', 'mode-b'] },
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
			'VariableID:base.font_main': {
				figmaName: 'base_font_main',
				type: 'STRING',
				collection: 'typography',
				valuesByMode: { 'mode-a': 'Sitka', 'mode-b': 'Atkinson' },
			},
			'VariableID:base.font_size_base_px': {
				figmaName: 'base_font_size_base_px',
				type: 'FLOAT',
				collection: 'typography',
				valuesByMode: { 'mode-a': 18, 'mode-b': 18 },
			},
			'VariableID:base.font_size_base': {
				figmaName: 'base_font_size_base',
				type: 'FLOAT',
				collection: 'typography',
				valuesByMode: { 'mode-a': { alias: 'VariableID:base.font_size_base_px' }, 'mode-b': { alias: 'VariableID:base.font_size_base_px' } },
			},
			'VariableID:base.space_m': {
				figmaName: 'base_space_m',
				type: 'FLOAT',
				collection: 'sizes',
				valuesByMode: { 'Mode 1': 16 },
			},
			'VariableID:sem.panel_outline': {
				figmaName: 'panel_outline',
				type: 'FLOAT',
				collection: 'sizes',
				valuesByMode: { 'Mode 1': { alias: 'VariableID:base.space_m' } },
			},
			'VariableID:tech.background': {
				figmaName: 'background | tech',
				type: 'COLOR',
				collection: 'global_colors',
				valuesByMode: { default: '#ffffff' },
			},
		},
		styles: {
			'S:black_soft_blend': {
				name: 'black_soft_blend',
				type: 'PAINT',
				payload: {
					paints: [{ type: 'SOLID', visible: true, opacity: 1, blendMode: 'SOFT_LIGHT', color: { r: 0, g: 0, b: 0 } }],
				},
			},
			'S:bound_paint': {
				name: 'bound_paint',
				type: 'PAINT',
				payload: {
					paints: [
						{
							type: 'SOLID',
							visible: true,
							opacity: 1,
							blendMode: 'NORMAL',
							color: { r: 1, g: 0, b: 0 },
							boundVariables: { color: { id: 'VariableID:base.sepia' } },
						},
					],
				},
			},
			'S:body_text': {
				name: 'body_text',
				type: 'TEXT',
				payload: {
					fontName: { family: 'Sitka', style: 'Text' },
					fontSize: 18,
					lineHeight: { unit: 'PERCENT', value: 150 },
					letterSpacing: { unit: 'PERCENT', value: 0 },
					paragraphIndent: 0,
					paragraphSpacing: 16,
					textCase: 'ORIGINAL',
					textDecoration: 'NONE',
					boundVariables: {
						fontFamily: { id: 'VariableID:base.font_main' },
						fontSize: { id: 'VariableID:base.font_size_base' },
					},
				},
			},
			'S:view_title': {
				name: 'view_title',
				type: 'TEXT',
				payload: {
					fontName: { family: 'Segoe UI', style: 'Regular' },
					fontSize: 16,
					lineHeight: { unit: 'PIXELS', value: 20 },
					letterSpacing: { unit: 'PERCENT', value: 0 },
					paragraphIndent: 0,
					paragraphSpacing: 0,
					textCase: 'UPPER',
					textDecoration: 'NONE',
					leadingTrim: 'CAP_HEIGHT',
				},
			},
			'S:body_tech': {
				name: 'body | tech',
				type: 'TEXT',
				payload: {
					fontName: { family: 'Montserrat', style: 'Regular' },
					fontSize: 14,
					lineHeight: { unit: 'PIXELS', value: 20 },
					letterSpacing: { unit: 'PERCENT', value: 0 },
					paragraphIndent: 0,
					paragraphSpacing: 8,
					textCase: 'ORIGINAL',
					textDecoration: 'NONE',
				},
			},
		},
		...overrides,
	};
}

describe('snakeFigmaName', () => {
	it('replaces slashes, spaces, and hyphens with underscores', () => {
		expect(snakeFigmaName('Grey palette / White')).toBe('Grey_palette_White');
		expect(snakeFigmaName('h1-section-heading')).toBe('h1_section_heading');
	});

	it('replaces non-word characters with underscores and trims edges', () => {
		expect(snakeFigmaName('background  | tech')).toBe('background___tech');
		expect(snakeFigmaName('foo|bar')).toBe('foo_bar');
	});

	it('preserves trailing underscores when they come from non-word collapse, only trims literal edges', () => {
		expect(snakeFigmaName('___leading_and_trailing___')).toBe('leading_and_trailing');
	});
});

describe('emitTokensCss — variables', () => {
	it('emits header lines when header is true (default)', () => {
		const css = emitTokensCss(makeFixture());
		expect(css).toContain('/* @figma-loop-generated-at 2026-05-05T00:00:00.000Z */');
		expect(css).toContain('/* @figma-loop-content-hash deadbeef');
		expect(css).toContain('/* Source: test-fixture */');
	});

	it('omits header when header is false', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).not.toContain('@figma-loop-generated-at');
		expect(css).not.toContain('@figma-loop-content-hash');
		expect(css).not.toContain('Source:');
	});

	it('emits base and semantic variables in two :root blocks; excludes design-time variables', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		// Two :root blocks expected — base, semantic. No design-time block.
		const rootCount = (css.match(/^:root \{/gm) ?? []).length;
		expect(rootCount).toBe(2);
		expect(css).toMatch(/--base_sepia: #f9f5e9;/);
		expect(css).toMatch(/--background: var\(--base_sepia\);/);
		// `| tech` variables (e.g. `--background___tech`) live only in JSON; lint catches usage.
		expect(css).not.toMatch(/--background___tech/);
	});

	it('resolves base FLOAT alias chains to a literal rem value', () => {
		// base_font_size_base aliases base_font_size_base_px (18) → divisor — emit `1rem`.
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/--base_font_size_base: 1rem;/);
	});

	it('keeps semantic alias as var(...) reference, not resolved literal', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/--panel_outline: var\(--base_space_m\);/);
		expect(css).not.toMatch(/--panel_outline: 0\.\d+rem/);
	});

	it('uses single-quoted strings for STRING vars (font names)', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/--base_font_main: 'Sitka';/);
		expect(css).not.toMatch(/--base_font_main: "Sitka";/);
	});

	it('emits px FLOAT vars without rem conversion when name ends in _px', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/--base_font_size_base_px: 18px;/);
	});

	it('emits a syntactically valid placeholder when an alias points at a deleted variable', () => {
		// Simulates the "variable removed from Figma but a stale binding still references its ID" case
		// (e.g. an old `--background` ID lingering after a rename). Without a real fallback the emitter
		// produced `--x: /* comment */;` which is invalid CSS and breaks the whole stylesheet.
		// Now the emitter picks a type-appropriate placeholder and preserves the alias id as a comment.
		const fixture = makeFixture({
			variables: {
				'VariableID:sem.color_broken': {
					figmaName: 'color_broken',
					type: 'COLOR',
					collection: 'global_colors',
					valuesByMode: { default: { alias: 'VariableID:gone-from-figma' } },
				},
				'VariableID:sem.float_broken': {
					figmaName: 'float_broken',
					type: 'FLOAT',
					collection: 'sizes',
					valuesByMode: { 'Mode 1': { alias: 'VariableID:also-gone' } },
				},
			},
		});
		const css = emitTokensCss(fixture, { header: false });
		expect(css).toMatch(/--color_broken: lime \/\* unresolved alias VariableID:gone-from-figma \*\/;/);
		expect(css).toMatch(/--float_broken: 0 \/\* unresolved alias VariableID:also-gone \*\/;/);
	});
});

describe('emitTokensCss — class-flavored variables', () => {
	it('emits `class_foo` variables as `.foo { background-color: <value>; }` rules', () => {
		const fixture = makeFixture({
			variables: {
				'VariableID:class.surface': {
					figmaName: 'class_surface',
					type: 'COLOR',
					collection: 'global_colors',
					valuesByMode: { default: '#ffcb3b12' },
				},
			},
		});
		const css = emitTokensCss(fixture, { header: false });
		expect(css).toMatch(/\.surface \{\s+background-color: #ffcb3b12;\s+\}/);
		// They should NOT appear in the :root variable blocks as `--class_surface`.
		expect(css).not.toMatch(/--class_surface/);
		// Section header so readers know what these are.
		expect(css).toMatch(/class styles \(from class_\* Figma variables\)/);
	});

	it('skips class-flavored variables that carry the `| tech` design-time marker', () => {
		const fixture = makeFixture({
			variables: {
				'VariableID:class.dev_surface': {
					figmaName: 'class_dev_surface | tech',
					type: 'COLOR',
					collection: 'global_colors',
					valuesByMode: { default: '#ffcb3b12' },
				},
			},
		});
		const css = emitTokensCss(fixture, { header: false });
		expect(css).not.toMatch(/\.dev_surface/);
	});
});

describe('emitTokensCss — paint styles', () => {
	it('wraps unbound paint colors in var(--ns_<name>, <hex>)', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/\.black_soft_blend \{/);
		expect(css).toMatch(/background: var\(--ns_black_soft_blend, #000\);/);
	});

	it('emits non-NORMAL blend mode as background-blend-mode', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/background-blend-mode: soft-light;/);
	});

	it('uses the bound variable reference when paint color is bound', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/\.bound_paint \{/);
		expect(css).toMatch(/background: var\(--base_sepia, #f00\);/);
	});

	it('compresses 6-digit hex to 3-digit when channels repeat', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		// black_soft_blend's color is #000000 → compresses to #000
		expect(css).toMatch(/#000/);
		expect(css).not.toMatch(/#000000/);
	});
});

describe('emitTokensCss — text styles', () => {
	it('emits font-family as var() when bound, plain identifier otherwise', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		// body_text's fontFamily is bound → var ref with fallback
		expect(css).toMatch(/font-family: var\(--base_font_main, Sitka\);/);
	});

	it('emits font-size as var() with px fallback when bound', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/font-size: var\(--base_font_size_base, 18px\);/);
	});

	it('emits line-height as percent with px comment when unit is PERCENT', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/line-height: 150% \/\* 27px \*\/;/);
	});

	it('emits line-height as px with percent comment when unit is PIXELS', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		// view_title fontSize 16, lineHeight 20 → 125%
		expect(css).toMatch(/line-height: 20px \/\* 125% \*\/;/);
	});

	it('emits text-transform: uppercase for textCase UPPER', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/text-transform: uppercase;/);
	});

	it('emits text-box-trim and text-box-edge when leadingTrim is CAP_HEIGHT', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).toMatch(/text-box-trim: trim-both;/);
		expect(css).toMatch(/text-box-edge: cap alphabetic;/);
	});

	it('quotes multi-word font families with single quotes', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		// Segoe UI is a multi-word family used by view_title (unbound) → 'Segoe UI'
		expect(css).toMatch(/font-family: 'Segoe UI';/);
	});

	it('excludes design-time text styles entirely (no `___tech` classes, no design-time section)', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		expect(css).not.toMatch(/\.body___tech/);
		expect(css).not.toMatch(/Design-time/i);
	});

	it('non-tech styles still appear in the main /* text styles */ section', () => {
		const css = emitTokensCss(makeFixture(), { header: false });
		const mainIdx = css.indexOf('/* text styles */');
		const bodyTextIdx = css.indexOf('.body_text');
		expect(mainIdx).toBeGreaterThan(0);
		expect(bodyTextIdx).toBeGreaterThan(mainIdx);
	});
});

describe('emitTokensCss — fontName style → weight mapping', () => {
	function singleStyleFixture(figmaStyle: string): DesignTokens {
		return {
			_generatedAt: 't',
			source: { fileName: 'f' },
			collections: { c: { defaultMode: 'm', modes: ['m'] } },
			variables: {},
			styles: {
				'S:t': {
					name: 't',
					type: 'TEXT',
					payload: {
						fontName: { family: 'Inter', style: figmaStyle },
						fontSize: 16,
						lineHeight: { unit: 'AUTO' },
						letterSpacing: { unit: 'PERCENT', value: 0 },
						paragraphIndent: 0,
						paragraphSpacing: 0,
						textCase: 'ORIGINAL',
						textDecoration: 'NONE',
					},
				},
			},
		};
	}

	const cases: Array<[string, number, boolean]> = [
		['Thin', 100, false],
		['Light', 300, false],
		['Regular', 400, false],
		['Text', 400, false],
		['Medium', 500, false],
		['Semibold', 600, false],
		['Bold', 700, false],
		['Black', 900, false],
		['Italic', 400, true],
		['Bold Italic', 700, true],
		['Light Italic', 300, true],
	];

	for (const [style, expectedWeight, expectedItalic] of cases) {
		it(`maps "${style}" → weight ${expectedWeight}, italic=${expectedItalic}`, () => {
			const css = emitTokensCss(singleStyleFixture(style), { header: false });
			expect(css).toMatch(new RegExp(`font-weight: ${expectedWeight};`));
			expect(css).toMatch(new RegExp(`font-style: ${expectedItalic ? 'italic' : 'normal'};`));
		});
	}
});
