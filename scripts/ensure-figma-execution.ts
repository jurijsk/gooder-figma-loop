/// <reference types="node" />

// Scaffolds `plugin/figma-execution.ts` when it is absent, so the plugin build (and therefore a
// fresh `npm install`) succeeds. That file is the ad-hoc "Execute" script slot: it is `.gitignored`
// (a constantly-changing one-off scratch script), so it is missing from every clone — yet
// `plugin.ts` imports `figmaExecute` from it, so `build:plugin` needs *some* compilable module.
//
// Writes a no-op stub ONLY when the file does not exist — a developer's local scratch is never
// clobbered, and because the path stays in `.gitignore`, neither the stub nor later edits are
// tracked. Runs as `prebuild:plugin` under plain Node (Node ≥ 22.18 strips the type annotations).

import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'figma-execution.ts');

if (existsSync(target)) process.exit(0);

const stub = `// Auto-scaffolded no-op stub for the ad-hoc "Execute" script slot (see plugin.ts).
// This file is .gitignored; replace the body with your one-off Figma script. It is only
// generated when absent (e.g. a fresh clone), so your local edits are never overwritten.
export async function figmaExecute(_selection: readonly SceneNode[]): Promise<string> {
	return 'figma-execution: no-op stub — replace with your ad-hoc script';
}
`;

writeFileSync(target, stub);
console.log('[gooder-figma-loop] scaffolded plugin/figma-execution.ts (no-op stub — was absent on this checkout)');
