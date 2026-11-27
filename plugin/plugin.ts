// gooder-figma-loop plugin entry point — see https://github.com/jurijsk/gooder-figma-loop#readme (Plugin section).
//
// Feature surfaces live in sibling modules; this file does just three things:
//   1. show the UI
//   2. mirror selection (ids + names) to the UI so contextual buttons can light up
//   3. route messages to the right feature
//
//   ./dump.ts                — Copy figma_dump.json / Copy design_tokens_raw.css
//   ./goto.ts                — Goto + Search (URL / ids / component name)
//   ./style-audit.ts         — hidden "Audit style usage" button
//   ./class-layer-sync.ts    — Sync .foo with other .foos
//   ./figma-execution.ts     — Script slot ("Run figma-execution script")

import { emitTokensCss } from '../src/raw-css-emitter.js';
import type { DesignTokens } from '../src/design-tokens.js';
import { buildDesignTokensDump, summarizeDump } from './dump.js';
import { gotoNodes, resolveSelectable, searchByName } from './goto.js';
import { buildStyleAudit } from './style-audit.js';
import { isClassLayer, runClassLayerSync } from './class-layer-sync.js';
import * as execution from './figma-execution.js';

(async () => {
	figma.showUI(__html__, { width: 320, height: 300, themeColors: true });

	// Re-set every run so manifest label/description changes aren't pinned to the first run.
	figma.root.setRelaunchData({ open: 'Re-extract design tokens via the gooder-figma-loop plugin.' });

	/* The UI joins these ids with commas — that form is directly consumable
	 * by the gooder-figma-loop CLI as both `--ids <list>` and a trailing positional.
	 * `names` is sent parallel to `ids` so the UI can detect contextual
	 * triggers (e.g. enable the class-layer sync when the sole selection
	 * has a `.`-prefixed name) without round-tripping back to the sandbox. */
	function pushSelection() {
		const sel = figma.currentPage.selection;
		const ids = sel.map((n) => n.id);
		const names = sel.map((n) => n.name);
		figma.ui.postMessage({ type: 'selection', ids, names });
	}
	pushSelection();

	/* A queued script declares a title and a description; the empty placeholder does
	 * not, so the panel enables its Run button only when there is something to run,
	 * and shows the description above it. */
	const script = execution as unknown as { figmaExecutionTitle?: string; figmaExecutionDescription?: string };
	figma.ui.postMessage({ type: 'script', title: script.figmaExecutionTitle ?? null, description: script.figmaExecutionDescription ?? null });
	figma.on('selectionchange', pushSelection);

	/* Compute on demand — not at startup. The user can change variables /
	 * styles in Figma while the plugin window is open, so each click
	 * re-fetches and re-builds; otherwise the copied output would silently
	 * lag behind the file. */
	figma.ui.onmessage = async (msg) => {
		if (!msg) return;
		if (msg.type === 'goto') {
			const ids = Array.isArray(msg.ids) ? (msg.ids as string[]) : [];
			try {
				const r = await gotoNodes(ids);
				figma.ui.postMessage({ type: 'goto-result', ...r });
			} catch (e) {
				console.error('gooder-figma-loop goto failed:', e);
				figma.ui.postMessage({ type: 'goto-result', error: e instanceof Error ? e.message : String(e) });
			}
			return;
		}
		if (msg.type === 'class-sync') {
			/* Route a single-selection dot-prefixed layer to the sync
			 * module. The UI only enables its trigger button when the
			 * current selection looks like a class layer; we re-validate
			 * here so a stale message (selection changed between click and
			 * delivery) returns a clean error instead of running on the
			 * wrong node. */
			const id = typeof msg.id === 'string' ? msg.id : '';
			try {
				const node = id ? await resolveSelectable(id) : null;
				if (!node) {
					figma.ui.postMessage({ type: 'result', kind: 'class-sync', error: 'Selected layer not found' });
					return;
				}
				if (!isClassLayer(node)) {
					figma.ui.postMessage({ type: 'result', kind: 'class-sync', error: `Layer "${node.name}" is not a class layer (name must start with .)` });
					return;
				}
				const r = await runClassLayerSync(node);
				if (r.ok) {
					figma.ui.postMessage({ type: 'result', kind: 'class-sync', summary: r.summary, content: r.content });
				} else {
					figma.ui.postMessage({ type: 'result', kind: 'class-sync', error: r.error });
				}
			} catch (e) {
				console.error('gooder-figma-loop class-sync failed:', e);
				figma.ui.postMessage({ type: 'result', kind: 'class-sync', error: e instanceof Error ? e.message : String(e) });
			}
			return;
		}
		if (msg.type === 'execute') {
			/* The script changes the file, so the plugin saves a named checkpoint
			 * before running it — scripts don't have to. The summary goes to the
			 * status line and the console, where the user copies it back to the agent. */
			try {
				const title = script.figmaExecutionTitle ?? 'figma-execution script';
				const checkpoint = await figma.saveVersionHistoryAsync(`Before: ${title}`, script.figmaExecutionDescription ?? '');
				const result = await execution.figmaExecute(figma.currentPage.selection);
				const summary = `Checkpoint "Before: ${title}" saved${checkpoint ? ` (${checkpoint.id})` : ''}. ${result}`;
				console.log(summary);
				figma.ui.postMessage({ type: 'result', kind: 'execute', summary });
			} catch (e) {
				console.error('gooder-figma-loop figma-execution failed:', e);
				figma.ui.postMessage({ type: 'result', kind: 'execute', error: e instanceof Error ? e.message : String(e) });
			}
			return;
		}
		if (msg.type === 'search') {
			const rawQuery = typeof msg.query === 'string' ? msg.query : '';
			const query = rawQuery.trim();
			try {
				const matches = await searchByName(query);
				figma.ui.postMessage({ type: 'search-result', query, matches });
			} catch (e) {
				console.error('gooder-figma-loop search failed:', e);
				figma.ui.postMessage({ type: 'search-result', query, matches: [], error: e instanceof Error ? e.message : String(e) });
			}
			return;
		}
		if (msg.type !== 'request') return;
		const kind = msg.kind as 'json' | 'css' | 'audit';
		if (kind === 'audit') {
			try {
				const content = await buildStyleAudit();
				console.log('=== style-usage-audit BEGIN ===');
				console.log(content);
				console.log('=== style-usage-audit END ===');
				const lines = content.split('\n');
				const totalLine = lines.find((l) => l.startsWith('Total style bindings:')) ?? '';
				figma.ui.postMessage({ type: 'result', kind, content, summary: totalLine || 'audit done' });
			} catch (e) {
				console.error('gooder-figma-loop audit failed:', e);
				figma.ui.postMessage({ type: 'result', kind, error: e instanceof Error ? e.message : String(e) });
			}
			return;
		}
		try {
			const dump = await buildDesignTokensDump();
			for (const w of dump.kebabWarnings) {
				console.warn(`[kebab-named-variable] ${w.figmaName} — bare \`${w.bareBefore}\` should be \`${w.bareAfter}\` (rename in Figma; '-' isn't allowed in variable names)`);
			}
			const summary = summarizeDump(dump);
			if (kind === 'json') {
				const content = JSON.stringify(dump.json, null, '\t');
				console.log('=== figma_dump.json BEGIN ===');
				console.log(content);
				console.log('=== figma_dump.json END ===');
				figma.ui.postMessage({ type: 'result', kind, content, summary });
			} else if (kind === 'css') {
				const content = emitTokensCss(dump.json as unknown as DesignTokens);
				console.log('=== design_tokens_raw.css BEGIN ===');
				console.log(content);
				console.log('=== design_tokens_raw.css END ===');
				figma.ui.postMessage({ type: 'result', kind, content, summary });
			}
		} catch (e) {
			console.error(`gooder-figma-loop ${kind} build failed:`, e);
			figma.ui.postMessage({ type: 'result', kind, error: e instanceof Error ? e.message : String(e) });
		}
	};
})();
