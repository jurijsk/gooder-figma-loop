import { describe, expect, it } from 'vitest';
import { normalizeHex, parsePaletteCss } from '../../src/palette.js';

describe('normalizeHex', () => {
	it('expands 3-digit hex to 6-digit and uppercases', () => {
		expect(normalizeHex('#abc')).toBe('#AABBCC');
		expect(normalizeHex('#fff')).toBe('#FFFFFF');
	});

	it('uppercases 6-digit hex', () => {
		expect(normalizeHex('#e9483d')).toBe('#E9483D');
	});

	it('rejects alpha (8-digit) hex and non-hex values', () => {
		expect(normalizeHex('#e9483d80')).toBeNull();
		expect(normalizeHex('rgb(1,2,3)')).toBeNull();
		expect(normalizeHex('var(--foo)')).toBeNull();
		expect(normalizeHex('1rem')).toBeNull();
	});
});

describe('parsePaletteCss — basic indexing', () => {
	it('indexes direct hex declarations and uppercases the key', () => {
		const p = parsePaletteCss(`
			:root {
			  --base_brand_red: #e9483d;
			  --ns_pure_black:  #000000;
			}
		`);
		expect(p.suggestFor('#E9483D')).toEqual(['--base_brand_red']);
		expect(p.suggestFor('#000000')).toEqual(['--ns_pure_black']);
	});

	it('resolves var(--other) references transitively', () => {
		const p = parsePaletteCss(`
			:root {
			  --base_brand_red: #e9483d;
			  --brand_primary:  var(--base_brand_red);
			  --ui_decoration:  var(--base_brand_red);
			}
		`);
		// Semantic tokens are preferred over the base they resolve to.
		expect(p.suggestFor('#E9483D')).toEqual(['--brand_primary', '--ui_decoration', '--base_brand_red']);
	});

	it('handles a chain of references', () => {
		const p = parsePaletteCss(`
			:root {
			  --base_black:     #242424;
			  --semantic_black: var(--base_black);
			  --alias_black:    var(--semantic_black);
			}
		`);
		expect(p.suggestFor('#242424')).toEqual(['--alias_black', '--semantic_black', '--base_black']);
	});

	it('drops entries pointing at unresolved variables', () => {
		const p = parsePaletteCss(`
			:root {
			  --orphan: var(--does_not_exist);
			}
		`);
		expect(p.suggestFor('#000000')).toEqual([]);
		expect(p.size).toBe(0);
	});

	it('breaks reference cycles instead of looping forever', () => {
		const p = parsePaletteCss(`
			:root {
			  --a: var(--b);
			  --b: var(--a);
			}
		`);
		expect(p.size).toBe(0);
	});

	it('skips non-color declarations (sizes, fonts, gradients)', () => {
		const p = parsePaletteCss(`
			:root {
			  --body_size: 1rem;
			  --font_ui: "Segoe UI";
			  --grad: linear-gradient(#fff, #000);
			  --base_white: #ffffff;
			}
		`);
		expect(p.size).toBe(1);
		expect(p.suggestFor('#FFFFFF')).toEqual(['--base_white']);
	});

	it('ignores content inside /* … */ comments', () => {
		const p = parsePaletteCss(`
			/* --base_ghost: #ffffff; — inside a comment, must not leak */
			:root {
			  --base_black: #242424;
			}
		`);
		expect(p.suggestFor('#FFFFFF')).toEqual([]);
		expect(p.suggestFor('#242424')).toEqual(['--base_black']);
	});
});

describe('parsePaletteCss — name-preference ordering', () => {
	// A single hex with all three tiers of tokens pointing at it should
	// surface semantic first, ns second, base last — matching the project rule
	// "never consume --base_* directly in component CSS".
	const css = `
		:root {
		  --base_black:      #242424;
		  --ui_control_text: var(--base_black);
		  --ns_ink:          #242424;
		}
	`;

	it('puts semantic tokens first, ns second, base last', () => {
		expect(parsePaletteCss(css).suggestFor('#242424')).toEqual(['--ui_control_text', '--ns_ink', '--base_black']);
	});

	it('alphabetizes within the same tier', () => {
		const p = parsePaletteCss(`
			:root {
			  --zeta_alias: #aaa;
			  --alpha_alias: #aaa;
			}
		`);
		expect(p.suggestFor('#AAAAAA')).toEqual(['--alpha_alias', '--zeta_alias']);
	});
});

describe('parsePaletteCss — returns independent arrays', () => {
	it('does not share its internal array between calls', () => {
		const p = parsePaletteCss(`:root { --x: #ffffff; }`);
		const first = p.suggestFor('#FFFFFF');
		first.push('mutated');
		expect(p.suggestFor('#FFFFFF')).toEqual(['--x']);
	});
});
