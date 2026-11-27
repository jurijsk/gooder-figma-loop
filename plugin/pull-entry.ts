// Entry point of the `gooder-figma-loop pull` snippet. Bundled to dist/pull-snippet.js (global
// `__figmaLoopPull`); the CLI appends `return await __figmaLoopPull.run(<request>)` and an agent
// runs the result through Figma's MCP tool `use_figma`. Read-only: it builds the dump, nothing more.

import { respond, type PullRequest, type PullResponse } from '../src/pull-protocol.js';
import { buildDesignTokensDump } from './dump.js';

export async function run(request: PullRequest): Promise<PullResponse> {
	const { json } = await buildDesignTokensDump({
		fileName: request.fileName,
		loadPage: (page) => figma.setCurrentPageAsync(page),
	});
	// Figma's objects (paints, font names) may not enumerate their keys; a JSON round trip turns
	// them into plain data before they are hashed and cut into chunks.
	return respond(JSON.parse(JSON.stringify(json)), request);
}
