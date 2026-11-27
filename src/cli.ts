#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { createFigmaClient, FigmaClient, type FigmaClientOptions } from './client.js';
import { exportNodesAsSvg } from './assets.js';
import { normalizeNodeId } from './naming.js';
import { explainFigmaApiError, FigmaApiError } from './errors.js';
import { isFigmaUrl, looksLikeNodeIds, parseFigmaUrl } from './urls.js';
import { lintNodes, renderReportMarkdown, RULES } from './lint.js';
import { parsePaletteCss, type Palette } from './palette.js';
import { createTokenIndex, defaultDesignTokensPath, figmaLoopTempDir, loadDesignTokens, type TokenIndex } from './design-tokens.js';
import { canonicalizeStyleRefs, normalizeKebabLayerClassNames, type LayerClassRewrite } from './blueprint.js';
import { checkPrerequisites, renderPrereqMessages } from './check.js';
import { applyCompactionRules } from './blueprint-compact.js';
import { extractCssClasses, planNodes, renderPlanMarkdown, type PlanInspections } from './plan.js';
import { auditRefs, collectComponentRefs, renderAuditTable, type ComponentRef, type ResolvedNode } from './audit-refs.js';
import { runPull } from './pull.js';
import { groupCommentThreads, renderCommentThreads } from './comments.js';
import { readdir } from 'node:fs/promises';

const HELP = `gooder-figma-loop — Figma REST API helper

Usage:
  gooder-figma-loop <command> [options] [<url-or-ids>]

The last positional may be either a Figma URL (from which the file key and
node ids are extracted) or a comma-separated list of node ids. If neither
ids nor a URL are provided and stdin is a TTY, you are prompted for one.

Commands:
  export-svg    Render Figma nodes as SVG and save to a directory.
  blueprint     Fetch nodes as JSON. Writes to tmp/<stamp>-blueprint-<name>-<id>.json
                and prints the path (use --stdout to emit the body, or
                --out <path> for a custom location). Style references are
                rewritten in place from REST's <page>:<node> form to the
                canonical S:<hash> form so consumers can look them up
                directly in figma_dump.json without a per-call bridge.
                Variable ids already match between REST and the registry,
                so they pass through unchanged.
  variables     Fetch local variables (design tokens) as JSON. Writes to
                tmp/<stamp>-variables.json and prints the path (--stdout
                / --out <path> overrides apply, same as blueprint).
                NOTE: requires Enterprise — 403s on non-Enterprise files.
                Use the gooder-figma-loop plugin's tmp/figma_dump.json instead.
  components    Fetch the component catalog as JSON. Same sink rules.
  component-sets  Fetch the component-set catalog as JSON. Same sink rules.
  styles        Fetch published styles as JSON. Same sink rules.
  lint          Lint a node subtree for design-token hygiene. Writes a
                Markdown report to tmp/<stamp>-lint-<name>-<id>.md and prints the
                path (use --stdout to emit the report instead). Exits 1 if
                any error-severity finding is produced.
  plan          Figma → Vue translation plan. Enumerates the Vue SFCs,
                global CSS classes, and bindable properties the subtree
                implies (per conventions in figma.instructions.md), cross-
                referenced against app/components/ and public/css/main.css.
                Writes Markdown to tmp/<stamp>-plan-<name>-<id>.md. Exits 1 when
                anything is missing.
  audit-refs    Reverse of plan (code → Figma). Scans app/components/*.vue for
                their Figma node-id comments and verifies each node still
                exists and its name still matches the SFC — catches ids that
                rot when a designer renames / deletes / re-ids a component.
                Takes NO node-id (it reads the codebase); file keys come from
                each component's own comment. Prints a table; exits 1 on any
                missing/mismatched ref, so it can gate CI.
  check         Verify project prerequisites — .env (with FIGMA_LOOP_TOKEN +
                FIGMA_FILE_KEY) and tmp/figma_dump.json. Creates stubs at the
                canonical paths when missing, then exits 1 with instructions.
                Other commands run this implicitly before doing work that
                needs the env or the dump.
  pull          Refresh tmp/figma_dump.json from Figma through an agent that
                has Figma's MCP server (no plugin, no token). Runs in rounds:
                each run either finishes or prints the next step — a snippet
                for the MCP tool use_figma and the file to save its result to —
                after which the agent runs pull again. Only what changed in
                Figma is fetched.
  comments      Read and answer the file's comment threads:
                  comments [list]               open threads, newest first
                  comments reply <id> <text>    reply to a thread's root comment
                  comments react <id> [emoji]   react (default :white_check_mark:)
                  comments unreact <id> [emoji] remove that reaction
                  comments delete <id>          delete a comment of the token's owner
                A Figma URL anywhere in the arguments sets the file. Replies and
                reactions post as the token's owner. Figma offers no way to
                resolve a thread through its API; that stays a person's click.

Common options:
  --file <key>       Figma file key (required unless FIGMA_FILE_KEY is set).
  --ids <a,b,c>      Comma-separated node ids (accepts "a:b" or "a-b" forms).
  --out <path>       Output file (JSON commands) or directory (export-svg).
  --token <token>    API token (defaults to FIGMA_LOOP_TOKEN env var).
  --keep             Save every raw Figma JSON response to
                     tmp/ for debugging.
  --debug            Print per-file transform details on stderr.
                     Implied by --keep.
  --help, -h         Show this help.

Output conventions:
  stdout  is one written file path per line, printed after all work completes.
          Pipe-friendly: npm run figma -- export-svg ... | xargs ...
  stderr  carries warnings and (with --debug or --keep) transform details.

export-svg options:
  --scale <n>              Image scale factor (default 1).
  --absolute-bounds        Pass use_absolute_bounds=true.
  --transform <mode>       Rewrite colors + strip width/height + flatten empty
                           groups using node metadata. Modes: auto (monotone →
                           currentColor), currentColor, cssVar, off.
                           Style names with " | tech" suffix are rejected.

lint options:
  --suppress <ids>         Comma-separated rule ids to skip (see list below).
                           Example: --suppress default-layer-name,unbound-fill
  --stdout                 Print the Markdown report to stdout instead of
                           writing it to tmp/<stamp>-lint-<name>-<id>.md. Useful
                           for piping into other tools.
  --palette <path>         CSS file to parse for design-token color
                           suggestions. Defaults to auto-detecting
                           public/css/design_tokens.css by walking up from
                           the current directory.
  --no-palette             Skip palette loading even when one is available
                           (suppresses "Suggested: var(--…)" hints).
  Rules:
    default-layer-name  Layers renamed from Figma defaults ("Frame 42", etc.).
    kebab-named-variable     Local variables must use snake_case (no "-") in their Figma source name.
    class-with-alias         A \`class_\`-prefixed variable should hold a literal hex, not alias another variable.
    kebab-named-global-class ".foo-bar" layer names should be ".foo_bar" — blueprint/plan auto-rewrite, lint warns.
    unbound-fill        SOLID fills bound to a variable or paint style.
    unbound-stroke      SOLID strokes bound to a variable or paint style.
    unbound-text-style  TEXT nodes use a text style.
    design-time-style   No "| tech" design-time paint/text styles on shipped layers.
    design-time-variable Same, for variables (often defined in library files).
    replace-not-overridden  "[replace]" placeholders must be overridden at concrete usages.
    pending-design-gap  Layers named "[tbd]" surface as a single warning; other lint rules suppressed in subtree (lint-only — plan/code walk through transparently).

plan options:
  --stdout                 Print the Markdown plan to stdout instead of
                           writing it to tmp/<stamp>-plan-<name>-<id>.md.
  --components-dir <path>  Directory to grep for existing Vue SFCs.
                           Default: <project-root>/app/components.
  --global-css <path>      Global stylesheet to parse for existing .foo
                           classes. Default: <project-root>/public/css/main.css.
  Rules:
    component-sets        Every Figma component-set → app/components/<name>.vue.
    global-css-classes    Every ".foo" layer → a class in public/css/main.css.
    bindable-properties   Every "{foo}" layer → a Vue prop / binding.

comments options:
  --all                    List resolved threads too.
  --out <path>             Write the threads as JSON instead of listing them.

pull options:
  --raw-css <path>         Also rewrite this design_tokens_raw.css mirror when
                           the dump changes.
  --restart                Abandon an unfinished pull and start a new one.
  The file key comes from a trailing Figma URL, --file, or FIGMA_FILE_KEY.

Environment:
  FIGMA_LOOP_TOKEN   Personal access token (required).
  FIGMA_FILE_KEY       Optional default file key.
  FIGMA_LOOP_FLAGS   Optional default flags prepended to argv. User-supplied
                       flags on the command line override these. Quote values
                       that contain spaces. Example: --transform auto --debug

Examples:
  gooder-figma-loop export-svg --out app/assets/icons \\
    'https://www.figma.com/design/abc123/Example?node-id=94-11005'
  gooder-figma-loop export-svg --file abc123 --out app/assets/icons 94-11005,87-3137
  gooder-figma-loop variables --file abc123 --out tmp/variables.json
  gooder-figma-loop blueprint --file abc123 750-2556
`;

export interface ParsedCli {
	command?: string;
	file?: string;
	ids?: string[];
	out?: string;
	token?: string;
	scale?: number;
	absoluteBounds?: boolean;
	transform?: 'auto' | 'currentColor' | 'cssVar' | 'off';
	suppress?: string[];
	stdout?: boolean;
	palette?: string;
	noPalette?: boolean;
	componentsDir?: string;
	globalCss?: string;
	/** File name from a trailing Figma URL. */
	fileName?: string;
	rawCss?: string;
	restart?: boolean;
	/** `comments` only: the action and its arguments, after the command. */
	commentArgs?: string[];
	all?: boolean;
	keep: boolean;
	debug: boolean;
	help: boolean;
	errors: string[];
}

/** Shell-ish tokenizer for `FIGMA_LOOP_FLAGS`. Handles `"…"` and `'…'` quoting, otherwise splits on whitespace. Empty/undefined input returns an empty array. */
export function tokenizeEnvFlags(raw: string | undefined): string[] {
	if (!raw) return [];
	const tokens: string[] = [];
	const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(raw)) !== null) {
		tokens.push(m[1] ?? m[2] ?? m[3] ?? '');
	}
	return tokens;
}

export function parseCli(argv: string[]): ParsedCli {
	const result: ParsedCli = { help: false, keep: false, debug: false, errors: [] };
	try {
		const { values, positionals } = parseArgs({
			args: argv,
			options: {
				file: { type: 'string' },
				ids: { type: 'string' },
				out: { type: 'string' },
				token: { type: 'string' },
				scale: { type: 'string' },
				'absolute-bounds': { type: 'boolean' },
				transform: { type: 'string' },
				suppress: { type: 'string' },
				stdout: { type: 'boolean' },
				palette: { type: 'string' },
				'no-palette': { type: 'boolean' },
				'components-dir': { type: 'string' },
				'global-css': { type: 'string' },
				'raw-css': { type: 'string' },
				restart: { type: 'boolean' },
				all: { type: 'boolean' },
				keep: { type: 'boolean' },
				debug: { type: 'boolean' },
				help: { type: 'boolean', short: 'h' },
			},
			allowPositionals: true,
			strict: true,
		});
		result.command = positionals[0];
		result.file = values.file;
		result.out = values.out;
		result.token = values.token;
		result.help = Boolean(values.help);
		result.keep = Boolean(values.keep);
		result.debug = Boolean(values.debug);
		if (values.stdout) result.stdout = true;
		if (typeof values.palette === 'string') result.palette = values.palette;
		if (values['no-palette']) result.noPalette = true;
		if (typeof values['components-dir'] === 'string') result.componentsDir = values['components-dir'];
		if (typeof values['global-css'] === 'string') result.globalCss = values['global-css'];
		if (typeof values['raw-css'] === 'string') result.rawCss = values['raw-css'];
		if (values.restart) result.restart = true;
		if (values.all) result.all = true;
		if (values.ids) {
			result.ids = values.ids
				.split(',')
				.map((s) => normalizeNodeId(s.trim()))
				.filter(Boolean);
		}
		if (values.scale !== undefined) {
			const n = Number(values.scale);
			if (!Number.isFinite(n) || n <= 0) result.errors.push('--scale must be a positive number');
			else result.scale = n;
		}
		if (values['absolute-bounds']) result.absoluteBounds = true;
		if (values.suppress) {
			result.suppress = values.suppress
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		}

		// Trailing positional: URL or bare ids. Explicit flags (--file, --ids)
		// already set above win over it (classic last-wins argv order would be
		// confusing here because the URL is a single opaque token).
		const trailing = positionals.slice(1).find(Boolean);
		if (result.command === 'comments') {
			// The words after `comments` are an action and its arguments (a reply's text among them), not node ids.
			const args: string[] = [];
			for (const arg of positionals.slice(1)) {
				const info = isFigmaUrl(arg) ? parseFigmaUrl(arg) : null;
				if (!info) {
					args.push(arg);
					continue;
				}
				if (!result.file) result.file = info.fileKey;
				if (info.fileName) result.fileName = info.fileName;
			}
			result.commentArgs = args;
		} else if (trailing !== undefined) {
			if (isFigmaUrl(trailing)) {
				const info = parseFigmaUrl(trailing);
				if (info) {
					if (!result.file) result.file = info.fileKey;
					if (info.fileName) result.fileName = info.fileName;
					if (info.nodeIds.length && !result.ids?.length) result.ids = info.nodeIds;
				} else {
					result.errors.push(`Could not parse Figma URL: ${trailing}`);
				}
			} else if (looksLikeNodeIds(trailing)) {
				if (!result.ids?.length) {
					result.ids = trailing
						.split(',')
						.map((s) => normalizeNodeId(s.trim()))
						.filter(Boolean);
				}
			} else {
				result.errors.push(`Trailing argument is neither a Figma URL nor a node id: ${trailing}`);
			}
		}

		if (values.transform !== undefined) {
			const allowed = ['auto', 'currentColor', 'cssVar', 'off'] as const;
			type Allowed = (typeof allowed)[number];
			const v = values.transform as string;
			if ((allowed as readonly string[]).includes(v)) {
				result.transform = v as Allowed;
			} else {
				result.errors.push(`--transform must be one of ${allowed.join(', ')}`);
			}
		}
	} catch (err) {
		result.errors.push(err instanceof Error ? err.message : String(err));
	}
	return result;
}

async function defaultAsk(prompt: string): Promise<string> {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = await rl.question(prompt);
		return answer.trim();
	} finally {
		rl.close();
	}
}

const COMMANDS_NEEDING_IDS = new Set(['export-svg', 'blueprint', 'lint']);
const COMMANDS_NEEDING_FILE = new Set(['export-svg', 'blueprint', 'variables', 'components', 'component-sets', 'styles', 'lint', 'comments']);

/** Fill in missing ids/fileKey by prompting the user. Mutates `parsed`. */
async function promptForMissing(parsed: ParsedCli, ask: (prompt: string) => Promise<string>): Promise<void> {
	const needsIds = parsed.command !== undefined && COMMANDS_NEEDING_IDS.has(parsed.command);
	const needsFile = parsed.command !== undefined && COMMANDS_NEEDING_FILE.has(parsed.command);
	const haveFile = Boolean(parsed.file ?? process.env.FIGMA_FILE_KEY);
	const missingIds = needsIds && !parsed.ids?.length;
	const missingFile = needsFile && !haveFile;
	if (!missingIds && !missingFile) return;

	const wanted = [missingFile ? 'file key' : null, missingIds ? 'node id(s)' : null].filter((s): s is string => s !== null).join(' + ');
	const answer = await ask(`Enter Figma URL or ${wanted}: `);
	if (!answer) return;

	if (isFigmaUrl(answer)) {
		const info = parseFigmaUrl(answer);
		if (info) {
			if (!parsed.file) parsed.file = info.fileKey;
			if (info.nodeIds.length && !parsed.ids?.length) parsed.ids = info.nodeIds;
		}
	} else if (looksLikeNodeIds(answer)) {
		parsed.ids = answer
			.split(',')
			.map((s) => normalizeNodeId(s.trim()))
			.filter(Boolean);
	} else if (missingFile && !missingIds) {
		// Bare file key — accept any non-whitespace string.
		parsed.file = answer;
	}
}

function getToken(parsed: ParsedCli): string {
	const token = parsed.token ?? process.env.FIGMA_LOOP_TOKEN ?? '';
	if (!token) {
		throw new Error('No Figma token: pass --token or set FIGMA_LOOP_TOKEN');
	}
	return token;
}

function getFileKey(parsed: ParsedCli): string {
	const key = parsed.file ?? process.env.FIGMA_FILE_KEY ?? '';
	if (!key) throw new Error('No file key: pass --file or set FIGMA_FILE_KEY');
	return key;
}

interface DebugMeta {
	source: string;
	command: string;
	figma?: string;
	when: string;
}

/** Produce a small metadata blob that captures the command the user ran and a Figma URL for the node (when we know both the file key and at least one id). Used by --debug to annotate generated files. */
export function buildDebugMeta(parsed: ParsedCli, nodeIdForFigma?: string): DebugMeta {
	const tokens: string[] = ['npm', 'run', 'figma', '--'];
	if (parsed.command) tokens.push(parsed.command);
	if (parsed.file) tokens.push('--file', parsed.file);
	if (parsed.ids?.length) tokens.push('--ids', parsed.ids.join(','));
	if (parsed.out) tokens.push('--out', parsed.out);
	if (parsed.scale !== undefined) tokens.push('--scale', String(parsed.scale));
	if (parsed.absoluteBounds) tokens.push('--absolute-bounds');
	if (parsed.transform) tokens.push('--transform', parsed.transform);
	if (parsed.keep) tokens.push('--keep');
	if (parsed.debug) tokens.push('--debug');

	const fileKey = parsed.file ?? process.env.FIGMA_FILE_KEY;
	const meta: DebugMeta = {
		source: 'figma-loop',
		command: tokens.join(' '),
		when: new Date().toISOString(),
	};
	const focus = nodeIdForFigma ?? parsed.ids?.[0];
	if (fileKey && focus) {
		meta.figma = `https://www.figma.com/design/${fileKey}/?node-id=${focus.replace(':', '-')}`;
	}
	return meta;
}

/**
 * Emit a top-of-file debug header. XML comments forbid "--", so the command (which is full of "--flag" runs) goes in a processing instruction — PI data allows "--" freely. The comment below the PI
 * carries the rest of the metadata for a human skimming the file; its text is defensively sanitized so any "--" in incidental content (URLs, timestamps) can't break strict parsers.
 *
 * To regenerate the file: copy the text between `<?figma-loop-run ` and ` ?>` and paste verbatim into your shell. Works in bash AND PowerShell — no escaping needed.
 */
export function svgDebugHeader(meta: DebugMeta): string {
	const pi = `<?figma-loop-run "${sanitizePiData(meta.command)}" ?>`;
	const commentLines = [
		'  Generated by gooder-figma-loop.',
		'  The <?figma-loop-run ...?> above is the exact shell command to regenerate this file.',
		meta.figma ? `  Figma: ${meta.figma}` : null,
		`  When:  ${meta.when}`,
	]
		.filter((l): l is string => l !== null)
		.map((l) => sanitizeCommentText(l));

	return [pi, '<!--', ...commentLines, '-->', ''].join('\n');
}

function sanitizePiData(s: string): string {
	// PI data only needs to avoid the "?>" terminator; "--" is allowed here.
	return s.replace(/\?>/g, '? >');
}

function sanitizeCommentText(s: string): string {
	// Strict XML forbids "--" anywhere inside a comment. Insert a space so
	// runs of hyphens are broken up; harmless for URLs and timestamps we
	// emit into comments.
	return s.replace(/--+/g, (m) => m.split('').join(' '));
}

async function writeJson(data: unknown, parsed: ParsedCli, err: (line: string) => void): Promise<void> {
	const out = parsed.out;
	const meta = parsed.debug ? buildDebugMeta(parsed) : null;
	if (out) {
		let body: unknown = data;
		if (meta && data && typeof data === 'object' && !Array.isArray(data)) {
			body = { _debug: meta, ...(data as Record<string, unknown>) };
		}
		const resolved = resolve(out);
		await mkdir(dirname(resolved), { recursive: true });
		await writeFile(resolved, JSON.stringify(body, null, 2));
	} else {
		process.stdout.write(JSON.stringify(data, null, 2) + '\n');
		if (meta) err(`[debug] ${JSON.stringify(meta)}`);
	}
}

export interface RunCliDeps {
	log?: (line: string) => void;
	stderr?: (line: string) => void;
	/** Called when we need to prompt for a missing URL/id. Return empty string to bail. */
	ask?: ((prompt: string) => Promise<string>) | null;
}

export async function runCli(argv: string[], deps: RunCliDeps = {}): Promise<number> {
	const log = deps.log ?? ((l: string) => process.stdout.write(`${l}\n`));
	const err = deps.stderr ?? ((l: string) => process.stderr.write(`${l}\n`));
	// `ask` is only resolved to the default when it's unset AND stdin is a TTY.
	// If `ask` is explicitly null, prompting is suppressed (useful in tests / CI).
	const ask = deps.ask !== undefined ? deps.ask : process.stdin.isTTY ? defaultAsk : null;
	// Env defaults go FIRST so user-supplied flags override (parseArgs is last-wins).
	const envArgs = tokenizeEnvFlags(process.env.FIGMA_LOOP_FLAGS);
	const parsed = parseCli([...envArgs, ...argv]);
	if (parsed.help || !parsed.command) {
		log(HELP);
		return parsed.command ? 0 : parsed.errors.length ? 1 : 0;
	}
	if (parsed.errors.length) {
		for (const e of parsed.errors) err(e);
		return 1;
	}

	// `check` runs before any env/dispatch logic — its whole job is to verify
	// the env exists and create stubs when it doesn't, so it must not require
	// a token or fileKey.
	if (parsed.command === 'check') {
		const req = { env: true, dump: true };
		const status = checkPrerequisites(req);
		const report = renderPrereqMessages(status, req);
		for (const line of report.lines) (report.ok ? log : err)(line);
		return report.ok ? 0 : 1;
	}

	// `pull` goes through an agent's Figma MCP connection, so it needs neither a token nor an
	// existing dump.
	if (parsed.command === 'pull') {
		return await cmdPull(parsed, log, err);
	}

	if (ask) {
		await promptForMissing(parsed, ask);
	}

	// Every command beyond `check` reads env vars; `lint` and `plan` also read
	// the dump (degrading gracefully if it's a stub or missing). Guard before
	// the token/fileKey lookups so the user gets a stub-creation message
	// instead of "No Figma token: pass --token …".
	const needsDump = parsed.command === 'lint' || parsed.command === 'plan';
	const prereqStatus = checkPrerequisites({ env: true, dump: needsDump });
	const prereqReport = renderPrereqMessages(prereqStatus, { env: true, dump: needsDump });
	if (!prereqReport.ok) {
		for (const line of prereqReport.lines) err(line);
		return 1;
	}

	try {
		const token = getToken(parsed);
		// `audit-refs` reads the codebase and derives file keys from each component's own comment,
		// so it needs the token but not a global --file/--ids.
		if (parsed.command === 'audit-refs') {
			return await cmdAuditRefs(token, parsed, log, err);
		}
		const fileKey = getFileKey(parsed);
		const clientOpts: FigmaClientOptions = { token, fileKey };
		if (parsed.keep) {
			const { hook, dir } = await makeKeepHook(log);
			clientOpts.onRawResponse = hook;
			log(`[keep] raw Figma responses will be saved to ${dir}`);
		}
		const client = createFigmaClient(clientOpts);

		switch (parsed.command) {
			case 'export-svg':
				return await cmdExportSvg(client, parsed, log, err);
			case 'blueprint':
				return await cmdBlueprint(client, parsed, log, err);
			case 'variables':
				return await cmdSimple('variables', () => client.getLocalVariables(), parsed, log, err);
			case 'components':
				return await cmdSimple('components', () => client.getComponents(), parsed, log, err);
			case 'component-sets':
				return await cmdSimple('component-sets', () => client.getComponentSets(), parsed, log, err);
			case 'styles':
				return await cmdSimple('styles', () => client.getStyles(), parsed, log, err);
			case 'lint':
				return await cmdLint(client, fileKey, parsed, log, err);
			case 'plan':
				return await cmdPlan(client, fileKey, parsed, log, err);
			case 'comments':
				return await cmdComments(client, fileKey, parsed, log, err);
			default:
				err(`Unknown command: ${parsed.command}`);
				err(HELP);
				return 1;
		}
	} catch (e) {
		if (e instanceof FigmaApiError) err(explainFigmaApiError(e));
		else err(e instanceof Error ? e.message : String(e));
		return 1;
	}
}

async function cmdPull(parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	// Quote the command the way it was run, so the agent's next round runs it the same way.
	const script = process.env.npm_lifecycle_event;
	const rerun = script === 'figma' ? 'npm run figma -- pull' : script ? `npm run ${script}` : 'npx gooder-figma-loop pull';
	try {
		return await runPull(
			{
				fileKey: parsed.file,
				defaultFileKey: process.env.FIGMA_FILE_KEY || undefined,
				fileName: parsed.fileName,
				rawCss: parsed.rawCss,
				restart: parsed.restart,
				rerun,
			},
			log,
		);
	} catch (e) {
		err(e instanceof Error ? e.message : String(e));
		return 1;
	}
}

async function cmdComments(client: FigmaClient, fileKey: string, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	const [action = 'list', commentId, ...rest] = parsed.commentArgs ?? [];
	if (action === 'list') {
		const { comments } = await client.getComments(fileKey);
		const threads = groupCommentThreads(comments, { includeResolved: parsed.all });
		if (parsed.out) {
			await writeJson(threads, parsed, err);
			log(resolve(parsed.out));
			return 0;
		}
		for (const line of renderCommentThreads(threads, fileKey)) log(line);
		return 0;
	}
	if (!['reply', 'react', 'unreact', 'delete'].includes(action)) {
		err(`Unknown comments action: ${action}. Use list, reply, react, unreact or delete.`);
		return 1;
	}
	if (!commentId) {
		err(`comments ${action} needs a comment id; \`comments list\` shows them.`);
		return 1;
	}
	if (action === 'reply') {
		const message = rest.join(' ').trim();
		if (!message) {
			err('comments reply needs the text of the reply.');
			return 1;
		}
		const posted = await client.postComment(message, { replyTo: commentId });
		log(posted.id);
		return 0;
	}
	if (action === 'delete') {
		await client.deleteComment(commentId);
		log(commentId);
		return 0;
	}
	const emoji = rest[0] ?? ':white_check_mark:';
	if (action === 'react') await client.postCommentReaction(commentId, emoji);
	else await client.deleteCommentReaction(commentId, emoji);
	log(`${commentId} ${emoji}`);
	return 0;
}

async function makeKeepHook(log: (line: string) => void): Promise<{ hook: NonNullable<FigmaClientOptions['onRawResponse']>; dir: string }> {
	const dir = figmaLoopTempDir();
	await mkdir(dir, { recursive: true });
	const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
	let seq = 0;
	const hook: NonNullable<FigmaClientOptions['onRawResponse']> = async ({ path, data }) => {
		seq++;
		const slug =
			path
				.replace(/[^a-z0-9]+/gi, '-')
				.replace(/^-|-$/g, '')
				.slice(0, 80) || 'response';
		const file = join(dir, `${startedAt}-${String(seq).padStart(2, '0')}-${slug}.json`);
		await writeFile(file, JSON.stringify(data, null, 2));
		log(`[keep] ${file}`);
	};
	return { hook, dir };
}

async function cmdExportSvg(client: FigmaClient, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	if (!parsed.ids?.length) throw new Error('export-svg requires --ids');
	const out = parsed.out ?? 'svg-out';
	const results = await exportNodesAsSvg(client, parsed.ids, out, {
		scale: parsed.scale,
		useAbsoluteBounds: parsed.absoluteBounds,
		transform: parsed.transform,
	});
	const verbose = parsed.debug || parsed.keep;
	for (const r of results) {
		if (verbose && r.changes?.length) {
			for (const c of r.changes) err(`[transform] ${r.id} ${c}`);
		}
		// Warnings are always surfaced regardless of verbosity.
		if (r.warnings?.length) {
			for (const w of r.warnings) err(`[transform/warn] ${r.id} ${w}`);
		}
	}
	// In --debug, prepend a provenance comment per SVG so the file carries the
	// command that generated it and a link back to the Figma node.
	if (parsed.debug) {
		for (const r of results) {
			const existing = await readFile(r.path, 'utf8');
			const header = svgDebugHeader(buildDebugMeta(parsed, r.id));
			await writeFile(r.path, header + existing);
		}
	}
	// Paths on stdout, last, one per line — pipe-friendly.
	for (const r of results) log(r.path);
	return 0;
}

async function cmdBlueprint(client: FigmaClient, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	if (!parsed.ids?.length) throw new Error('blueprint requires --ids');
	const data = await client.getNodes(parsed.ids);
	// 1. Rewrite `node.styles.<slot>` to canonical `S:<hash>` form using
	//    the response's own file-level styles map as the bridge. No
	//    dependency on `figma_dump.json` — that's the registry
	//    consumers look style ids up in, and they need a single
	//    canonical key to do so.
	canonicalizeStyleRefs(data);
	// 2. Auto-correct `.foo-bar` global-class layer names to `.foo_bar`.
	//    Designers occasionally mistype `-` instead of `_` in `.layer` names;
	//    left alone, those names land in Vue templates / CSS unchanged. We
	//    fix on the way out and surface a warning per rewrite — `lint`'s
	//    `kebab-named-global-class` rule is the loud channel for the same
	//    issue, but the auto-fix prevents the typo from reaching code.
	const layerRewrites = normalizeKebabLayerClassNames(data);
	logLayerClassRewrites(layerRewrites, err);
	// 3. Mechanical compaction strikes — drop literals when the binding
	//    makes them redundant; convert unbound RGBA color objects to
	//    hex strings; trim typography fields from `style` blocks on
	//    TEXT nodes that bind a text style.
	applyCompactionRules(data);

	// Default sink: write to `tmp/<stamp>-blueprint-<name>-<id>.json` and
	// print the path — matches lint/plan so blueprint artifacts don't get
	// lost in scrollback the way a 40 KB stdout dump does. `--out` keeps
	// its explicit-path override; `--stdout` emits the JSON body inline
	// for pipes / programmatic consumers.
	if (parsed.out || parsed.stdout) {
		await writeJson(data, parsed, err);
		return 0;
	}
	const dir = figmaLoopTempDir();
	await mkdir(dir, { recursive: true });
	const firstId = parsed.ids[0];
	const firstName = firstId ? (data.nodes[firstId]?.document as { name?: string } | undefined)?.name : undefined;
	const basename = tmpReportBasename('blueprint', localTimestamp(), firstId, firstName);
	const file = join(dir, `${basename}.json`);
	const body = parsed.debug ? { _debug: buildDebugMeta(parsed), ...(data as Record<string, unknown>) } : data;
	await writeFile(file, JSON.stringify(body, null, 2));
	log(file);
	return 0;
}

function logLayerClassRewrites(rewrites: LayerClassRewrite[], err: (line: string) => void): void {
	if (rewrites.length === 0) return;
	for (const r of rewrites) {
		err(`[kebab-named-global-class] ${r.nodeType} ${r.nodeId}: \`${r.before}\` → \`${r.after}\` (rename in Figma)`);
	}
	err(`${rewrites.length} \`.foo-bar\` layer name${rewrites.length === 1 ? '' : 's'} auto-corrected to snake_case.`);
}

async function cmdSimple<T>(commandName: string, op: () => Promise<T>, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	const data = await op();
	// Default sink mirrors blueprint/plan/lint: write to tmp/ and print the
	// path so artifacts the user asks for stick around in scrollback as
	// clickable links instead of getting buried in JSON dumps. `--out` keeps
	// its explicit-path override; `--stdout` still emits the body inline.
	if (parsed.out || parsed.stdout) {
		await writeJson(data, parsed, err);
		return 0;
	}
	const dir = figmaLoopTempDir();
	await mkdir(dir, { recursive: true });
	const file = join(dir, `${localTimestamp()}-${commandName}.json`);
	const body = parsed.debug && data && typeof data === 'object' && !Array.isArray(data) ? { _debug: buildDebugMeta(parsed), ...(data as Record<string, unknown>) } : data;
	await writeFile(file, JSON.stringify(body, null, 2));
	log(file);
	return 0;
}

/**
 * Lint a node subtree. By default writes the Markdown report to `tmp/<stamp>-lint-<name>-<id>.md` (date-first so newest sorts to the top, command + node name + id help
 * disambiguate) and prints ONLY that path on stdout — rendered Markdown in a raw terminal is noisy to skim, so letting the user click/open the `.md` in their editor is the more humane default. Pass
 * `--stdout` to print the report body instead (for pipes, grep, or an agent consuming it programmatically).
 *
 * Exits 1 iff any error-severity finding was produced — warnings don't block.
 */
async function cmdLint(client: FigmaClient, fileKey: string, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	if (!parsed.ids?.length) throw new Error('lint requires --ids or a Figma URL');
	if (parsed.suppress?.length) {
		const known = new Set(RULES.map((r) => r.id));
		const unknown = parsed.suppress.filter((s) => !known.has(s));
		if (unknown.length) {
			err(`Unknown rule id(s) in --suppress: ${unknown.join(', ')}. Known: ${[...known].join(', ')}`);
			return 1;
		}
	}
	const palette = parsed.noPalette ? undefined : await loadPalette(parsed.palette, err);
	const tokens = loadTokenIndex(err);
	const report = await lintNodes(client, fileKey, parsed.ids, {
		suppress: parsed.suppress,
		palette,
		tokens,
	});
	const md = renderReportMarkdown(report);

	if (parsed.stdout) {
		log(md);
	} else {
		const dir = figmaLoopTempDir();
		await mkdir(dir, { recursive: true });
		const basename = tmpReportBasename('lint', localTimestamp(), report.rootIds[0], report.rootNodeNames[0]);
		const file = join(dir, `${basename}.md`);
		await writeFile(file, md);
		const errs = report.findings.filter((f) => f.severity === 'error').length;
		const warns = report.findings.filter((f) => f.severity === 'warn').length;
		err(`${errs} error${errs === 1 ? '' : 's'}, ${warns} warning${warns === 1 ? '' : 's'}.`);
		log(file);
	}
	const hasError = report.findings.some((f) => f.severity === 'error');
	return hasError ? 1 : 0;
}

/**
 * Figma → Vue translation plan. Enumerates the Vue SFCs, global CSS classes, and bindable properties the Figma subtree implies, then cross-references them against what's already in the codebase.
 * Output parity with `lint`: writes Markdown to `tmp/<stamp>-plan-<name>-<id>.md` + prints the path, or prints the report to stdout with `--stdout`.
 *
 * Exit code: 0 when nothing is missing, 1 when any row is `missing`. That lets the plan be used in CI as a gate — "implementation is complete when `plan` exits 0."
 */
async function cmdPlan(client: FigmaClient, fileKey: string, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	if (!parsed.ids?.length) throw new Error('plan requires --ids or a Figma URL');

	const projectRoot = await findProjectRoot(process.cwd());
	const componentsDir = parsed.componentsDir ?? join(projectRoot, 'app', 'components');
	const globalCssFile = parsed.globalCss ?? join(projectRoot, 'public', 'css', 'main.css');
	const iconsDir = join(projectRoot, 'app', 'assets', 'icons');
	const inspections = await collectInspections(componentsDir, globalCssFile, iconsDir);
	const tokens = loadTokenIndex(err);

	const report = await planNodes(client, fileKey, parsed.ids, { inspections, tokens });
	const md = renderPlanMarkdown(report);

	logLayerClassRewrites(report.layerClassRewrites, err);
	if (parsed.stdout) {
		log(md);
	} else {
		const dir = figmaLoopTempDir();
		await mkdir(dir, { recursive: true });
		const basename = tmpReportBasename('plan', localTimestamp(), report.rootIds[0], report.rootNodeNames[0]);
		const file = join(dir, `${basename}.md`);
		await writeFile(file, md);
		err(`${report.stats.presentCount} present, ${report.stats.missingCount} missing.`);
		log(file);
	}
	return report.stats.missingCount > 0 ? 1 : 0;
}

/**
 * Reverse drift audit (code → Figma): verify every component's Figma back-reference still resolves and still names the same node. Scans `app/components/`, reads each component's own node-id URL +
 * declared name, batches a nodes lookup per file key, and prints a table. Exits 1 on any drift so it can gate CI — the complement to `plan`'s forward check.
 */
async function cmdAuditRefs(token: string, parsed: ParsedCli, log: (line: string) => void, err: (line: string) => void): Promise<number> {
	const projectRoot = await findProjectRoot(process.cwd());
	const componentsDir = parsed.componentsDir ?? join(projectRoot, 'app', 'components');
	const refs = await collectComponentRefs(componentsDir);
	if (refs.length === 0) {
		err(`No components with a Figma node-id comment found in ${relativeFromCwd(componentsDir)}.`);
		return 0;
	}

	// One client carries the token; getNodes takes an explicit file key per call, so components that
	// reference different Figma files all resolve. Cache resolved nodes keyed by file + id.
	const client = createFigmaClient({ token, fileKey: refs[0]!.fileKey });
	const byFile = new Map<string, ComponentRef[]>();
	for (const ref of refs) {
		const group = byFile.get(ref.fileKey) ?? [];
		group.push(ref);
		byFile.set(ref.fileKey, group);
	}
	const resolved = new Map<string, ResolvedNode | undefined>();
	for (const [fileKey, group] of byFile) {
		const ids = [...new Set(group.map((ref) => ref.id))];
		const data = await client.getNodes(fileKey, ids);
		for (const id of ids) {
			const doc = data.nodes[id]?.document as { name?: string; type?: string } | undefined;
			resolved.set(`${fileKey}::${id}`, doc?.name ? { name: doc.name, type: doc.type ?? '' } : undefined);
		}
	}

	const result = await auditRefs(refs, (fileKey, id) => Promise.resolve(resolved.get(`${fileKey}::${id}`)));
	log(renderAuditTable(result));
	if (result.problems.length > 0) {
		err(`\n${result.problems.length} drift problem(s):`);
		for (const problem of result.problems) err(`  - ${problem}`);
		return 1;
	}
	log('\n✓ All component Figma ids are live and names match their SFC.');
	return 0;
}

/**
 * Collect the filesystem observations `plan` rules need. Component presence is a shallow read of `componentsDir` (Nuxt auto-imports shallow by default for `app/components/`). Global CSS class
 * presence comes from parsing the file with `extractCssClasses`.
 *
 * Missing directory or file is not fatal — the rules just see empty sets, which means everything shows up as `missing`. That's the right signal for a fresh project.
 */
async function collectInspections(componentsDir: string, globalCssFile: string, iconsDir: string): Promise<PlanInspections> {
	const existingComponents = new Set<string>();
	try {
		const entries = await readdir(componentsDir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith('.vue')) {
				existingComponents.add(entry.name.slice(0, -'.vue'.length));
			}
		}
	} catch {
		/* missing directory → empty set, all components show as missing */
	}

	const existingIcons = new Set<string>();
	try {
		const entries = await readdir(iconsDir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isFile() && entry.name.endsWith('.svg')) {
				existingIcons.add(entry.name.slice(0, -'.svg'.length).toLowerCase());
			}
		}
	} catch {
		/* missing directory → empty set */
	}

	let existingGlobalClasses = new Set<string>();
	try {
		const css = await readFile(globalCssFile, 'utf8');
		existingGlobalClasses = extractCssClasses(css);
	} catch {
		/* missing file → empty set, all classes show as missing */
	}

	return {
		existingComponents,
		existingGlobalClasses,
		existingIcons,
		componentsDir: relativeFromCwd(componentsDir),
		globalCssFile: relativeFromCwd(globalCssFile),
		iconsDir: relativeFromCwd(iconsDir),
	};
}

/**
 * Walk upward from `startDir` looking for a directory that contains both `app/` and `public/` — the shape of a Nuxt 4 app. If nothing matches within a handful of levels, fall back to `startDir` so
 * relative paths at least don't error; rule findings will just all read `missing`.
 */
async function findProjectRoot(startDir: string, maxLevels = 6): Promise<string> {
	let dir = resolve(startDir);
	for (let i = 0; i < maxLevels; i++) {
		try {
			const entries = await readdir(dir, { withFileTypes: true });
			const names = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
			if (names.has('app') && names.has('public')) return dir;
		} catch {
			/* keep walking */
		}
		const parent = dirname(dir);
		if (parent === dir) return startDir;
		dir = parent;
	}
	return startDir;
}

/** `C:\projects\my-app\app\components` → `app/components` when CWD is the repo root. */
function relativeFromCwd(absolutePath: string): string {
	const cwd = process.cwd();
	if (!absolutePath.startsWith(cwd)) return absolutePath;
	return absolutePath.slice(cwd.length + 1).replace(/\\/g, '/');
}

/**
 * Load the project token palette for `lint` color suggestions.
 *
 * Resolution order:
 *
 * 1. Explicit `--palette <path>` — load from that path or fail loudly
 * 2. Conventional path `public/css/design_tokens.css` walking upward from the current working directory (repo-root runs find it immediately; a CWD inside `packages/…` still reaches it within a few
 *    steps)
 * 3. No palette — suggestions silently omitted
 *
 * Returns `undefined` when nothing is found; a non-fatal warning goes to stderr if an explicit path was given but couldn't be read.
 */
async function loadPalette(explicitPath: string | undefined, err: (line: string) => void): Promise<Palette | undefined> {
	if (explicitPath) {
		try {
			const css = await readFile(resolve(explicitPath), 'utf8');
			return parsePaletteCss(css);
		} catch (e) {
			err(`[palette] could not read ${explicitPath}: ${e instanceof Error ? e.message : String(e)}`);
			return undefined;
		}
	}
	const found = await findPaletteUpwards(process.cwd());
	if (!found) return undefined;
	try {
		const css = await readFile(found, 'utf8');
		return parsePaletteCss(css);
	} catch {
		return undefined;
	}
}

/**
 * Load the deterministic token index from `figma_dump.json` (the file the gooder-figma-loop plugin writes). Both `lint` and `plan` consume it, and a future `build` command will too. Absence is non-fatal — a
 * fresh checkout that hasn't run the plugin yet sees a one-line stderr note and downstream code degrades to "no token resolution available."
 */
function loadTokenIndex(err: (line: string) => void): TokenIndex | undefined {
	try {
		return createTokenIndex(loadDesignTokens());
	} catch (e) {
		err(`[tokens] could not load ${defaultDesignTokensPath()}: ${e instanceof Error ? e.message : String(e)}`);
		return undefined;
	}
}

async function findPaletteUpwards(startDir: string, maxLevels = 5): Promise<string | undefined> {
	let dir = resolve(startDir);
	for (let i = 0; i < maxLevels; i++) {
		const candidate = join(dir, 'public', 'css', 'design_tokens.css');
		try {
			await readFile(candidate);
			return candidate;
		} catch {
			/* keep walking */
		}
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
	return undefined;
}

/**
 * Filesystem-safe local-time stamp, sortable but more readable than ISO UTC. Example: `2026-04-23_16-42-48` — no colons (Windows-safe), no milliseconds, no `Z` suffix since the time is the user's
 * local wall clock, not UTC.
 */
export function localTimestamp(d: Date = new Date()): string {
	const pad = (n: number): string => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` + `_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
}

/**
 * Build the tmp-file basename for `lint` / `plan` output. Format: `{stamp}-{command}-{node-name-slug}-{node-id}.{ext}`
 *
 * Date-first so directory listings sort newest-last (or newest-first with `--sort=time`). Node id has its `:` replaced with `-` for Windows safety. The node name is slugified to lowercase a–z 0–9 /
 * `-` / `_`. When the report covers multiple roots only the first root's id+name is encoded; the rest are still in the report body.
 */
export function tmpReportBasename(command: string, stamp: string, firstRootId: string | undefined, firstRootName: string | undefined): string {
	const idSlug = (firstRootId ?? '').replace(/:/g, '-') || 'no-id';
	const nameSlug = slugForFilename(firstRootName ?? '') || 'unnamed';
	return `${stamp}-${command}-${nameSlug}-${idSlug}`;
}

/** Lowercase, replace whitespace / slashes / colons with `-`, strip non-alnum (except `-` and `_`), collapse runs. */
function slugForFilename(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/[\s/\\:]+/g, '-')
		.replace(/[^a-z0-9\-_]/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');
}

// Compare against the real path so we still recognize a direct invocation
// when argv[1] reaches us through a symlink (e.g. `node_modules/gooder-figma-loop`
// linking to the workspace package). `import.meta.url` is always the resolved
// path; `process.argv[1]` is whatever the user typed.
const isDirectRun = process.argv[1] ? import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href : false;

if (isDirectRun) {
	runCli(process.argv.slice(2))
		.then((code) => {
			process.exit(code);
		})
		.catch((e) => {
			process.stderr.write(`Unhandled error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
			process.exit(1);
		});
}
