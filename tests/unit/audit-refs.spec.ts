import { describe, expect, it } from 'vitest';
import { auditRefs, parseComponentRef, renderAuditTable, type ComponentRef } from '../../src/audit-refs.js';

describe('parseComponentRef', () => {
	it('extracts fileKey, colon-form id, and declared name from a component-set comment', () => {
		const src = ['<script setup lang="ts">', '// Figma component-set: TagSymbol (498:2212)', '// https://www.figma.com/design/abc123/Example?node-id=498-2212', '</script>'].join('\n');
		expect(parseComponentRef('TagSymbol', src)).toEqual({ component: 'TagSymbol', fileKey: 'abc123', id: '498:2212', declaredName: 'TagSymbol' });
	});

	it('reads the declared name from the "(Figma name: X)" comment shape', () => {
		const src = '// Figma component-set 465:2579 (Figma name: MutationStatusSymbol)\n// https://www.figma.com/design/abc/x?node-id=465-2579';
		const ref = parseComponentRef('FunctionalEffectSymbol', src);
		expect(ref?.id).toBe('465:2579');
		expect(ref?.declaredName).toBe('MutationStatusSymbol');
	});

	it('returns null when there is no Figma node-id URL', () => {
		expect(parseComponentRef('Plain', '<script>const x = 1;</script>')).toBeNull();
	});

	it('falls back to the SFC name when the comment has no parseable name', () => {
		expect(parseComponentRef('Foo', '// design at https://www.figma.com/design/abc/x?node-id=1-2')?.declaredName).toBe('Foo');
	});
});

describe('auditRefs', () => {
	const refs: ComponentRef[] = [
		{ component: 'TagSymbol', fileKey: 'F', id: '1:1', declaredName: 'TagSymbol' },
		{ component: 'DesigntimeSlotPlaceholder', fileKey: 'F', id: '2:2', declaredName: 'designtime-slot-placeholder' },
		{ component: 'SidebarSummaryPanel', fileKey: 'F', id: '3:3', declaredName: 'SidebarSummaryPanel' },
		{ component: 'Gone', fileKey: 'F', id: '4:4', declaredName: 'Gone' },
	];
	const nodes: Record<string, { name: string; type: string }> = {
		'1:1': { name: 'TagSymbol', type: 'COMPONENT_SET' }, // matches SFC name
		'2:2': { name: 'designtime-slot-placeholder', type: 'COMPONENT_SET' }, // matches declared (lowercase) name
		'3:3': { name: 'Badge', type: 'COMPONENT' }, // re-id'd: Figma node is something else
		// 4:4 absent → gone
	};

	it('passes matches (by SFC or declared name), flags renamed and missing nodes', async () => {
		const result = await auditRefs(refs, (_fileKey, id) => Promise.resolve(nodes[id]));
		const byComponent = Object.fromEntries(result.rows.map((row) => [row.component, row]));
		expect(byComponent.TagSymbol!.nameOk).toBe(true);
		expect(byComponent.DesigntimeSlotPlaceholder!.nameOk).toBe(true);
		expect(byComponent.SidebarSummaryPanel!.nameOk).toBe(false);
		expect(byComponent.Gone!.status).toBe('gone');
		expect(result.problems).toHaveLength(2);
		expect(result.problems.some((p) => p.includes('SidebarSummaryPanel') && p.includes('Badge'))).toBe(true);
		expect(result.problems.some((p) => p.includes('Gone') && p.includes('GONE'))).toBe(true);
	});

	it('renders a table with a MISMATCH marker only on drifted rows', async () => {
		const table = renderAuditTable(await auditRefs(refs, (_fileKey, id) => Promise.resolve(nodes[id])));
		expect(table).toMatch(/SidebarSummaryPanel.*<= MISMATCH/);
		expect(table).toMatch(/TagSymbol(?!.*MISMATCH).*COMPONENT_SET/);
	});
});
