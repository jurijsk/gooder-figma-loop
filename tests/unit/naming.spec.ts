import { describe, expect, it } from 'vitest';
import {
	bareFigmaName,
	cssIdentifierOf,
	isBaseFigmaName,
	isClassFigmaName,
	kebabToSnake,
	normalizeNodeId,
	resolveExportName,
	slugifyIconName,
	snakeFigmaName,
	toClassName,
	toCssVar,
	extractVariantValues,
} from '../../src/naming.js';

describe('slugifyIconName', () => {
	it('lowercases and replaces spaces with hyphens', () => {
		expect(slugifyIconName('View Escape')).toBe('view-escape');
	});

	it('collapses runs of separators', () => {
		expect(slugifyIconName('  hero   title  ')).toBe('hero-title');
	});

	it('strips punctuation but keeps underscores', () => {
		expect(slugifyIconName('icon.name/with_chars')).toBe('icon-name-with_chars');
	});

	it('handles slashes as path separators', () => {
		expect(slugifyIconName('icons/view-escape')).toBe('icons-view-escape');
	});

	it('falls back to "icon" for empty input', () => {
		expect(slugifyIconName('   ')).toBe('icon');
		expect(slugifyIconName('---')).toBe('icon');
	});

	it('preserves already-slugified names', () => {
		expect(slugifyIconName('panel-left')).toBe('panel-left');
	});
});

describe('kebabToSnake', () => {
	it('replaces every `-` with `_` and reports wasFixed=true', () => {
		expect(kebabToSnake('floating-panel-bg')).toEqual({ value: 'floating_panel_bg', wasFixed: true });
	});

	it('passes through names with no `-` and reports wasFixed=false', () => {
		expect(kebabToSnake('floating_panel_bg')).toEqual({ value: 'floating_panel_bg', wasFixed: false });
	});

	it('does not touch other separators (`/`, ` `)', () => {
		// Hierarchy `/` and human-readable spaces are NOT in scope — only `-`.
		expect(kebabToSnake('color/Brand Primary')).toEqual({ value: 'color/Brand Primary', wasFixed: false });
	});

	it('handles empty input', () => {
		expect(kebabToSnake('')).toEqual({ value: '', wasFixed: false });
	});

	it('handles a single hyphen', () => {
		expect(kebabToSnake('-')).toEqual({ value: '_', wasFixed: true });
	});

	it('mixed: `-` next to `_` only converts the `-`', () => {
		expect(kebabToSnake('foo-bar_baz')).toEqual({ value: 'foo_bar_baz', wasFixed: true });
	});
});

describe('normalizeNodeId', () => {
	it('converts dash form to colon form', () => {
		expect(normalizeNodeId('87-3137')).toBe('87:3137');
	});

	it('leaves colon form unchanged', () => {
		expect(normalizeNodeId('87:3137')).toBe('87:3137');
	});

	it('converts nested ids', () => {
		expect(normalizeNodeId('I108-2937;84-29448')).toBe('I108:2937;84:29448');
	});
});

describe('extractVariantValues', () => {
	it('pulls the value from a single-axis variant', () => {
		expect(extractVariantValues('style=outline')).toBe('outline');
	});

	it('joins multiple axes with "-"', () => {
		expect(extractVariantValues('size=medium, state=hover')).toBe('medium-hover');
		expect(extractVariantValues('size=medium,state=hover')).toBe('medium-hover');
	});

	it('returns the raw name if no "=" is present', () => {
		expect(extractVariantValues('already-slug')).toBe('already-slug');
	});

	it('trims whitespace in values', () => {
		expect(extractVariantValues('  size = small ,  state = active  ')).toBe('small-active');
	});
});

describe('isBaseFigmaName', () => {
	it('true for `base_` prefix', () => {
		expect(isBaseFigmaName('base_sepia')).toBe(true);
	});

	it('false for plain semantic names', () => {
		expect(isBaseFigmaName('brand_primary')).toBe(false);
	});

	it('false for class-flavored names — class_ wins, not base', () => {
		expect(isBaseFigmaName('class_surface')).toBe(false);
	});
});

describe('isClassFigmaName', () => {
	it('true for `class_` prefix', () => {
		expect(isClassFigmaName('class_surface')).toBe(true);
	});

	it('false for plain semantic names', () => {
		expect(isClassFigmaName('brand_primary')).toBe(false);
	});

	it('false for base prefix', () => {
		expect(isClassFigmaName('base_sepia')).toBe(false);
	});

	it('false for `class` without trailing underscore — not the marker', () => {
		expect(isClassFigmaName('classroom')).toBe(false);
	});

	it('tolerates leading/trailing whitespace', () => {
		expect(isClassFigmaName('  class_surface  ')).toBe(true);
	});
});

describe('bareFigmaName', () => {
	it('keeps the `base_` prefix in the bare name (`base_` survives as in-name marker)', () => {
		expect(bareFigmaName('base_sepia')).toBe('base_sepia');
	});

	it('strips the `class_` prefix', () => {
		expect(bareFigmaName('class_surface')).toBe('surface');
	});

	it('passes through plain semantic names', () => {
		expect(bareFigmaName('brand_primary')).toBe('brand_primary');
	});

	it('snake-cases hierarchy slashes', () => {
		expect(bareFigmaName('Color/Brand Primary')).toBe('Color_Brand_Primary');
	});
});

describe('toCssVar', () => {
	it('produces `--name` for semantic variables', () => {
		expect(toCssVar({ figmaName: 'brand_primary' })).toBe('--brand_primary');
	});

	it('produces `--base_name` for base variables (single `--` prefix, `base_` infix preserved)', () => {
		expect(toCssVar({ figmaName: 'base_sepia' })).toBe('--base_sepia');
	});

	it('throws on class-flavored input — class has no var() reference', () => {
		expect(() => toCssVar({ figmaName: 'class_surface' })).toThrow(/class-flavored/);
	});

	it('uses pre-computed `name` when available, skipping the snake-case pass', () => {
		expect(toCssVar({ figmaName: 'whatever', name: 'override' })).toBe('--override');
	});
});

describe('toClassName', () => {
	it('strips the `class_` prefix and snake-cases the rest', () => {
		expect(toClassName({ figmaName: 'class_surface' })).toBe('surface');
		expect(toClassName({ figmaName: 'class_module_header' })).toBe('module_header');
	});

	it('uses pre-computed `name` when available', () => {
		expect(toClassName({ figmaName: 'class_whatever', name: 'override' })).toBe('override');
	});
});

describe('cssIdentifierOf', () => {
	it('returns `--foo` for semantic variables', () => {
		expect(cssIdentifierOf({ figmaName: 'brand_primary' })).toBe('--brand_primary');
	});

	it('returns `--base_foo` for base variables', () => {
		expect(cssIdentifierOf({ figmaName: 'base_sepia' })).toBe('--base_sepia');
	});

	it('returns `.foo` for class-flavored variables', () => {
		expect(cssIdentifierOf({ figmaName: 'class_surface' })).toBe('.surface');
	});
});

describe('snakeFigmaName', () => {
	it('replaces slashes / whitespace / hyphens with underscores', () => {
		expect(snakeFigmaName('Color/Brand Primary')).toBe('Color_Brand_Primary');
		expect(snakeFigmaName('floating-panel')).toBe('floating_panel');
	});

	it('trims leading and trailing underscores from edges', () => {
		expect(snakeFigmaName('___brand___')).toBe('brand');
	});
});

describe('resolveExportName', () => {
	function entry(doc: { id: string; name: string; type: string }, components?: Record<string, { componentSetId?: string }>, componentSets?: Record<string, { name: string }>) {
		return { document: doc, components, componentSets } as unknown as Parameters<typeof resolveExportName>[0];
	}

	it('COMPONENT in a set → setName + variant value', () => {
		const e = entry({ id: '87:3137', name: 'style=outline', type: 'COMPONENT' }, { '87:3137': { componentSetId: '87:3138' } }, { '87:3138': { name: 'logo-symbol' } });
		expect(resolveExportName(e)).toBe('logo-symbol-outline');
	});

	it('COMPONENT with multi-axis variant → set + joined values', () => {
		const e = entry({ id: 'X:1', name: 'size=medium, state=hover', type: 'COMPONENT' }, { 'X:1': { componentSetId: 'X:0' } }, { 'X:0': { name: 'button' } });
		expect(resolveExportName(e)).toBe('button-medium-hover');
	});

	it('COMPONENT not in a set → uses node name', () => {
		const e = entry({ id: 'X:1', name: 'standalone-icon', type: 'COMPONENT' }, { 'X:1': {} });
		expect(resolveExportName(e)).toBe('standalone-icon');
	});

	it('INSTANCE → uses node name as-is', () => {
		const e = entry({ id: '798:2390', name: 'toggle', type: 'INSTANCE' });
		expect(resolveExportName(e)).toBe('toggle');
	});

	it('VECTOR → uses node name as-is', () => {
		const e = entry({ id: 'V:1', name: 'my-vector', type: 'VECTOR' });
		expect(resolveExportName(e)).toBe('my-vector');
	});

	it('null / undefined entry → falls back to "icon"', () => {
		expect(resolveExportName(null)).toBe('icon');
		expect(resolveExportName(undefined)).toBe('icon');
	});

	it('COMPONENT whose set is referenced but missing from componentSets → falls back to node name', () => {
		const e = entry({ id: 'X:1', name: 'style=filled', type: 'COMPONENT' }, { 'X:1': { componentSetId: 'X:missing' } }, {});
		expect(resolveExportName(e)).toBe('style=filled');
	});
});
