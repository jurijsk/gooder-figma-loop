# Copilot / AI Agent Instructions for `gooder-figma-loop`

`gooder-figma-loop` is a standalone npm package that consumer projects install and run against their own source tree. Code here can't assume it lives next to the consumer's files. When adding or changing code, follow these path and config conventions.

The layer-naming rules that `lint` and `plan` apply are in [docs/conventions.md](../docs/conventions.md). Code comments refer to them by number ("Rule 1"). Keep that document and the code in step: a new lint or plan rule gets a numbered entry there.

## Paths must be consumer-rooted

1. **Where the dump lives.** `figma_dump.json` sits in the **consumer's** temp directory (default `tmp/` at the project root), not inside the package. The path is computed by `figmaLoopTempDir()` in [src/design-tokens.ts](../src/design-tokens.ts), which resolves `process.env.FIGMA_LOOP_TEMP_DIR ?? 'tmp'` against `process.cwd()`. Both relative and absolute env values are honored. `defaultDesignTokensPath()` derives `figma_dump.json` from this.
2. **Where `.env` lives.** The consumer's project root, not the package directory. The library does NOT read `.env` itself; env loading stays at the entry point. A consumer typically runs the CLI through an npm script such as `node --env-file-if-exists=.env node_modules/gooder-figma-loop/dist/cli.js`, or runs its own scripts with `tsx --env-file=.env`. The package's [`.env.example`](../.env.example) lists the variables.
3. **Where lint / plan / `--keep` reports go.** `figmaLoopTempDir()` too — never a path derived from the package's own location (`import.meta.url`).
4. **Test isolation.** [`vitest.config.ts`](../vitest.config.ts) loads env from the package directory, not from a consumer's `.env`, so `cli.spec.ts` stays insulated from any `FIGMA_LOOP_FLAGS` a consumer may set. It points `FIGMA_LOOP_TEMP_DIR` at the git-ignored `tmp/`, so the reports tests write stay out of the source tree; the dump-shape tests read `tests/fixtures/figma_dump.json` by path. Don't switch it to load a project-root `.env`.
5. **When adding new file I/O.** Default to `figmaLoopTempDir()` for any scratch, dump or report path, and accept an explicit override by flag. Resolve against `process.cwd()`, never against the package's own `__dirname` or `import.meta.url`. The package's install location is irrelevant to where data lives.

## Why

The package is published, so its source can be anywhere, such as `node_modules/gooder-figma-loop/`. Everything path-related — the dump, `.env`, lint and plan reports, raw API dumps from `--keep` — belongs to the consumer's project.
