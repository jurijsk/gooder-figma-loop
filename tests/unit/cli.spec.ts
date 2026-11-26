import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { parseCli, runCli, tokenizeEnvFlags, buildDebugMeta, svgDebugHeader, localTimestamp } from '../../src/cli.js';

describe('parseCli', () => {
	it('captures command and flags', () => {
		const p = parseCli(['export-svg', '--file', 'F', '--ids', '1-2,3:4', '--out', './x']);
		expect(p.command).toBe('export-svg');
		expect(p.file).toBe('F');
		expect(p.ids).toEqual(['1:2', '3:4']);
		expect(p.out).toBe('./x');
	});

	it('parses --help', () => {
		const p = parseCli(['--help']);
		expect(p.help).toBe(true);
	});

	it('rejects a non-numeric --scale', () => {
		const p = parseCli(['export-svg', '--scale', 'big']);
		expect(p.errors.some((e) => /scale/.test(e))).toBe(true);
	});

	it('records parse errors for unknown options rather than throwing', () => {
		const p = parseCli(['export-svg', '--nope']);
		expect(p.errors.length).toBeGreaterThan(0);
	});

	it('carries --absolute-bounds through', () => {
		const p = parseCli(['export-svg', '--absolute-bounds']);
		expect(p.absoluteBounds).toBe(true);
	});

	it('captures --keep as a boolean', () => {
		expect(parseCli(['variables']).keep).toBe(false);
		expect(parseCli(['variables', '--keep']).keep).toBe(true);
	});

	it('captures --debug as a boolean', () => {
		expect(parseCli(['export-svg']).debug).toBe(false);
		expect(parseCli(['export-svg', '--debug']).debug).toBe(true);
	});

	it('accepts --transform modes', () => {
		expect(parseCli(['export-svg', '--transform', 'auto']).transform).toBe('auto');
		expect(parseCli(['export-svg', '--transform', 'currentColor']).transform).toBe('currentColor');
		expect(parseCli(['export-svg', '--transform', 'cssVar']).transform).toBe('cssVar');
		expect(parseCli(['export-svg', '--transform', 'off']).transform).toBe('off');
	});

	it('rejects an unknown --transform mode', () => {
		const p = parseCli(['export-svg', '--transform', 'bogus']);
		expect(p.errors.some((e) => /transform/.test(e))).toBe(true);
	});

	it('accepts a trailing Figma URL and fills file + ids from it', () => {
		const p = parseCli(['export-svg', 'https://www.figma.com/design/ABC/Example?node-id=87-3137']);
		expect(p.file).toBe('ABC');
		expect(p.ids).toEqual(['87:3137']);
		expect(p.errors).toEqual([]);
	});

	it('accepts a trailing comma-separated id list', () => {
		const p = parseCli(['export-svg', '--file', 'X', '87:3137,94-11005']);
		expect(p.ids).toEqual(['87:3137', '94:11005']);
	});

	it('explicit --ids takes precedence over the trailing URL ids', () => {
		const p = parseCli(['export-svg', '--ids', '1:2', 'https://www.figma.com/design/ABC/Example?node-id=87-3137']);
		expect(p.ids).toEqual(['1:2']);
		// File key still filled from URL since no --file was supplied.
		expect(p.file).toBe('ABC');
	});

	it('explicit --file takes precedence over the trailing URL file key', () => {
		const p = parseCli(['export-svg', '--file', 'EXPLICIT', 'https://www.figma.com/design/FROM_URL/X?node-id=1-2']);
		expect(p.file).toBe('EXPLICIT');
		expect(p.ids).toEqual(['1:2']);
	});

	it('records an error for unparseable trailing positionals', () => {
		const p = parseCli(['export-svg', 'not-a-url-or-id']);
		expect(p.errors.some((e) => /neither a Figma URL nor a node id/.test(e))).toBe(true);
	});

	it('parses --stdout as a boolean', () => {
		expect(parseCli(['lint', '--stdout', '750-2556']).stdout).toBe(true);
		expect(parseCli(['lint', '750-2556']).stdout).toBeUndefined();
	});
});

describe('localTimestamp', () => {
	it('formats as YYYY-MM-DD_HH-MM-SS in local time, no colons', () => {
		// Feb 5 2026 09:07:03 local — pick values that round-trip through local
		// time without any DST ambiguity.
		const d = new Date(2026, 1, 5, 9, 7, 3);
		expect(localTimestamp(d)).toBe('2026-02-05_09-07-03');
	});

	it('pads single-digit components', () => {
		const d = new Date(2026, 0, 1, 0, 0, 0);
		expect(localTimestamp(d)).toBe('2026-01-01_00-00-00');
	});
});

describe('tokenizeEnvFlags', () => {
	it('returns [] for empty/undefined input', () => {
		expect(tokenizeEnvFlags(undefined)).toEqual([]);
		expect(tokenizeEnvFlags('')).toEqual([]);
		expect(tokenizeEnvFlags('   ')).toEqual([]);
	});

	it('splits on whitespace', () => {
		expect(tokenizeEnvFlags('--transform auto --debug')).toEqual(['--transform', 'auto', '--debug']);
	});

	it('respects double- and single-quoted values', () => {
		expect(tokenizeEnvFlags('--out "my dir" --ids 1:2')).toEqual(['--out', 'my dir', '--ids', '1:2']);
		expect(tokenizeEnvFlags("--out 'my dir'")).toEqual(['--out', 'my dir']);
	});

	it('collapses runs of whitespace', () => {
		expect(tokenizeEnvFlags('  --a   --b  ')).toEqual(['--a', '--b']);
	});
});

describe('FIGMA_LOOP_FLAGS precedence', () => {
	const orig = process.env.FIGMA_LOOP_FLAGS;
	afterEach(() => {
		if (orig === undefined) delete process.env.FIGMA_LOOP_FLAGS;
		else process.env.FIGMA_LOOP_FLAGS = orig;
	});

	it('env defaults apply when no user flag overrides', () => {
		process.env.FIGMA_LOOP_FLAGS = '--transform auto --debug';
		// parseCli doesn't read env on its own, but we replicate what runCli does:
		const argv = [...tokenizeEnvFlags(process.env.FIGMA_LOOP_FLAGS), 'export-svg', '--ids', '1:2'];
		const p = parseCli(argv);
		expect(p.transform).toBe('auto');
		expect(p.debug).toBe(true);
	});

	it('user flags override env defaults (last-wins)', () => {
		process.env.FIGMA_LOOP_FLAGS = '--transform auto';
		const argv = [...tokenizeEnvFlags(process.env.FIGMA_LOOP_FLAGS), 'export-svg', '--transform', 'off'];
		const p = parseCli(argv);
		expect(p.transform).toBe('off');
	});
});

describe('buildDebugMeta', () => {
	const origFileKey = process.env.FIGMA_FILE_KEY;
	afterEach(() => {
		if (origFileKey === undefined) delete process.env.FIGMA_FILE_KEY;
		else process.env.FIGMA_FILE_KEY = origFileKey;
	});

	it('constructs a command string from the parsed args', () => {
		const p = parseCli(['export-svg', '--ids', '1-2', '--out', 'out', '--transform', 'auto']);
		const meta = buildDebugMeta(p);
		expect(meta.source).toBe('figma-loop');
		expect(meta.command).toContain('export-svg');
		expect(meta.command).toContain('--ids 1:2');
		expect(meta.command).toContain('--transform auto');
	});

	it('builds a figma URL when we have fileKey + id', () => {
		const p = parseCli(['export-svg', '--file', 'ABC', '--ids', '87-3137']);
		const meta = buildDebugMeta(p);
		expect(meta.figma).toBe('https://www.figma.com/design/ABC/?node-id=87-3137');
	});

	it('falls back to FIGMA_FILE_KEY env for the URL', () => {
		process.env.FIGMA_FILE_KEY = 'ENV_KEY';
		const p = parseCli(['export-svg', '--ids', '1:2']);
		const meta = buildDebugMeta(p);
		expect(meta.figma).toBe('https://www.figma.com/design/ENV_KEY/?node-id=1-2');
	});

	it('omits figma URL when the file key is unknown', () => {
		delete process.env.FIGMA_FILE_KEY;
		const p = parseCli(['export-svg', '--ids', '1:2']);
		const meta = buildDebugMeta(p);
		expect(meta.figma).toBeUndefined();
	});

	it('uses the explicit nodeIdForFigma over the first parsed id', () => {
		const p = parseCli(['export-svg', '--file', 'ABC', '--ids', '1:2,3:4']);
		const meta = buildDebugMeta(p, '3:4');
		expect(meta.figma).toContain('node-id=3-4');
	});
});

describe('svgDebugHeader', () => {
	it('emits the command verbatim inside a processing instruction', () => {
		const cmd = 'npm run figma -- export-svg --ids 1:2 --transform auto --debug';
		const header = svgDebugHeader({
			source: 'figma-loop',
			command: cmd,
			figma: 'https://www.figma.com/design/ABC/?node-id=1-2',
			when: '2026-04-23T12:00:00.000Z',
		});
		// The PI contains the command verbatim — no escaping of "--" needed here.
		expect(header).toContain(`<?figma-loop-run "${cmd}" ?>`);
	});

	it('has the PI as the very first line and is valid XML (no "--" inside the comment)', () => {
		const header = svgDebugHeader({
			source: 'figma-loop',
			command: 'npm run figma -- export-svg --ids 1:2',
			figma: 'https://www.figma.com/design/ABC/?node-id=1-2',
			when: '2026-04-23T12:00:00.000Z',
		});
		const lines = header.split('\n');
		expect(lines[0]!.startsWith('<?figma-loop-run ')).toBe(true);
		expect(lines[0]!.endsWith(' ?>')).toBe(true);

		// Everything between <!-- and --> must not contain the forbidden substring.
		const comment = header.slice(header.indexOf('<!--') + 4, header.indexOf('-->'));
		expect(comment).not.toContain('--');
	});

	it('sanitizes incidental "--" in comment text (e.g. URLs that contain it)', () => {
		const header = svgDebugHeader({
			source: 'figma-loop',
			command: 'npm run figma -- export-svg',
			figma: 'https://example.com/--weird--path',
			when: '2026-04-23T12:00:00.000Z',
		});
		const comment = header.slice(header.indexOf('<!--') + 4, header.indexOf('-->'));
		expect(comment).not.toContain('--');
		// The figma URL content is still recognisable.
		expect(comment).toContain('example.com');
	});

	it('escapes a "?>" sequence in the command so the PI does not terminate early', () => {
		const header = svgDebugHeader({
			source: 'figma-loop',
			command: 'weirdcmd ?>injected',
			when: '2026-04-23T12:00:00.000Z',
		});
		// The PI itself must contain exactly one `?>` — its own terminator.
		// (The comment body below may legitimately contain "?>" as literal text.)
		const piLine = header.split('\n')[0]!;
		expect(piLine.match(/\?>/g)!.length).toBe(1);
		expect(piLine.endsWith(' ?>')).toBe(true);
	});

	it('omits the figma line when there is no url', () => {
		const header = svgDebugHeader({
			source: 'figma-loop',
			command: 'npm run figma -- export-svg',
			when: '2026-04-23T12:00:00.000Z',
		});
		expect(header).not.toContain('Figma:');
	});
});

describe('runCli', () => {
	const originalEnv = process.env.FIGMA_LOOP_TOKEN;
	const originalFile = process.env.FIGMA_FILE_KEY;

	beforeEach(() => {
		delete process.env.FIGMA_LOOP_TOKEN;
		delete process.env.FIGMA_FILE_KEY;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.FIGMA_LOOP_TOKEN;
		else process.env.FIGMA_LOOP_TOKEN = originalEnv;
		if (originalFile === undefined) delete process.env.FIGMA_FILE_KEY;
		else process.env.FIGMA_FILE_KEY = originalFile;
	});

	it('prints help and returns 0 when no command is given', async () => {
		const log = vi.fn();
		const code = await runCli([], { log, stderr: vi.fn(), ask: null });
		expect(code).toBe(0);
		expect(log.mock.calls.some((c) => /Usage:/.test(c[0]))).toBe(true);
	});

	it('returns 1 when no token is available', async () => {
		const stderr = vi.fn();
		const code = await runCli(['variables', '--file', 'F'], { log: vi.fn(), stderr, ask: null });
		expect(code).toBe(1);
		expect(stderr.mock.calls.some((c) => /token/i.test(c[0]))).toBe(true);
	});

	it('returns 1 for an unknown command', async () => {
		process.env.FIGMA_LOOP_TOKEN = 't';
		process.env.FIGMA_FILE_KEY = 'F';
		const stderr = vi.fn();
		const code = await runCli(['nope'], { log: vi.fn(), stderr, ask: null });
		expect(code).toBe(1);
		expect(stderr.mock.calls.some((c) => /Unknown command/.test(c[0]))).toBe(true);
	});

	it('prompts when ids/file are missing and fills them from a pasted URL', async () => {
		process.env.FIGMA_LOOP_TOKEN = 't';
		// Stub fetch so the actual command fails fast after we verify the prompt ran.
		// The test only cares that ask was called and parsed.ids/.file got populated.
		const ask = vi.fn().mockResolvedValue('https://www.figma.com/design/FROMPROMPT/Example?node-id=99-11');
		const stderr = vi.fn();
		// Use `styles` (no ids required, only file) to isolate the file-prompt path.
		delete process.env.FIGMA_FILE_KEY;
		// Mock fetch via global so the client constructs ok. Any response body is fine;
		// we expect it to get that far then short-circuit via error handling.
		const origFetch = globalThis.fetch;
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ meta: {} }),
			text: async () => '{}',
		}) as unknown as typeof fetch;
		try {
			await runCli(['styles'], { log: vi.fn(), stderr, ask });
			expect(ask).toHaveBeenCalledTimes(1);
			expect(ask.mock.calls[0][0]).toMatch(/Figma URL|file key/);
			// The request should have targeted the file key from the prompt URL.
			const fetchCalls = (globalThis.fetch as any).mock.calls as [string, unknown][];
			expect(fetchCalls[0]![0]).toContain('/v1/files/FROMPROMPT/styles');
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it('does not prompt when ask is null and required input is missing', async () => {
		process.env.FIGMA_LOOP_TOKEN = 't';
		delete process.env.FIGMA_FILE_KEY;
		const stderr = vi.fn();
		const code = await runCli(['styles'], { log: vi.fn(), stderr, ask: null });
		expect(code).toBe(1);
		expect(stderr.mock.calls.some((c) => /file key/i.test(c[0]))).toBe(true);
	});

	it('prompt treats bare ids input as the ids list', async () => {
		process.env.FIGMA_LOOP_TOKEN = 't';
		process.env.FIGMA_FILE_KEY = 'F';
		const ask = vi.fn().mockResolvedValue('1:2,3:4');
		const stderr = vi.fn();
		const origFetch = globalThis.fetch;
		globalThis.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({ nodes: {} }),
			text: async () => '{}',
		}) as unknown as typeof fetch;
		try {
			await runCli(['blueprint'], { log: vi.fn(), stderr, ask });
			const fetchCalls = (globalThis.fetch as any).mock.calls as [string, unknown][];
			expect(fetchCalls[0]![0]).toContain('ids=1%3A2%2C3%3A4');
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});

describe('comments command', () => {
	it('keeps the words after `comments` as the action and its arguments, and takes the file from a URL', () => {
		const p = parseCli(['comments', 'reply', '42', 'Done:', 'the', 'lines', 'are', 'gone', 'https://www.figma.com/design/KEY123/Board?node-id=1-2']);
		expect(p.errors).toEqual([]);
		expect(p.commentArgs).toEqual(['reply', '42', 'Done:', 'the', 'lines', 'are', 'gone']);
		expect(p.file).toBe('KEY123');
		expect(p.ids).toBeUndefined();
	});

	it('posts a reply to the named thread', async () => {
		const origFetch = globalThis.fetch;
		const origToken = process.env.FIGMA_LOOP_TOKEN;
		process.env.FIGMA_LOOP_TOKEN = 't';
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: '99' }), text: async () => '{"id":"99"}' });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		try {
			const log = vi.fn();
			const code = await runCli(['comments', 'reply', '42', 'Done.', '--file', 'F'], { log, stderr: vi.fn(), ask: null });
			expect(code).toBe(0);
			const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; body: string }];
			expect(url).toBe('https://api.figma.com/v1/files/F/comments');
			expect(JSON.parse(init.body)).toEqual({ message: 'Done.', comment_id: '42' });
			expect(log).toHaveBeenCalledWith('99');
		} finally {
			globalThis.fetch = origFetch;
			if (origToken === undefined) delete process.env.FIGMA_LOOP_TOKEN;
			else process.env.FIGMA_LOOP_TOKEN = origToken;
		}
	});

	it('refuses a reply without text before calling Figma', async () => {
		const origFetch = globalThis.fetch;
		const origToken = process.env.FIGMA_LOOP_TOKEN;
		process.env.FIGMA_LOOP_TOKEN = 't';
		const fetchMock = vi.fn();
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		try {
			const stderr = vi.fn();
			const code = await runCli(['comments', 'reply', '42', '--file', 'F'], { log: vi.fn(), stderr, ask: null });
			expect(code).toBe(1);
			expect(fetchMock).not.toHaveBeenCalled();
		} finally {
			globalThis.fetch = origFetch;
			if (origToken === undefined) delete process.env.FIGMA_LOOP_TOKEN;
			else process.env.FIGMA_LOOP_TOKEN = origToken;
		}
	});
});
