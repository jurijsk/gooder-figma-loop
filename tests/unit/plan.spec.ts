import { describe, expect, it } from 'vitest';
import type { GetFileNodesResponse } from '@figma/rest-api-spec';
import {
	classNameFromLayerName,
	extractCssClasses,
	extractVueHint,
	figmaNameToVueComponent,
	isPascalCaseFigmaName,
	propNameFromLayerName,
	renderPlanMarkdown,
	runPlanOnResponse,
	type PlanFinding,
	type PlanInspections,
} from '../../src/plan.js';

// --- Helpers --------------------------------------------------------------

function makeInspections(partial: Partial<PlanInspections> = {}): PlanInspections {
	return {
		existingComponents: new Set(),
		existingGlobalClasses: new Set(),
		existingIcons: new Set(),
		componentsDir: 'app/components',
		globalCssFile: 'public/css/main.css',
		iconsDir: 'app/assets/icons',
		...partial,
	};
}

// Deliberately untyped — the Figma REST response types are fussy and we only
// need a structural subset for the walker + rules.
type AnyResponse = { nodes: Record<string, unknown> };

function makeResponse(
	rootId: string,
	document: unknown,
	opts: {
		components?: Record<string, unknown>;
		componentSets?: Record<string, unknown>;
	} = {},
): GetFileNodesResponse {
	const entry = {
		document,
		components: opts.components ?? {},
		componentSets: opts.componentSets ?? {},
		styles: {},
	};
	const response: AnyResponse = { nodes: { [rootId]: entry } };
	return response as unknown as GetFileNodesResponse;
}

function findingsFor(findings: PlanFinding[], ruleId: PlanFinding['ruleId']): PlanFinding[] {
	return findings.filter((f) => f.ruleId === ruleId);
}

// --- Name-mapping helpers -------------------------------------------------

describe('figmaNameToVueComponent', () => {
	it('PascalCases kebab-case names', () => {
		expect(figmaNameToVueComponent('view-header')).toBe('ViewHeader');
		expect(figmaNameToVueComponent('context-tabs')).toBe('ContextTabs');
	});

	it('PascalCases snake_case and space-separated names', () => {
		expect(figmaNameToVueComponent('view_escape')).toBe('ViewEscape');
		expect(figmaNameToVueComponent('Context Tabs')).toBe('ContextTabs');
	});

	it('takes only the first path segment — variant suffix is stripped', () => {
		// Figma uses `set/variant` naming; the Vue mapping is one SFC per set.
		expect(figmaNameToVueComponent('button/icon-only')).toBe('Button');
		expect(figmaNameToVueComponent('icon/solid/arrow-up')).toBe('Icon');
	});

	it('preserves interior casing — only the first char of each word is forced uppercase', () => {
		// Custom-cased names like `GitHub` round-trip verbatim.
		expect(figmaNameToVueComponent('GitHub-link')).toBe('GitHubLink');
	});

	it('returns "Unnamed" for the empty / whitespace case', () => {
		expect(figmaNameToVueComponent('')).toBe('Unnamed');
		expect(figmaNameToVueComponent('   ')).toBe('Unnamed');
	});
});

describe('classNameFromLayerName', () => {
	it('extracts the class name from a `.ident` layer', () => {
		expect(classNameFromLayerName('.explorer')).toBe('explorer');
		expect(classNameFromLayerName('.view_header')).toBe('view_header');
		expect(classNameFromLayerName('.tab-button')).toBe('tab-button');
	});

	it("returns null for anything that isn't a pure class-like layer name", () => {
		expect(classNameFromLayerName('explorer')).toBeNull();
		expect(classNameFromLayerName('.')).toBeNull();
		expect(classNameFromLayerName('.123')).toBeNull();
		// Sentence starting with a period shouldn't trip it.
		expect(classNameFromLayerName('.a description of this layer')).toBeNull();
	});

	it('tolerates surrounding whitespace', () => {
		expect(classNameFromLayerName('  .main  ')).toBe('main');
	});
});

describe('propNameFromLayerName', () => {
	it('extracts the name from `{foo}` / `{snake_case}`', () => {
		expect(propNameFromLayerName('{customer_name}')).toBe('customer_name');
		expect(propNameFromLayerName('{customerName}')).toBe('customerName');
	});

	it('returns null for non-placeholder names', () => {
		expect(propNameFromLayerName('customer_name')).toBeNull();
		expect(propNameFromLayerName('{hello world}')).toBeNull(); // space invalid
		expect(propNameFromLayerName('{1abc}')).toBeNull(); // can't start with digit
	});
});

describe('extractCssClasses', () => {
	it('extracts top-level class selectors', () => {
		const css = '.foo { color: red; } .bar-baz { padding: 1rem; }';
		const classes = extractCssClasses(css);
		expect([...classes].sort()).toEqual(['bar-baz', 'foo']);
	});

	it('ignores class-like tokens inside /* comments */', () => {
		const css = `/* .ghost used to live here */ .real { color: blue; }`;
		expect([...extractCssClasses(css)]).toEqual(['real']);
	});

	it('finds classes used mid-selector (e.g. nested, combined)', () => {
		const css = '.a .b { } .c:hover { } .d.e { }';
		expect([...extractCssClasses(css)].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
	});
});

// --- Rule: component-sets -------------------------------------------------

describe('rule: component-sets', () => {
	it('flags a present PascalCase component vs a missing one', () => {
		// Two INSTANCE nodes, one for each component-set. The repo already
		// has ViewHeader.vue but not Button.vue. Both are PascalCase Figma
		// names, so the case rule routes them to the SFC-creation branch.
		const tree = {
			id: '100:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '100:2', name: 'view-header', type: 'INSTANCE', componentId: 'c1' },
				{ id: '100:3', name: 'button-instance', type: 'INSTANCE', componentId: 'c2' },
			],
		};
		const response = makeResponse('100:1', tree, {
			components: {
				c1: { key: 'k1', name: 'ViewHeader/expanded', componentSetId: 'cs1' },
				c2: { key: 'k2', name: 'Button/icon-only', componentSetId: 'cs2' },
			},
			componentSets: {
				cs1: { key: 'ks1', name: 'ViewHeader' },
				cs2: { key: 'ks2', name: 'Button/icon-only' },
			},
		});
		const report = runPlanOnResponse(response, 'FK', ['100:1'], {
			inspections: makeInspections({ existingComponents: new Set(['ViewHeader']) }),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(2);
		const byTitle = new Map(hits.map((h) => [h.title, h]));
		expect(byTitle.get('ViewHeader.vue')?.status).toBe('present');
		// `Button/icon-only` → first segment `Button` → `Button.vue`
		expect(byTitle.get('Button.vue')?.status).toBe('missing');
	});

	it('dedupes multiple instances of the same component-set', () => {
		// Two sibling instances of the same set should produce one finding,
		// not two — the tool is an inventory, not a usage count.
		const tree = {
			id: '200:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '200:2', name: 'btn1', type: 'INSTANCE', componentId: 'c1' },
				{ id: '200:3', name: 'btn2', type: 'INSTANCE', componentId: 'c1' },
				{ id: '200:4', name: 'btn3', type: 'INSTANCE', componentId: 'c1' },
			],
		};
		const response = makeResponse('200:1', tree, {
			components: { c1: { key: 'k', name: 'Button', componentSetId: 'cs' } },
			componentSets: { cs: { key: 'ks', name: 'Button' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['200:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'component-sets')).toHaveLength(1);
	});

	it('ignores instances whose component-set metadata is absent', () => {
		// Component metadata is per-root — an INSTANCE whose master lives in a
		// different file wouldn't appear in this root's `components` map. Skip.
		const tree = {
			id: '300:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '300:2', name: 'orphan', type: 'INSTANCE', componentId: 'missing-id' }],
		};
		const response = makeResponse('300:1', tree, { components: {}, componentSets: {} });
		const report = runPlanOnResponse(response, 'FK', ['300:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'component-sets')).toEqual([]);
	});

	it('reports a lowercase Figma component as "present as icon" when a matching SVG exists', () => {
		// Figma icon components (chevron-up, panel-right, etc.) live in the
		// project as SVG assets under `app/assets/icons/`, not as Vue SFCs.
		// Lowercase names are reuse-targets; matching the icon set short-
		// circuits the "no clear reuse target" branch.
		const tree = {
			id: '360:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '360:2', name: 'icon', type: 'INSTANCE', componentId: 'i1' }],
		};
		const response = makeResponse('360:1', tree, {
			components: { i1: { key: 'k', name: 'panel-right' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['360:1'], {
			inspections: makeInspections({ existingIcons: new Set(['panel-right']) }),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.status).toBe('present');
		expect(hits[0]!.title).toBe('panel-right.svg');
		expect(hits[0]!.location).toContain('icons/panel-right.svg');
	});

	it('a PascalCase Figma name routes to a Vue SFC even when an icon SVG matches', () => {
		// PascalCase is the designer's commitment to a real SFC, so the icon-
		// match short-circuit MUST NOT fire. (Lowercase + matching icon does
		// short-circuit — covered separately below.)
		const tree = {
			id: '370:1',
			name: 'root',
			type: 'INSTANCE',
			componentId: 'c1',
		};
		const response = makeResponse('370:1', tree, {
			components: { c1: { key: 'k', name: 'Button' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['370:1'], {
			inspections: makeInspections({
				existingComponents: new Set(['Button']),
				existingIcons: new Set(['button']),
			}),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits[0]!.title).toBe('Button.vue');
		expect(hits[0]!.status).toBe('present');
	});

	it('inventories standalone PascalCase components (no componentSetId) using the component name', () => {
		// Figma components without variants have no componentSetId — the
		// component itself is the identity. Without this path the tool would
		// silently skip common cases like `Minimap`, `ContextTabs`, etc.
		const tree = {
			id: '350:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '350:2', name: 'minimap', type: 'INSTANCE', componentId: 'm1' },
				{ id: '350:3', name: 'context-tabs', type: 'INSTANCE', componentId: 'm2' },
			],
		};
		const response = makeResponse('350:1', tree, {
			// Neither component has a componentSetId — standalone in Figma.
			components: {
				m1: { key: 'k1', name: 'Minimap' },
				m2: { key: 'k2', name: 'ContextTabs' },
			},
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['350:1'], {
			inspections: makeInspections({ existingComponents: new Set(['Minimap']) }),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(2);
		const byTitle = new Map(hits.map((h) => [h.title, h]));
		expect(byTitle.get('Minimap.vue')?.status).toBe('present');
		expect(byTitle.get('ContextTabs.vue')?.status).toBe('missing');
	});

	// --- Case rule: lowercase = reuse, not a new SFC ---------------------

	it('lowercase Figma name without an icon match emits a "reuse existing" missing finding', () => {
		// `agent-symbol` (lowercase) means "use an existing Vue component or
		// icon, not a new SFC". With no icon and no `[vue:X]` hint, the
		// planner surfaces the decision as a missing to-do.
		const tree = {
			id: '380:1',
			name: 'root',
			type: 'INSTANCE',
			componentId: 'a1',
		};
		const response = makeResponse('380:1', tree, {
			components: { a1: { key: 'k', name: 'agent-symbol' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['380:1'], {
			// On disk: AgentSymbol.vue happens to exist — but the lowercase
			// rename is the designer's "this isn't an SFC" signal, so the
			// planner must still flag the reuse decision as unresolved.
			inspections: makeInspections({ existingComponents: new Set(['AgentSymbol']) }),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.status).toBe('missing');
		expect(hits[0]!.title).toContain('agent-symbol');
		expect(hits[0]!.location).toContain('do NOT create a new SFC');
		expect(hits[0]!.details).toContain('no `[vue:');
	});

	it('lowercase Figma name with `[vue:X]` description hint surfaces the hint in details', () => {
		const tree = {
			id: '385:1',
			name: 'root',
			type: 'INSTANCE',
			componentId: 'a1',
		};
		const response = makeResponse('385:1', tree, {
			components: { a1: { key: 'k', name: 'chevron-right', description: '[vue:Icon] used in the explorer-group header' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['385:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.status).toBe('missing');
		expect(hits[0]!.details).toContain('[vue:Icon]');
		expect(hits[0]!.details).toContain('<Icon/>');
	});

	it('skips `.foo`-named components from the SFC inventory (they are CSS classes)', () => {
		// `.group_indicator` is both a Figma component name AND a CSS-class
		// signal. The component-sets rule must skip it so it doesn't surface
		// nonsense like `.groupIndicator.vue`; global-css-classes (handled
		// separately) emits the `.group_indicator` finding instead.
		const tree = {
			id: '390:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '390:2', name: '.group_indicator', type: 'INSTANCE', componentId: 'g1' }],
		};
		const response = makeResponse('390:1', tree, {
			components: { g1: { key: 'k', name: '.group_indicator' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['390:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'component-sets')).toEqual([]);
		// The CSS-class rule still picks up the leaf layer name (the INSTANCE
		// itself starts with `.`), so the user gets the right signal there.
		expect(findingsFor(report.findings, 'global-css-classes').map((h) => h.title)).toContain('.group_indicator');
	});
});

// --- Case-rule helpers --------------------------------------------------

describe('isPascalCaseFigmaName', () => {
	it('returns true for names starting with an uppercase ASCII letter', () => {
		expect(isPascalCaseFigmaName('Button')).toBe(true);
		expect(isPascalCaseFigmaName('ViewHeader')).toBe(true);
		expect(isPascalCaseFigmaName('  ContextTabs  ')).toBe(true);
		// Custom interior casing is preserved by figmaNameToVueComponent —
		// it just needs to start uppercase to qualify.
		expect(isPascalCaseFigmaName('GitHubLink')).toBe(true);
	});

	it('returns false for lowercase, dot-prefixed, digit-prefixed, and empty names', () => {
		expect(isPascalCaseFigmaName('button')).toBe(false);
		expect(isPascalCaseFigmaName('view-header')).toBe(false);
		expect(isPascalCaseFigmaName('.group_indicator')).toBe(false);
		expect(isPascalCaseFigmaName('1foo')).toBe(false);
		expect(isPascalCaseFigmaName('')).toBe(false);
		expect(isPascalCaseFigmaName('   ')).toBe(false);
	});
});

describe('extractVueHint', () => {
	it('returns the identifier inside `[vue:X]`', () => {
		expect(extractVueHint('[vue:Icon]')).toBe('Icon');
		expect(extractVueHint('[vue:ButtonGroup] used by …')).toBe('ButtonGroup');
		expect(extractVueHint('leading text [vue: Icon ] trailing')).toBe('Icon');
	});

	it('returns undefined when no hint or malformed', () => {
		expect(extractVueHint(undefined)).toBeUndefined();
		expect(extractVueHint('')).toBeUndefined();
		expect(extractVueHint('plain description')).toBeUndefined();
		expect(extractVueHint('[placeholder]')).toBeUndefined();
		// Empty inner identifier — not a valid hint.
		expect(extractVueHint('[vue:]')).toBeUndefined();
		// Identifier with spaces — not a single component name.
		expect(extractVueHint('[vue:Some Thing]')).toBeUndefined();
	});
});

// --- Rule: global-css-classes --------------------------------------------

describe('rule: global-css-classes', () => {
	it('flags `.foo` layers as present when the class is in the CSS', () => {
		const tree = {
			id: '400:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '400:2', name: '.explorer', type: 'FRAME' },
				{ id: '400:3', name: '.missing', type: 'FRAME' },
			],
		};
		const report = runPlanOnResponse(makeResponse('400:1', tree), 'FK', ['400:1'], {
			inspections: makeInspections({ existingGlobalClasses: new Set(['explorer']) }),
		});
		const hits = findingsFor(report.findings, 'global-css-classes');
		expect(hits.find((h) => h.title === '.explorer')?.status).toBe('present');
		expect(hits.find((h) => h.title === '.missing')?.status).toBe('missing');
	});

	it('dedupes multiple layers with the same class name', () => {
		const tree = {
			id: '500:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '500:2', name: '.main', type: 'FRAME' },
				{ id: '500:3', name: '.main', type: 'FRAME' }, // shared class
			],
		};
		const report = runPlanOnResponse(makeResponse('500:1', tree), 'FK', ['500:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'global-css-classes')).toHaveLength(1);
	});

	it("ignores layers whose name isn't a `.class`-shaped string", () => {
		const tree = {
			id: '600:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '600:2', name: 'regular layer', type: 'FRAME' },
				{ id: '600:3', name: 'app/report', type: 'FRAME' }, // no leading dot
			],
		};
		const report = runPlanOnResponse(makeResponse('600:1', tree), 'FK', ['600:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'global-css-classes')).toEqual([]);
	});
});

// --- Rule: bindable-properties -------------------------------------------

describe('rule: bindable-properties', () => {
	it('emits one finding per unique `{foo}` layer and carries the sample value', () => {
		const tree = {
			id: '700:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '700:2', name: '{customer_name}', type: 'TEXT', characters: 'FILE000X' },
				{ id: '700:3', name: '{status}', type: 'TEXT', characters: 'Draft' },
				// duplicate name in a different spot — dedupe
				{ id: '700:4', name: '{customer_name}', type: 'TEXT', characters: 'FILE000Y' },
			],
		};
		const report = runPlanOnResponse(makeResponse('700:1', tree), 'FK', ['700:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'bindable-properties');
		expect(hits).toHaveLength(2);
		const customer = hits.find((h) => h.title === 'customer_name');
		expect(customer?.status).toBe('missing');
		expect(customer?.details).toContain('FILE000X');
		expect(hits.find((h) => h.title === 'status')?.details).toContain('Draft');
	});

	it('handles a bindable property with no sample text gracefully', () => {
		const tree = {
			id: '800:1',
			name: '{icon_name}',
			type: 'VECTOR', // no `characters`
		};
		const report = runPlanOnResponse(makeResponse('800:1', tree), 'FK', ['800:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'bindable-properties');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.details).toBeUndefined();
	});
});

// --- Orchestration -------------------------------------------------------

describe('runPlanOnResponse — stats and link attachment', () => {
	it('tallies present / missing counts and attaches figmaLink per finding', () => {
		const tree = {
			id: '900:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{ id: '900:2', name: '.known', type: 'FRAME' },
				{ id: '900:3', name: '.unknown', type: 'FRAME' },
			],
		};
		const report = runPlanOnResponse(makeResponse('900:1', tree), 'FK', ['900:1'], {
			inspections: makeInspections({ existingGlobalClasses: new Set(['known']) }),
		});
		expect(report.stats.presentCount).toBe(1);
		expect(report.stats.missingCount).toBe(1);
		expect(report.stats.nodesVisited).toBe(3);
		for (const f of report.findings) {
			expect(f.figmaLink).toContain('https://www.figma.com/design/FK/');
		}
	});
});

// --- Markdown rendering --------------------------------------------------

describe('renderPlanMarkdown', () => {
	const tree = {
		id: '1000:1',
		name: 'root',
		type: 'FRAME',
		children: [
			{ id: '1000:2', name: '.explorer', type: 'FRAME' },
			{ id: '1000:3', name: '.missing', type: 'FRAME' },
			{ id: '1000:4', name: '{title}', type: 'TEXT', characters: 'Hello' },
		],
	};

	it('renders a header with file/root/summary and a section per rule', () => {
		const report = runPlanOnResponse(makeResponse('1000:1', tree), 'FK', ['1000:1'], {
			inspections: makeInspections({ existingGlobalClasses: new Set(['explorer']) }),
		});
		const md = renderPlanMarkdown(report);
		expect(md).toContain('# Figma translation plan');
		expect(md).toContain('**File:** `FK`');
		expect(md).toContain('Summary:** 1 present, 2 missing.');
		expect(md).toContain('## 🎨 Global CSS classes');
		expect(md).toContain('## 🔗 Bindable properties');
	});

	it('sorts missing items before present ones inside a rule section', () => {
		const report = runPlanOnResponse(makeResponse('1000:1', tree), 'FK', ['1000:1'], {
			inspections: makeInspections({ existingGlobalClasses: new Set(['explorer']) }),
		});
		const md = renderPlanMarkdown(report);
		const cssSection = md.split('## 🎨 Global CSS classes')[1]!.split('## ')[0]!;
		const missingIdx = cssSection.indexOf('.missing');
		const presentIdx = cssSection.indexOf('.explorer');
		expect(missingIdx).toBeGreaterThan(-1);
		expect(presentIdx).toBeGreaterThan(-1);
		expect(missingIdx).toBeLessThan(presentIdx);
	});

	it('emits "nothing to add" copy when no rule matched anything', () => {
		const emptyTree = { id: '1100:1', name: 'plain', type: 'FRAME' };
		const report = runPlanOnResponse(makeResponse('1100:1', emptyTree), 'FK', ['1100:1'], {
			inspections: makeInspections(),
		});
		const md = renderPlanMarkdown(report);
		expect(md).toContain('nothing to add');
	});

	it('uses [x] for present rows and [ ] for missing ones', () => {
		const report = runPlanOnResponse(makeResponse('1000:1', tree), 'FK', ['1000:1'], {
			inspections: makeInspections({ existingGlobalClasses: new Set(['explorer']) }),
		});
		const md = renderPlanMarkdown(report);
		expect(md).toMatch(/- \[x] \*\*\.explorer\*\*/);
		expect(md).toMatch(/- \[ ] \*\*\.missing\*\*/);
	});
});

// --- Rule: placeholder-regions ([ignore] layer name) ---------------------

describe('rule: placeholder-regions', () => {
	it('emits one finding per [ignore]-prefixed layer with figma-src in details', () => {
		const tree = {
			id: '1200:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1200:2', name: '[ignore] complex chart', type: 'FRAME' }],
		};
		const report = runPlanOnResponse(makeResponse('1200:1', tree), 'FK', ['1200:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'placeholder-regions');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.title).toBe('<Placeholder/>');
		expect(hits[0]!.status).toBe('missing');
		expect(hits[0]!.details).toContain('figma-src=');
		expect(hits[0]!.details).toContain('node-id=1200-2');
	});

	it("doesn't enumerate things inside an [ignore] subtree under any rule", () => {
		// The ignored frame contains a `.foo` layer (would normally hit
		// global-css-classes) and a `{bar}` layer (bindable-properties).
		// Both must be skipped because the subtree is a black box.
		const tree = {
			id: '1300:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '1300:2',
					name: '[ignore] thing',
					type: 'FRAME',
					children: [
						{ id: '1300:3', name: '.inner-class', type: 'FRAME' },
						{ id: '1300:4', name: '{inner_prop}', type: 'TEXT', characters: 'sample' },
					],
				},
			],
		};
		const report = runPlanOnResponse(makeResponse('1300:1', tree), 'FK', ['1300:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'global-css-classes')).toEqual([]);
		expect(findingsFor(report.findings, 'bindable-properties')).toEqual([]);
		expect(findingsFor(report.findings, 'placeholder-regions')).toHaveLength(1);
	});

	it('renders a "Placeholder regions" section in the Markdown', () => {
		const tree = {
			id: '1400:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1400:2', name: '[ignore]', type: 'FRAME' }],
		};
		const report = runPlanOnResponse(makeResponse('1400:1', tree), 'FK', ['1400:1'], {
			inspections: makeInspections(),
		});
		const md = renderPlanMarkdown(report);
		expect(md).toContain('## 🚧 Placeholder regions');
		expect(md).toContain('**<Placeholder/>**');
	});

	it('does NOT emit a placeholder-regions finding for [tbd] (lint-only signal; plan walks through transparently)', () => {
		const tree = {
			id: '1450:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1450:2', name: '[tbd] sales chart', type: 'FRAME' }],
		};
		const report = runPlanOnResponse(makeResponse('1450:1', tree), 'FK', ['1450:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'placeholder-regions')).toEqual([]);
	});

	it('enumerates classes / props inside a [tbd] subtree (plan walks through; only lint suppresses)', () => {
		// `[tbd]` is a lint-only design-gap signal. Plan must keep enumerating
		// global-css-classes, bindable-properties, etc. inside the subtree.
		const tree = {
			id: '1460:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '1460:2',
					name: '[tbd] thing',
					type: 'FRAME',
					children: [
						{ id: '1460:3', name: '.inner-class', type: 'FRAME' },
						{ id: '1460:4', name: '{inner_prop}', type: 'TEXT', characters: 'sample' },
					],
				},
			],
		};
		const report = runPlanOnResponse(makeResponse('1460:1', tree), 'FK', ['1460:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'placeholder-regions')).toEqual([]);
		expect(findingsFor(report.findings, 'global-css-classes')).toHaveLength(1);
		expect(findingsFor(report.findings, 'bindable-properties')).toHaveLength(1);
	});
});

// --- [placeholder] component-description tag -----------------------------

describe('[placeholder] component description', () => {
	it('annotates the component-sets finding as an empty shell to-do', () => {
		const tree = {
			id: '1500:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1500:2', name: 'shell', type: 'INSTANCE', componentId: 'cph' }],
		};
		const response = makeResponse('1500:1', tree, {
			components: { cph: { key: 'k', name: 'ShellThing', description: '[placeholder] not yet built' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['1500:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.title).toBe('ShellThing.vue');
		expect(hits[0]!.status).toBe('missing');
		expect(hits[0]!.details).toContain('[placeholder]');
		expect(hits[0]!.details).toContain('empty shell');
	});

	it('inherits the [placeholder] tag from the component-set description', () => {
		const tree = {
			id: '1600:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1600:2', name: 'shell-variant', type: 'INSTANCE', componentId: 'cph' }],
		};
		const response = makeResponse('1600:1', tree, {
			components: { cph: { key: 'k', name: 'Shell/variant', componentSetId: 'cs1' } },
			componentSets: { cs1: { key: 'ks', name: 'Shell', description: '[placeholder] applies to all variants' } },
		});
		const report = runPlanOnResponse(response, 'FK', ['1600:1'], {
			inspections: makeInspections(),
		});
		const hits = findingsFor(report.findings, 'component-sets');
		expect(hits[0]!.details).toContain('[placeholder]');
	});

	it('skips inventorying things inside a [placeholder] instance subtree', () => {
		// `.inner-class` and `{inner_prop}` inside the shell instance must
		// not be enumerated — the implementer creates an empty SFC.
		const tree = {
			id: '1700:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '1700:2',
					name: 'shell',
					type: 'INSTANCE',
					componentId: 'cph',
					children: [
						{ id: '1700:3', name: '.inner-class', type: 'FRAME' },
						{ id: '1700:4', name: '{inner_prop}', type: 'TEXT', characters: 'sample' },
					],
				},
			],
		};
		const response = makeResponse('1700:1', tree, {
			components: { cph: { key: 'k', name: 'Shell', description: '[placeholder]' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['1700:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'global-css-classes')).toEqual([]);
		expect(findingsFor(report.findings, 'bindable-properties')).toEqual([]);
		// The shell itself is still inventoried as a component to create.
		expect(findingsFor(report.findings, 'component-sets')).toHaveLength(1);
	});

	it('does not annotate a non-tagged component', () => {
		const tree = {
			id: '1800:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1800:2', name: 'real', type: 'INSTANCE', componentId: 'cr' }],
		};
		const response = makeResponse('1800:1', tree, {
			components: { cr: { key: 'k', name: 'Real', description: 'A real component.' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['1800:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'component-sets')[0]!.details).not.toContain('[placeholder]');
	});
});

// --- Rule: design-time-states --------------------------------------------

describe('rule: design-time-states', () => {
	it('emits a CSS-state to-do for [design-time] components, not a Vue SFC', () => {
		const tree = {
			id: '1900:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '1900:2', name: ':state', type: 'INSTANCE', componentId: 'state-c' }],
		};
		const response = makeResponse('1900:1', tree, {
			components: { 'state-c': { key: 'k', name: ':state', description: '[design-time] documents hover/active/selected' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['1900:1'], {
			inspections: makeInspections(),
		});
		// No component-sets row — design-time isn't an SFC.
		expect(findingsFor(report.findings, 'component-sets')).toEqual([]);
		// One design-time-states row instead.
		const hits = findingsFor(report.findings, 'design-time-states');
		expect(hits).toHaveLength(1);
		expect(hits[0]!.title).toContain(':state');
		expect(hits[0]!.location).toContain('CSS pseudo-classes');
	});

	it('skips inventorying things inside a [design-time] subtree', () => {
		const tree = {
			id: '2000:1',
			name: 'root',
			type: 'FRAME',
			children: [
				{
					id: '2000:2',
					name: ':state',
					type: 'INSTANCE',
					componentId: 'state-c',
					children: [
						{ id: '2000:3', name: '.hover-bg', type: 'FRAME' },
						{ id: '2000:4', name: '{label}', type: 'TEXT', characters: 'sample' },
					],
				},
			],
		};
		const response = makeResponse('2000:1', tree, {
			components: { 'state-c': { key: 'k', name: ':state', description: '[design-time]' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['2000:1'], {
			inspections: makeInspections(),
		});
		expect(findingsFor(report.findings, 'global-css-classes')).toEqual([]);
		expect(findingsFor(report.findings, 'bindable-properties')).toEqual([]);
		expect(findingsFor(report.findings, 'design-time-states')).toHaveLength(1);
	});

	it('renders a "Design-time CSS states" section in the Markdown', () => {
		const tree = {
			id: '2100:1',
			name: 'root',
			type: 'FRAME',
			children: [{ id: '2100:2', name: ':state', type: 'INSTANCE', componentId: 'state-c' }],
		};
		const response = makeResponse('2100:1', tree, {
			components: { 'state-c': { key: 'k', name: ':state', description: '[design-time]' } },
			componentSets: {},
		});
		const report = runPlanOnResponse(response, 'FK', ['2100:1'], {
			inspections: makeInspections(),
		});
		const md = renderPlanMarkdown(report);
		expect(md).toContain('Design-time CSS states');
		expect(md).toContain(':state (CSS state)');
	});
});
