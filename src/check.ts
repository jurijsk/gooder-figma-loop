/**
 * Prerequisites guard.
 *
 * Every gooder-figma-loop entry point that reads `process.env.FIGMA_*` or `figma_dump.json` calls `ensurePrerequisitesOrExit` before doing work. If a required file is missing, a stub is created at the
 * canonical path (so the user doesn't have to rename anything) and the process exits non-zero with instructions. Subsequent runs find the stub and surface the same "still a stub" message until the
 * user fills in real data.
 *
 * The stubs are deliberately minimal:
 *
 * - `.env` — empty `FIGMA_LOOP_TOKEN=` / `FIGMA_FILE_KEY=` placeholders + the optional `FIGMA_LOOP_TEMP_DIR`
 * - `figma_dump.json` — JSON with `_stub: true` so `loadDesignTokens` throws `DesignTokensStubError`, which command wrappers can format nicely instead of letting a malformed-JSON error bubble out.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { figmaLoopTempDir } from './design-tokens.js';

// Re-export so callers that handle prerequisites also get the stub-detection error class.
export { DesignTokensStubError } from './design-tokens.js';

const REPLACE_INSTRUCTIONS =
	'replace by running `gooder-figma-loop pull` through an agent connected to Figma\'s MCP server, or the gooder-figma-loop plugin in Figma Desktop (Plugins → Development → gooder-figma-loop → "Copy figma_dump.json" → paste).';

const ENV_STUB_TEMPLATE = `# gooder-figma-loop — environment variables.
# See https://github.com/jurijsk/gooder-figma-loop#readme for the full setup walkthrough.

# Personal access token from https://www.figma.com/developers/api#access-tokens
# Required scope: file_content:read. Optional, Enterprise-only and not-yet-used
# scopes: https://github.com/jurijsk/gooder-figma-loop#readme, "Scopes to grant".
FIGMA_LOOP_TOKEN=

# File key from the Figma URL — the segment after /design/ before the next slash.
FIGMA_FILE_KEY=

# Optional: directory for figma_dump.json, lint/plan reports, and --keep raw
# Figma API dumps. Relative paths resolve against process.cwd(). Default: tmp/
FIGMA_LOOP_TEMP_DIR=tmp
`;

const DUMP_STUB_OBJECT = {
	_stub: true,
	_instructions: REPLACE_INSTRUCTIONS,
	_generatedAt: '1970-01-01T00:00:00.000Z',
	source: { fileName: '(stub)' },
	collections: {},
	variables: {},
	styles: {},
};

export interface PrereqRequirements {
	/** Need a populated `.env` with non-empty `FIGMA_LOOP_TOKEN` + `FIGMA_FILE_KEY`. */
	env?: boolean;
	/** Need a non-stub `figma_dump.json`. */
	dump?: boolean;
}

export interface PrereqStatus {
	envPath: string;
	envExists: boolean;
	envCreated: boolean;
	envMissingKeys: string[];
	dumpPath: string;
	dumpExists: boolean;
	dumpCreated: boolean;
	dumpIsStub: boolean;
}

/**
 * Inspect the project for gooder-figma-loop prerequisites and create stubs for missing files. Pure-ish — does write to disk when stubs are needed, but doesn't print, throw, or exit. Caller decides what to
 * do with the result.
 */
export function checkPrerequisites(req: PrereqRequirements = {}): PrereqStatus {
	const cwd = process.cwd();
	const envPath = resolve(cwd, '.env');
	const dumpPath = resolve(figmaLoopTempDir(), 'figma_dump.json');

	let envExists = existsSync(envPath);
	let envCreated = false;
	const envMissingKeys: string[] = [];

	if (req.env) {
		if (!envExists) {
			writeFileSync(envPath, ENV_STUB_TEMPLATE);
			envExists = true;
			envCreated = true;
			envMissingKeys.push('FIGMA_LOOP_TOKEN', 'FIGMA_FILE_KEY');
		} else {
			// Validate `FIGMA_LOOP_TOKEN` only — `FIGMA_FILE_KEY` has fallback
			// paths (the `--file` flag, or a Figma URL prompted via `ask`), so an
			// empty value isn't a hard failure here. Check the live process.env
			// first (already loaded by `--env-file=.env`) before scanning the
			// file textually — without the fallback, every iteration after the
			// user edits .env would still report the key missing because
			// process.env caches the startup values.
			for (const key of ['FIGMA_LOOP_TOKEN']) {
				const live = process.env[key];
				if (live && live.trim()) continue;
				const fileValue = readEnvKey(envPath, key);
				if (!fileValue) envMissingKeys.push(key);
			}
		}
	}

	let dumpExists = existsSync(dumpPath);
	let dumpCreated = false;
	let dumpIsStub = false;

	if (req.dump) {
		if (!dumpExists) {
			mkdirSync(figmaLoopTempDir(), { recursive: true });
			writeFileSync(dumpPath, JSON.stringify(DUMP_STUB_OBJECT, null, 2) + '\n');
			dumpExists = true;
			dumpCreated = true;
			dumpIsStub = true;
		} else {
			try {
				const parsed = JSON.parse(readFileSync(dumpPath, 'utf8')) as { _stub?: boolean };
				dumpIsStub = parsed._stub === true;
			} catch {
				/* unparseable JSON — leave dumpIsStub false; loadDesignTokens will surface the parse error */
			}
		}
	}

	return { envPath, envExists, envCreated, envMissingKeys, dumpPath, dumpExists, dumpCreated, dumpIsStub };
}

function readEnvKey(envPath: string, key: string): string | undefined {
	const raw = readFileSync(envPath, 'utf8');
	const re = new RegExp(`^${key}=(.*)$`, 'm');
	const m = re.exec(raw);
	if (!m) return undefined;
	const value = m[1]!.trim();
	return value.length > 0 ? value : undefined;
}

/** Format a `PrereqStatus` into stderr-ready lines + an `ok` flag. */
export function renderPrereqMessages(status: PrereqStatus, req: PrereqRequirements): { lines: string[]; ok: boolean } {
	const lines: string[] = [];
	let ok = true;

	if (req.env) {
		if (status.envCreated) {
			lines.push(`✗ .env created at ${status.envPath}`);
			lines.push(`  Edit it to fill in: ${status.envMissingKeys.join(', ')}.`);
			ok = false;
		} else if (status.envMissingKeys.length > 0) {
			lines.push(`✗ .env at ${status.envPath} missing values: ${status.envMissingKeys.join(', ')}`);
			lines.push(`  Edit the file to fill them in.`);
			ok = false;
		} else {
			lines.push(`✓ .env (${status.envPath})`);
		}
	}

	if (req.dump) {
		if (status.dumpCreated) {
			lines.push(`✗ figma_dump.json stub created at ${status.dumpPath}`);
			lines.push(`  ${REPLACE_INSTRUCTIONS}`);
			ok = false;
		} else if (status.dumpIsStub) {
			lines.push(`✗ figma_dump.json at ${status.dumpPath} is still a stub`);
			lines.push(`  ${REPLACE_INSTRUCTIONS}`);
			ok = false;
		} else {
			lines.push(`✓ figma_dump.json (${status.dumpPath})`);
		}
	}

	if (!ok) {
		lines.push('');
		lines.push('See https://github.com/jurijsk/gooder-figma-loop#readme for the full setup walkthrough.');
	}

	return { lines, ok };
}

/**
 * The canonical guard: check prerequisites, print messages to stderr (or stdout for the all-OK lines), and exit 1 if anything is missing. Returns silently when everything is in place. Use this at the
 * top of any entry point that reads env vars or the dump.
 */
export function ensurePrerequisitesOrExit(req: PrereqRequirements): void {
	const status = checkPrerequisites(req);
	const { lines, ok } = renderPrereqMessages(status, req);
	const out = ok ? process.stdout : process.stderr;
	for (const line of lines) out.write(`${line}\n`);
	if (!ok) process.exit(1);
}
