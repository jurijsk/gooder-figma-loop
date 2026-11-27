# gooder-figma-loop

Thin, typed Figma REST API client plus a small CLI, for turning a Figma design into Vue components. Covers the endpoints and workflows needed to keep a web app in sync with a Figma source of truth:

- **data extraction** — file/node hierarchy, component/component-set/style catalogs, local variables, rendered SVG exports
- **design-hygiene linting** — `lint` flags unbound fills, raw hex, `| tech` design-time styles, default layer names before translation starts
- **Figma → Vue translation planning** — `plan` enumerates Vue SFCs, global CSS classes (from `.foo` layers), and bindable props (from `{foo}` layers) the Figma subtree implies, cross-referenced against `app/components/`, `public/css/main.css`, and `app/assets/icons/`
- **dump refresh through an agent** — `pull` refreshes `figma_dump.json` through any agent connected to Figma's MCP server, without the plugin or a token

## Why this exists

The Figma MCP `get_design_context` call is useful for screenshots and a rough layout sketch, but it drops a lot of structural information — notably icon geometry (returns opaque raster URLs), token bindings, and full node hierarchies. This package hits the REST API directly to pull accurate SVGs, real variable values, and component metadata, and applies a set of layer-naming conventions ([docs/conventions.md](docs/conventions.md)) to guide the translation. Figma's MCP server stays useful for lightweight context (for example resolving the selected node id, or taking a screenshot for visual reference), and `pull` uses it to refresh the token dump.

Scope boundary: the CLI and `pull` never change a Figma file's design. The CLI writes only comments: `comments reply`, `react`, `unreact` and `delete`. The only route that changes the design is the plugin's script slot ([below](#script-slot-figma-execution)), which saves a checkpoint first. `gooder-figma-loop` also doesn't auto-generate Vue SFCs (yet); `plan` tells you what's needed and `lint` tells you what to clean up, but the actual Vue implementation is still authored by hand using the inventory the tool produces.

## Install & build

Install it into the project that holds your Figma-to-Vue code:

```bash
npm install --save-dev gooder-figma-loop
npx gooder-figma-loop --help
```

To build from source, clone the repository and run, in its root:

```bash
npm install
npm run build
npm test
```

## Auth

Generate a Figma personal access token at <https://www.figma.com/developers/api#access-tokens>.

### Scopes to grant

Figma tokens use fine-grained scopes, ticked when the token is created. A scope never widens access: the token's account must still be able to open the file. `pull` needs no token at all: it reads Figma through the MCP server.

**When a scope is missing**, Figma refuses the request with HTTP 403 and names the scope. gooder-figma-loop then stops, exits with code 1, and says which scope the token lacks and how to make a new token with it. Commands that need other scopes keep working. A token that is wrong or has expired gets its own message; personal access tokens last at most 90 days.

#### Required

Grant these. The last column says what stops working without each.

| Scope                 | What it is for                                                                                               | Commands and client methods                                                                                                                                                                 | Without it                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `file_content:read`   | Files and their node trees, image rendering, and the component, component-set and style catalogs             | `export-svg`, `blueprint`, `components`, `component-sets`, `styles`, `lint`, `plan`, `audit-refs` → `getFile`, `getNodes`, `getImageUrls`, `getComponents`, `getComponentSets`, `getStyles` | Every command in the list fails. Only `comments` and `pull` still work.                    |
| `file_comments:read`  | Reading a file's comment threads                                                                             | `comments list` → `getComments`                                                                                                                                                             | `comments` and `comments list` fail. Replying and reacting still work, given a comment id. |
| `file_comments:write` | Replying, reacting, and deleting the token owner's comments. A reply or reaction posts as the token's owner. | `comments reply`, `react`, `unreact`, `delete` → `postComment`, `postCommentReaction`, `deleteCommentReaction`, `deleteComment`                                                             | `comments reply`, `react`, `unreact` and `delete` fail. Listing still works.               |

#### Optional

| Scope                  | What it is for                                                                                                                                          | Without it                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `library_content:read` | Published components, component sets and styles of a library you can use but cannot open as a file. `file_content:read` covers every file you can open. | The catalog commands miss what comes only from such a library. Nothing fails with an error. |

#### Granted ahead, not used yet

No command uses these yet. They are worth granting now, so that a new feature does not need a new token. Without them, nothing fails today.

| Scope                                                 | What it would be for                                                                                                                                              |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `selections:read`                                     | The user's most recent selection in Figma, so an agent can tell what they are pointing at                                                                         |
| `file_versions:read`                                  | Version history: whether and when a file changed since the last read, before reading anything bigger                                                              |
| `file_metadata:read`                                  | A file's name and last change, a cheap check that counts against a looser rate limit                                                                              |
| `current_user:read`                                   | Who the token belongs to, so the token owner's comments can be told from other people's                                                                           |
| `library_assets:read`, `team_library_content:read`    | Library and team-wide catalogs: components, component sets and styles published from any file in a team (`/v1/teams/:team_id/{components,component_sets,styles}`) |
| `folders:read`, `folder_metadata:read`                | Finding files in a folder by name instead of pasting links                                                                                                        |
| `file_dev_resources:read`, `file_dev_resources:write` | Dev Mode links on layers, to link a Figma frame to the code or page that implements it, and back                                                                  |
| `webhooks:read`, `webhooks:write`                     | Figma notifying of new comments instead of gooder-figma-loop asking. It needs an address Figma can reach from the internet.                                              |

#### Not available, or not needed

- **Enterprise plan only:** `file_variables:read` (the `variables` command → `getLocalVariables`), `library_analytics:read` and every `org:*` scope. On other plans Figma does not offer them, and `variables` returns HTTP 403; use the gooder-figma-loop plugin's `tmp/figma_dump.json` as the source of variables instead.
- **Being phased out:** `files:read`, `projects:read` and `project_metadata:read`. The `folders:*` scopes replace the last two.

Of the write scopes, only `file_comments:write` is used, and none of the write scopes above can change or delete a design. Figma renames scopes occasionally: older docs used `files:read` for what the UI now calls `file_content:read`. If a name in the token-creation UI doesn't match this section, match by description rather than exact string and update this doc.

### Plan requirements

Figma gates some endpoints behind paid plans. These apply regardless of scope:

- **Files, images, components, styles** — work on any plan as long as your Figma account can open the file in the Figma UI.
- **`/v1/files/:key/variables/local`** (the `variables` command) — requires the `file_variables:read` scope, which Figma only exposes to Enterprise-plan accounts. On non-Enterprise accounts the scope isn't selectable when creating a token, and a token without it returns `403: Invalid scope(s) … This endpoint requires the file_variables:read scope`. If you're not on Enterprise, skip the `variables` command entirely and use `figma_dump.json`, written by `pull` or the gooder-figma-loop plugin, as the source of variables. If the project also keeps a token stylesheet at `public/css/design_tokens.css`, `lint` parses it automatically for color suggestions — no variables API needed.

### .env setup

The consuming project owns `.env` at its root (git-ignored). Copy this package's [`.env.example`](.env.example) to `.env` and fill in:

```dotenv
FIGMA_LOOP_TOKEN=figd_...
FIGMA_FILE_KEY=AbCdEfGhIjKlMnOpQrStUv

# Optional — directory for figma_dump.json, lint/plan reports, and `--keep`
# raw API dumps. Relative paths resolve against the project root; absolute
# paths are honored as-is. Defaults to `tmp/`.
FIGMA_LOOP_TEMP_DIR=tmp
```

The CLI does not read `.env` itself; the process that starts it has to provide the variables. The simplest way is an npm script in the consuming project that loads `.env` with Node's built-in `--env-file` flag:

```json
{
  "scripts": {
    "figma": "node --env-file-if-exists=.env node_modules/gooder-figma-loop/dist/cli.js"
  }
}
```

Then run `npm run figma -- <command> [options]`. The `--` separates npm's flags from the CLI's. Every `npx gooder-figma-loop <command>` example below works the same way through that script.

Alternatives:

```bash
# Inline environment (bash / WSL)
export FIGMA_LOOP_TOKEN=<token>

# PowerShell
$env:FIGMA_LOOP_TOKEN = "<token>"

# Per-call flag
npx gooder-figma-loop <command> --token <token>
```

The library itself never reads `.env` files — keep env loading at the entry point (an npm script, a shell export, or your framework's runtime config).

## CLI

```text
gooder-figma-loop <command> [options] [<url-or-ids>]
```

The last positional may be either a Figma URL (file key + node ids extracted automatically) or a comma-separated list of node ids. If neither a URL/ids nor the corresponding flags are provided, the CLI prompts when stdin is a TTY; in non-interactive environments it errors with a clear message.

```bash
# Paste a Figma URL straight from the browser
npx gooder-figma-loop export-svg --out app/assets/icons --transform auto \
  'https://www.figma.com/design/AbCdEfGhIjKlMnOpQrStUv/Example?node-id=87-3137'

# Or just ids as a trailing positional
npx gooder-figma-loop export-svg --out app/assets/icons --transform auto 87-3137

# Or flags
npx gooder-figma-loop export-svg --out app/assets/icons --transform auto --ids 94-11005,87-3137

# Interactive — prompts on stderr when ids/file are missing
npx gooder-figma-loop export-svg --out app/assets/icons --transform auto
#   → Enter Figma URL or node id(s): _

# Dump the local variables (design tokens) as JSON
npx gooder-figma-loop variables --out tmp/variables.json

# Fetch node subtrees as JSON. Style refs are rewritten in place from
# REST's `<page>:<node>` form to canonical `S:<hash>`, so consumers can
# look them up directly in `figma_dump.json`.
npx gooder-figma-loop blueprint 750-2556

# Dump catalogs
npx gooder-figma-loop components
npx gooder-figma-loop component-sets
npx gooder-figma-loop styles

# Lint a node subtree for design-token hygiene
npx gooder-figma-loop lint 750-2556
```

### Commands

- `export-svg`: Render Figma nodes as SVG to `--out <dir>`. Supports `--transform <mode>` to rewrite colors, strip `width`/`height`, and flatten empty `<g>` wrappers.
- `blueprint`: Fetch nodes as JSON. Style refs are canonicalized from `<page>:<node>` to `S:<hash>` so consumers can look them up in `figma_dump.json`.
- `variables`: Fetch local variables (Enterprise plan required for `/variables/local`).
- `components` / `component-sets` / `styles`: Fetch file-level catalogs as JSON.
- `lint`: Lint a node subtree for design-token hygiene; writes a Markdown report to stdout. See _Design lint_ below.
- `plan`: Build a Figma-to-Vue translation inventory of SFCs, CSS classes, and bindable props. See _Translation plan_ below.
- `audit-refs`: The reverse of `plan` (code → Figma). Scans `app/components/*.vue` for their `node-id` header comments and verifies each node still exists and still names the same SFC. Takes no node-id (reads the codebase); file keys come from each component's own comment. Prints a table; exits non-zero on any missing/mismatched ref, so it can gate CI alongside the token audit.
- `comments`: Read and answer the file's comment threads. `comments` (or `comments list`) prints the open threads, newest first: number, comment id, author, time, the layer the comment is pinned to, the message, replies, reactions and a link. `--all` adds resolved threads; `--out <path>` writes them as JSON. `comments reply <id> <text>` replies to a thread's root comment (Figma refuses a reply to a reply). `comments react <id> [emoji]` and `comments unreact <id> [emoji]` add or remove a reaction, `:white_check_mark:` by default. `comments delete <id>` deletes a comment the token's owner wrote. A Figma URL among the arguments sets the file. Figma's API cannot resolve a thread, so resolving stays a click in Figma.

### Common options

- `--file <key>`: File key. Falls back to `FIGMA_FILE_KEY`.
- `--ids <a,b,c>`: Node ids. `a:b` and `a-b` are both accepted and normalized.
- `--out <path>`: Output file (JSON commands) or output directory (`export-svg`).
- `--token <value>`: API token. Falls back to `FIGMA_LOOP_TOKEN`.
- `--transform <mode>`: `auto`, `currentColor`, `cssVar`, or `off`. See _Transform modes_ below.
- `--scale <n>`: Image render scale for `export-svg`.
- `--absolute-bounds`: Pass `use_absolute_bounds=true` to Figma.
- `--keep`: Save every raw Figma JSON response to `$FIGMA_LOOP_TEMP_DIR` (default `tmp/`). Implies verbose output.
- `--debug`: Print transform details on stderr and embed a provenance header in each generated file.
- `--help`, `-h`: Show usage.

### Transform modes (`--transform`)

When set, the `--out` SVGs are post-processed using the node tree + styles map to recover design-token intent. Figma's rendered SVG bakes hardcoded hex (e.g. `stroke="#E9483D"`) even when the source paint binds to a variable — this mode reverses that.

- `auto` — if the SVG is monotone AND the color is token-bound, rewrite to `currentColor`; multi-color icons are left alone. Recommended default for icon sets.
- `currentColor` — force `currentColor` for every token-bound color, even multi-color icons.
- `cssVar` — emit `var(--<name>)` per color using a caller-supplied resolver (library only; CLI falls back to `currentColor` when a resolver isn't available).
- `off` — no color rewriting (structural cleanup still applies).

Paint-style and variable names whose label ends in `| tech` are rejected (throws by default — those are design-time placeholders that must not land in the codebase).

Every mode also strips `width`/`height` from the `<svg>` root (so `@nuxt/icon`'s `1em` sizing works), drops unused `xmlns:xlink`, and flattens attribute-less `<g>` wrappers.

### Design lint (`lint`)

`lint` walks the node subtree you point it at and validates it against a small set of rules. It's the first step before translating a Figma frame into Vue — findings mean "fix this in Figma, otherwise the generated code will carry the sloppiness forward." Each finding links back to the Figma node.

By default the Markdown report is written to `$FIGMA_LOOP_TEMP_DIR/<stamp>-lint-<node-name>-<node-id>.md` (default `tmp/`) (e.g. `2026-05-05_18-40-32-lint-view-header-44-33.md`) and only the path is printed on stdout. Date-first so directory listings sort newest at the top; the node name + id make multiple reports for different roots easy to tell apart. Markdown in a raw terminal is hard to skim, so open the `.md` in your editor. Pass `--stdout` to print the report body instead (for pipes or an agent consuming it programmatically).

```bash
# Default: writes tmp/<stamp>-lint-<node-name>-<node-id>.md, prints the path
npx gooder-figma-loop lint 'https://www.figma.com/design/<key>/<name>?node-id=750-2556'
npx gooder-figma-loop lint 750-2556

# Print the report to stdout (for pipes, agents, CI)
npx gooder-figma-loop lint --stdout 750-2556

# Suppress rules that are too noisy right now
npx gooder-figma-loop lint --suppress default-layer-name,unbound-fill 750-2556

# Use a specific token CSS (default is auto-detected public/css/design_tokens.css)
npx gooder-figma-loop lint --palette path/to/tokens.css 750-2556

# Skip palette loading entirely (no "Suggested: var(--…)" hints)
npx gooder-figma-loop lint --no-palette 750-2556
```

**Color-token suggestions.** The `unbound-fill` / `unbound-stroke` rules compare the raw hex against the project's token palette. When the CLI finds a `public/css/design_tokens.css` (walking up from the current directory), each matching hex gets a trailing `Suggested: var(--token_name)` hint with up to two alternates, ranked semantic → `--ns_*` → `--base_*` (base tokens are marked by the `base_` infix; the "never consume base directly" rule is respected in the ordering). No Figma API call required — the palette is the committed CSS, which is also the source of truth for Vue components.

**How findings are organized.** `lint` always fetches the full file alongside the requested subtree and walks the inheritance tree the way Figma represents it. When the walker encounters an INSTANCE node, it dives into the component master subtree first (deduped — each master is linted once per call) and then comes back to lint the instance node itself and its `overrides[]` entries. As a result, every finding falls into one of three categories that drive the report's section structure:

- **Component issues** — root cause inside a component master. Fixing the master propagates to every instance that uses it. Each finding carries an `instanceCount` (number of master usages reachable from the linted scope) and the bullets within a rule group are sorted by `instanceCount` desc — biggest blast radius first. When `instanceCount > 1` the bullet ends with `(affects N instances)`.
- **Instance override issues** — a per-instance `overrides[]` entry diverges from master in a field this rule cares about (its `pinningFields`). Fix is local to that one instance.
- **Other issues** — top-level subtree findings: instance nodes the user placed directly (their own `componentProperties`, `name`, etc.) and ordinary subtree nodes (FRAMEs, VECTORs) that aren't inside any component master.

Empty sections are omitted. The report header still shows total counts and severity tallies first.

Rules v0:

- `default-layer-name` (`warn`): Flags Figma default names (`Frame 42`, `Rectangle 7`, `Vector`, etc.).
- `unbound-fill` (`warn`): SOLID fills with no `boundVariables.color` and no `styles.fill` reference.
- `unbound-stroke` (`warn`): Same logic for strokes (`boundVariables.color` / `styles.stroke`).
- `unbound-text-style` (`warn`): `TEXT` nodes missing a text-style reference (`styles.text`).
- `design-time-style` (`error`): Paint/text style name ends with `| tech`.
- `design-time-variable` (`error`): Any `boundVariables` reference to a variable that `TokenIndex.isDesignTime` flags as design-time (source variable name ends with `| tech`).
- `auto-layout-child-sizing` (`warn`): In an auto-layout parent, non-floating children should be horizontal `FILL` and vertical `HUG`.
- `remote-phantom-component` (`warn`): A `remote: true` instance whose virtual children match a descendant of a local component.
- `unknown-token-binding` (`error`): A `boundVariables` / `styles.*` id is missing from `figma_dump.json`, or present in `_unresolved`.
- `unlinked-library-variable` (`warn`): Binding resolves to a remote variable, but its source library is not subscribed in Figma.
- `kebab-named-variable` (`warn`): Local variable bare name (after `--` / `base_` strip) uses `-`; rename in Figma.
- `kebab-named-global-class` (`warn`): `.foo-bar` layer (Rule 1). `blueprint` / `plan` auto-rewrite to `.foo_bar`; rename in Figma.

Exit codes: `0` if no `error`-severity findings, `1` if any — warnings never block. Designed to compose: pipe the report into a file, or let the calling workflow decide whether to proceed, re-check, or bail.

**Black-box subtrees.** Both `lint` and `plan` honor four layer-naming / description conventions that suppress descent into a subtree, so noisy or not-yet-implemented regions don't pollute reports:

- A layer whose name starts with `[ignore]` (e.g. `[ignore] complex chart`) is a deliberate black box. `lint` skips it from every rule **silently** — no finding emitted; `plan` emits one `placeholder-regions` finding telling the implementer to drop a `<Placeholder figma-src="…"/>` in the parent Vue and stop there.
- A layer whose name starts with `[tbd]` (e.g. `[tbd] sales chart`, or just `[tbd]`) marks a **design gap** — the designer hasn't decided what goes there. Same code shape as `[ignore]` (drop a `<Placeholder figma-src="…"/>`), but `lint` emits one `pending-design-gap` warning per `[tbd]` marker so the count of unfilled gaps stays visible across reviews. The subtree contents are still skipped from other lint rules — they're placeholder by definition. `plan`'s `placeholder-regions` finding carries a "design gap (TBD)" suffix in its details.
- A Figma component (or component-set) whose **description** contains `[placeholder]` means "create the SFC as an empty shell — same place as in Figma, no internal implementation." `plan` still inventories the component (with a "create as empty shell" annotation in `component-sets`) but doesn't enumerate its inner classes / props. `lint` skips into the instance subtree entirely.
- A Figma component whose **description** contains `[design-time]` (typically a `:state` enumerator showing hover/active/selected variants) is **not** a Vue SFC — it documents states that translate to CSS pseudo-classes on the consuming component. `plan` emits one `design-time-states` to-do per such component instead of the usual `component-sets` finding. `lint` skips the subtree entirely.

**Master placeholders that consumers must commit — `[replace]` variables / styles.** A variable or style whose Figma source name begins with `[replace]` (e.g. `[replace]`, `[replace] icon-fill`, `[replace] padding`, `[replace] label`) is the master designer's loud "commit this" placeholder. It's a real shipped variable (renders in the design as something attention-grabbing — magenta for colors, an obviously wrong number for sizing, etc.), expected on a master, but **must be overridden** at every concrete usage.

Applies to **any bindable property** — not just fills:

- paint / text / effect / grid styles via `node.styles.<slot>`
- top-level `boundVariables`: corner radius, opacity, min/max sizes, padding, item spacing, text content (`characters`), and so on
- per-paint variable bindings on `fills[i]` / `strokes[i]`
- per-effect variable bindings on `effects[i]` (shadow color, blur radius, etc.)

`lint`'s `replace-not-overridden` rule enforces the asymmetry:

- `[replace]` binding on a master's own ink (a layer directly inside a `COMPONENT` / `COMPONENT_SET`) → silent. The placeholder is the master's signal to consumers.
- `[replace]` binding on an INSTANCE (top-level or nested inside another master) → error. The instance is a concrete usage; the designer has chosen "use this component here" and must commit a real value.

Distinct from `| tech` (the design-time marker, forbidden everywhere): `[replace]` ships in code (the master Vue SFC consumes it as a real `var(--…)`), it just expects every caller to override. Names carrying both prefixes (`[replace] | tech`) defer to the design-time rule — `replace-not-overridden` stays silent so messages aren't doubled.

#### Known limitations & follow-ups

- **Visibility filtering is incomplete across binding-scrutinizing rules.** `unbound-fill` / `unbound-stroke` already check `paint.visible === false` (via the shared `isUnboundSolid` helper), but `design-time-variable`, `design-time-style`, `unlinked-library-variable`, and `replace-not-overridden` currently inspect bindings regardless of the carrier's `visible` flag. Result: a stroke (or fill, or effect) toggled off in Figma but still carrying a binding produces a finding even though it doesn't render. For example, a component master whose `strokes[0].visible` is `false` but whose stroke still carries a stale `| tech` binding — currently fires `design-time-variable` + `unlinked-library-variable` even though the stroke is invisible. To fix: extract a small `isVisiblePaint(p)` / `isVisibleEffect(e)` helper into [`_shared.ts`](src/lint-rules/_shared.ts), call it before every per-paint / per-effect binding check across the four rules. Master-level findings would then drop when the binding is parked on an invisible carrier; instance-level findings would clear independently if each instance's carrier is also off.
- **`replace-not-overridden` granularity is master-walk-level, not per-user-instance.** The rule walks each INSTANCE's rendered subtree (so leaks fire at exact rendered positions with deep links), but it does not re-walk per user-level outer-instance — meaning `affects N instances` aggregates the master-walk's count even when 1 of those N user-level instances individually overrode the leaked field at the call site. True per-user-instance accuracy would require the walker to descend into user-level INSTANCE children. Acceptable noise for v1; revisit if false positives accumulate.
- **`unlinked-library-component` rule (planned, not implemented).** Component-side analog of `unlinked-library-variable`: catch INSTANCE nodes whose master is `remote: true` but whose source library is no longer subscribed to this file. The instance still renders (Figma keeps a local subscribed copy of the master once a node bound to it), but designers can't browse/rebind from the Assets panel, and the binding is at risk if the cached copy is ever evicted. Today this case slips through every existing rule; the closest match is `remote-phantom-component`, which only fires on the narrower "remote master shadows a local with the same internal structure" case. Decisions captured for whoever picks this up:
  + **Detection method: probe each unique remote `componentKey` via `figma.importComponentByKeyAsync(key)`** in the plugin (mirrors how `unlinked-library-variable` resolves subscriptions through `getAvailableLibraryVariableCollectionsAsync`). Probing gives a definitive per-key answer; a looser "infer from variable-collection subscription map" proxy was rejected because it misses the components-only-unsubscribed edge case.
  + **Severity: error**, not warn. The variable counterpart is a warn because a dangling variable binding is recoverable from the picker once the library is re-linked; a remote component whose library is unsubscribed is closer to "component master is unreachable" — actionable, not just unsightly.
  + **Data location: deferred.** Today the obvious home is `figma_dump.json` (it already carries library-subscription info via `Collection.library`), but by the time this lands the JSON will likely have grown into a richer `meta.json` covering more than tokens. Decide at implementation time which file owns the `unlinkedComponentKeys` (or similar) field; whichever it is, keep the same content-hash discipline.
  + **Naming reservation:** use `unlinked-library-component` for this rule. `remote-phantom-component` stays reserved for the duplicate-shadow case it currently denotes.
- **Compaction rules don't expose canonical defaults — `restoreDefaults` / `getNodeFieldDefault` (planned, not implemented).** [`blueprint-compact.ts`](src/blueprint-compact.ts) carries each strike rule as `{ field, isDefault }` — the predicate that decides "should we drop this?" but no programmatic answer to "what does missing mean?". Today that's fine: the only consumers of compacted blueprints are humans and LLMs, both reading from `tmp/` with the conventions documented in prose. When a programmatic consumer appears (code-gen tool emitting Vue SFCs, a renderer that needs the verbose form), refactor each rule registry to also carry `defaultValue: () => …` (a factory, not a bare value, so object/array defaults don't alias across nodes). That unlocks two helpers: **`getNodeFieldDefault(field)`** for direct lookup and **`restoreDefaults(node)`** as the inverse of `compactDefaults`. Mirror the same shape across `PAINT_FIELD_DEFAULTS`, `STYLE_FIELD_DEFAULTS`, and `COMPONENT_PROPERTY_FIELD_DEFAULTS`. Keep `isDefault` and `defaultValue` separate — `isDefault` is the strippability predicate (often more lenient, e.g. tolerates extra keys on a `complexStrokeProperties` object), `defaultValue` is the canonical restorable form (strict — exactly what Figma emits when nothing's been touched). Internal-noise rules with no canonical value (`layoutVersion`, `absoluteRenderBounds`) get only `isDefault`; restoration skips them. Trigger to revisit: the moment something other than a human or LLM reads compacted blueprint JSON.

### Translation plan (`plan`)

`plan` is the companion to `lint`. Where `lint` answers "is the Figma subtree clean enough to implement?", `plan` answers "once it's clean, _what_ do I actually need to build?" It applies the layer-naming conventions in [docs/conventions.md](docs/conventions.md) to produce an inventory with a per-item status:

1. **Components** — one Vue SFC per Figma component (or component-set). Names are pure transliterations of the Figma name (PascalCase, no prefix). Figma component names matching an SVG under `app/assets/icons/` are marked "present as icon" instead of "missing Vue SFC". When the component description contains `[placeholder]`, the row is annotated "create as empty shell, no internal implementation" and the planner doesn't descend into the subtree.
2. **Global CSS classes** — every `.foo` layer in Figma expects a matching class in `public/css/main.css` (or the page-specific stylesheet). Unmatched classes get a missing entry.
3. **Bindable properties** — every `{foo}` layer is a placeholder for data; these are always emitted as action items since the planner doesn't grep templates to verify the binding was already wired.
4. **Placeholder regions** — every `[ignore]`- or `[tbd]`-prefixed layer becomes one to-do: "drop a `<Placeholder figma-src="…"/>` in the parent Vue component." Use `[ignore]` for parts of the design that intentionally won't be translated (complex charts, third-party embeds, WIP regions); use `[tbd]` for design gaps the designer hasn't filled in yet. The subtree under either marker is a black box — no other rules fire on its contents. The `[tbd]` flavor also surfaces in `lint` as a `pending-design-gap` warning so the count stays visible.

Output parity with `lint`: by default writes to `$FIGMA_LOOP_TEMP_DIR/<stamp>-plan-<node-name>-<node-id>.md` (default `tmp/`) and prints only the path + a one-line summary on stderr. Pass `--stdout` for piping.

```bash
# Default: writes tmp/<stamp>-plan-<node-name>-<node-id>.md, prints the path
npx gooder-figma-loop plan 'https://www.figma.com/design/<key>/<name>?node-id=750-2556'
npx gooder-figma-loop plan 750-2556

# Print the plan to stdout (for pipes, agents, CI)
npx gooder-figma-loop plan --stdout 750-2556

# Override the project roots the plan cross-references against
npx gooder-figma-loop plan --components-dir packages/design-kit/components 750-2556
npx gooder-figma-loop plan --global-css app/assets/css/app.css 750-2556
```

The tool auto-detects the project root by walking up from the current directory looking for a directory that contains both `app/` and `public/` — a Nuxt 4 app layout. `--components-dir` and `--global-css` override the defaults (`<root>/app/components` and `<root>/public/css/main.css`); the icons directory is always `<root>/app/assets/icons`.

Rules v0:

| Rule id               | Description                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `component-sets`      | Figma components/sets → `app/components/<PascalCase>.vue` (or icon SVG). When the component description contains `[placeholder]` the row is annotated "create as empty shell, no internal impl." |
| `global-css-classes`  | Layer names starting with `.` → classes in `public/css/main.css`.                                                                                                                                |
| `bindable-properties` | Layer names wrapped in `{…}` → Vue props / bindings, one to-do per unique id.                                                                                                                    |
| `placeholder-regions` | Layer names prefixed with `[ignore]` (intentional skip) or `[tbd]` (design gap) → drop a `<Placeholder figma-src="…"/>` in the parent component; subtree is not implemented.                     |
| `design-time-states`  | Components whose description contains `[design-time]` → CSS pseudo-classes on the consuming component (`:hover`, `:active`, `&.selected`, …); no Vue SFC.                                        |

Exit codes: `0` if nothing is missing, `1` if any row is `missing`. Compose with CI: "implementation is complete when `plan` exits 0 and `lint` exits 0."

### Output conventions

- **stdout** — one written file path per line for file-producing commands (`export-svg`, `lint`, `plan`), JSON for JSON commands, or the Markdown report body when `--stdout` is passed to `lint` / `plan`. Pipe-friendly.
- **stderr** — prompts, warnings, summary lines for `lint` / `plan`, and (with `--debug`/`--keep`) `[transform]` / `[debug]` detail lines.
- Exit code: `0` on success, `1` on any argument/auth/API/filesystem error. `lint` also returns 1 on any `error`-severity finding (warnings never block). `plan` returns 1 whenever any row is `missing` — so `plan` can be a CI gate: "implementation is complete when `plan` exits 0 and `lint` exits 0."

### Provenance headers (`--debug`)

`--debug` adds a header to each generated file recording the command, Figma URL, and timestamp — so future-you can regenerate or cross-reference.

_SVG_ — the command goes in an XML processing instruction (which allows `--` freely, unlike comments); the rest in a comment:

```xml
<?figma-loop-run "npx gooder-figma-loop export-svg --ids 87:3137 --out ... --transform auto --debug" ?>
<!--
  Generated by gooder-figma-loop.
  The <?figma-loop-run ...?> above is the exact shell command to regenerate this file.
  Figma: https://www.figma.com/design/<key>/?node-id=87-3137
  When:  2026-04-23T12:53:52.894Z
-->
<svg viewBox="0 0 7 14" …>
```

_JSON_ (commands written to `--out`) — a root `_debug` key is prepended with the same metadata. When JSON goes to stdout instead, raw JSON stays on stdout (pipe-safe) and the meta line goes to stderr.

_`--keep` raw dumps_ are unchanged — they're verbatim Figma API responses and stay pristine regardless of `--debug`.

### `FIGMA_LOOP_FLAGS` — default flags

Set `FIGMA_LOOP_FLAGS` in `.env` to flags you want applied to every invocation (user-supplied flags on the command line still override, last-wins):

```dotenv
FIGMA_LOOP_FLAGS=--transform auto --debug
```

## Library

```ts
import {
	createFigmaClient,
	exportNodesAsSvg,
	transformSvg,
	resolveExportName,
	parseFigmaUrl,
} from 'gooder-figma-loop';

const client = createFigmaClient({
	token: process.env.FIGMA_LOOP_TOKEN!,
	fileKey: 'AbCdEfGhIjKlMnOpQrStUv',
	onRawResponse: (ctx) => console.log(ctx.path, ctx.data),
});

// Structural data
const file = await client.getFile();
const nodes = await client.getNodes(['750:2556']);
const vars = await client.getLocalVariables();

// Export icons — fetches /v1/images + /v1/files/:key/nodes in one batch,
// writes slugified filenames derived from component-set + variant
// (e.g. `logo-symbol-outline.svg` for variant `style=outline` of set `logo-symbol`).
await exportNodesAsSvg(client, ['87:3137', '94:11005'], 'app/assets/icons', {
	transform: 'auto',
});

// Parse a browser-copied Figma URL
const info = parseFigmaUrl('https://www.figma.com/design/ABC/Example?node-id=87-3137');
//   => { kind: 'design', fileKey: 'ABC', nodeIds: ['87:3137'], fileName: 'Example' }

// Post-process a raw SVG you obtained elsewhere
const { svg, changes, warnings } = transformSvg(rawSvg, { node, styles }, { mode: 'auto' });

// Lint a node subtree and get structured findings (or a rendered Markdown report).
// `lintNodes` fetches the requested subtree AND the full file in parallel — the
// full file is needed to walk component masters during linting, so each issue
// gets reported once at its source-of-truth location with `instanceCount`
// reflecting how many usages it affects. If the file fetch fails, `lintNodes`
// rejects rather than degrading silently.
import { lintNodes, renderReportMarkdown } from 'gooder-figma-loop';
const report = await lintNodes(client, 'ABC', ['750:2556'], { suppress: ['default-layer-name'] });
console.log(renderReportMarkdown(report));
for (const f of report.findings) {
	// f.ruleId, f.severity, f.nodeId, f.figmaLink, f.message
	// f.kind         — 'master' | 'override' | undefined (legacy shape only)
	// f.instanceCount — present on master findings inside a component subtree;
	//                   number of times that master is referenced in scope
}

// Produce a Figma → Vue translation plan. The caller owns filesystem
// observation (existing components / classes / icons) so `runPlanOnResponse`
// stays pure and testable.
import { planNodes, renderPlanMarkdown } from 'gooder-figma-loop';
const plan = await planNodes(client, 'ABC', ['750:2556'], {
	inspections: {
		existingComponents: new Set(['ViewHeader', 'Button']),
		existingGlobalClasses: new Set(['explorer', 'main']),
		existingIcons: new Set(['panel-right', 'chevron-up']),
		componentsDir: 'app/components',
		globalCssFile: 'public/css/main.css',
		iconsDir: 'app/assets/icons',
	},
});
console.log(renderPlanMarkdown(plan));
// plan.findings[i].status === 'present' | 'missing'
```

Types come from the official `@figma/rest-api-spec` package and are re-exported (`GetFileResponse`, `GetFileNodesResponse`, `GetImagesResponse`, etc.) so callers don't need to add that dep themselves.

Retry behavior: `429` (respecting `Retry-After`) and `5xx` retried up to 3 attempts. Override via `retry: { maxAttempts, baseDelayMs }`.

## Pull through an agent (`pull`)

`pull` refreshes `figma_dump.json`, and with `--raw-css <path>` its raw CSS mirror, without the plugin and without a token. It runs the plugin's dump code inside Figma through `use_figma`, the tool of Figma's remote MCP server that executes Plugin API code. That server admits only allowlisted MCP clients (VS Code, Cursor, Claude Code and the like), so `pull` cannot call it itself; an agent connected to it does, following what `pull` prints.

```bash
npx gooder-figma-loop pull 'https://www.figma.com/design/<key>/<name>'   # first run without FIGMA_FILE_KEY
npx gooder-figma-loop pull --raw-css public/css/design_tokens_raw.css
```

Each run either finishes (`DONE`, with a summary of what changed) or prints the next step:

```text
NEXT STEP (round 1): call the Figma MCP tool `use_figma` with
  fileKey:     <key>
  description: gooder-figma-loop pull, round 1 (read-only)
  code:        the full contents of tmp/figma-loop-pull/request-1.js (9.7 KB), unchanged
Save the tool's result, unchanged, to tmp/figma-loop-pull/result-1.json — or, if the tool reports an error, its error text.
Then run `gooder-figma-loop pull` again.
```

How it works:

- **The snippet** is [plugin/pull-entry.ts](plugin/pull-entry.ts), bundled with [plugin/dump.ts](plugin/dump.ts) to `dist/pull-snippet.js` by `npm run build`. The plugin and `pull` share one copy of the dump code. The snippet only reads.
- **Only changes travel.** The request carries a hash of each section of the local dump — `collections`, `variables`, `styles`, `components`, `unresolved` — and the snippet returns only the sections whose hash differs. When nothing changed, a pull is one call.
- **Chunks.** `use_figma` rejects results over 20 KB, so changed sections are cut into chunks of about 12 KB; what does not fit in one result comes in the next round.
- **Checksums.** An agent saves the result through its model, so each chunk carries a checksum computed in Figma, and `pull` asks for the result again if a single character differs. It finds the result whether saved as bare JSON, as a JSON string, as an MCP tool result, or inside surrounding text.
- **Starting over.** If Figma changes between rounds, or the local dump changes while a pull runs, the pull starts over.
- **State** between rounds is kept in `$FIGMA_LOOP_TEMP_DIR/figma-loop-pull/` and removed when the pull finishes. A pull left unfinished for an hour is abandoned on the next run; `--restart` abandons it at once.
- **File key and name.** The key comes from a trailing URL, `--file`, or `FIGMA_FILE_KEY`. The name is kept from the existing dump, because `figma.root.name` reads "Document" under `use_figma`.

`dump.ts` covers two differences between the runtimes: `use_figma` has no `loadAllPagesAsync`, so pages load one at a time through `setCurrentPageAsync`; and reading a property a node type lacks throws there instead of returning `undefined`, so every optional property is read behind an `in` check.

Each round is one MCP tool call, and Figma limits those per seat and plan ([rate limits](https://developers.figma.com/docs/figma-mcp-server/rate-limits-access/)).

## Plugin (Figma side)

`pull` builds the same `figma_dump.json` without the plugin; the plugin stays for its other tools, and for when no agent with Figma's MCP server is at hand.

The REST endpoint `/v1/files/:key/variables/local` is gated behind the Enterprise plan, so non-Enterprise tokens get a 403 and the raw REST node payload only carries opaque `VariableID:44:95`-style references in `boundVariables`. Without the plugin's local registry, `lint` / `plan` have nothing to resolve those ids against. The in-app **Plugin API** has the same data with no plan gate, so a small Figma-side plugin (the `plugin/` directory of this repository) recovers the variable names + ids and writes them out as a `(figma_dump.json, design_tokens_raw.css)` pair. The CLI's resolution against `figma_dump.json` lets `boundVariables.*.id` references back to token names without an Enterprise token.

It exports paint / text / effect / grid **styles** in the same JSON as the variables, so a single resolution file covers both. Variable names are snake-cased, `base_` is stripped, and px values are converted to rem on the way into the CSS output (see _Conventions in the CSS output_ below).

**Kebab-named variable warnings.** The snake-casing pass auto-fixes `floating-panel-bg` → `floating_panel_bg` on the way into JSON / CSS, but each fix is also surfaced as a warning. After the build, every offender is logged via `console.warn` (open **Plugins → Development → Open Console**) and the plugin's status line appends `· N kebab-named` so the count is visible without flipping to the console. Lint's `kebab-named-variable` rule is the loud channel for the same issue — both surfaces nudge the user to rename the variable in Figma so the source matches code.

### Build

```bash
npm install            # in the gooder-figma-loop repository
npm run build:plugin
```

Compiles `plugin/plugin.ts` → `plugin/dist/plugin.js`. The full `build` script also builds the plugin, so `npm run build` builds both the CLI and the plugin.

### Run (in Figma)

1. Open the Figma desktop app and the file you want to export from.
2. **Plugins → Development → Import plugin from manifest…** → pick `plugin/manifest.json`: in a project that installed the package, `node_modules/gooder-figma-loop/plugin/manifest.json`, which runs the prebuilt plugin; in a clone of the repository, the same path in it, which you can rebuild with your own script in the script slot. (One-time setup.)
3. **Plugins → Development → gooder-figma-loop** opens the plugin's panel.
4. Click **Copy figma_dump.json** (the last row, a fallback for `pull`) → paste into `figma_dump.json` in `$FIGMA_LOOP_TEMP_DIR` (default `tmp/`).
5. Click the CSS icon beside it → paste into the raw CSS file your project keeps (the path you give `pull --raw-css`).

Both blocks also mirror to the dev console (Plugins → Development → Open Console) as a fallback if the clipboard write fails.

### Script slot (`figma-execution`)

[plugin/figma-execution.ts](plugin/figma-execution.ts) exports `figmaExecute(selection)` and two strings the panel shows before it runs: `figmaExecutionTitle`, the Run button's label, and `figmaExecutionDescription`, the sentence above it saying what will change. Without a title the button stays disabled, as it does for the empty placeholder that [scripts/ensure-figma-execution.ts](scripts/ensure-figma-execution.ts) writes when the file is missing, so the plugin always builds. The file is git-ignored scratch: a one-off script lives there until it has run.

On **Run**, the plugin saves a named checkpoint, `Before: <title>` (`figma.saveVersionHistoryAsync`), then runs the script with the current selection and shows the string it returns in the status line and the console. A script runs once per opening of the plugin.

It is the route for every change to the Figma file, because `use_figma` (the MCP tool) cannot save the checkpoint. Changes go through the plugin, never through `use_figma`; use `use_figma` only to read.

**Procedure for an agent.** A change is a script the agent writes and the user runs:

1. Write the script into `plugin/figma-execution.ts` as `export async function figmaExecute(selection: readonly SceneNode[]): Promise<string>`, with two declarations the panel shows before the user runs it:
   - `export const figmaExecutionTitle = '<the change, in a few words>'` — the Run button's label. Without it the button stays disabled, as it does for the empty placeholder.
   - `export const figmaExecutionDescription = '<what it changes, in a sentence a designer can check>'` — shown above the button, after "Saves a checkpoint named `Before: <title>`, then".
2. Don't save a checkpoint in the script: the plugin saves one, named `Before: <title>`, before every run.
3. The script returns a summary of what it changed, with node, variable and style ids; the plugin shows it in its status line and logs it to the console.
4. Run `npm run build:plugin` in the package, then ask the user to open the plugin (**Plugins → Development → gooder-figma-loop**), read what the panel says Run will do, click **Run:** `<title>` and report the message in the status line. The button runs a script once per opening of the plugin.
5. Check the result: `pull` for variables and styles, a read-only `use_figma` call or a screenshot for layers. Figma stores some numbers with less precision — 140% comes back as 139.9999976% — so compare with a small tolerance.
6. Once the result is confirmed, delete the script file and rebuild the plugin; the build puts the empty placeholder back, and the Run button is disabled again.

What the script may change:

- **Component masters are left alone by default.** Make the change on a separate page or section, or on an instance of the component, and let a designer promote it to the master. Change a master directly only when the change is well understood and controlled: its exact scope known, the checkpoint saved, the result checked.
- **Load fonts before touching text** (`figma.loadFontAsync`); the plugin runs in the user's Figma Desktop, so it can use the fonts installed there.
- The script runs in the user's Figma window, so it may use their current selection — the `selection` it is given.

### Drift warning between the two files

Both outputs carry a fresh `_generatedAt` ISO timestamp at the top — set **per click** (each "Copy" press re-fetches live data, so two clicks at different times stamp different times even when the underlying Figma data hasn't changed):

- CSS: `/* @figma-loop-generated-at 2026-05-02T17:30:00.000Z */`
- JSON: `"_generatedAt": "2026-05-02T17:30:00.000Z"`

To detect drift between a JSON paste and a CSS paste, both files also carry a `_contentHash` — an FNV-1a 32-bit fingerprint over the canonicalized data (everything except the timestamp and the hash itself). **Same data → same hash, regardless of when it was generated.** Pair them:

- CSS: `/* @figma-loop-content-hash a1b2c3d4 — must match _contentHash in figma_dump.json */`
- JSON: `"_contentHash": "a1b2c3d4"`

The plugin's status line also surfaces it (e.g. `42 variables, 8 styles · #a1b2c3d4`), so a quick glance after each click confirms which snapshot is loaded.

If you click "Copy figma_dump.json", change something in Figma, then click "Copy design_tokens_raw.css", the CSS hash will diverge from the JSON hash and the file diff will surface it. Always paste both blocks in a single commit; on mismatch, regenerate from a single coherent click pair.

The placeholder `figma_dump.json` ships with `_generatedAt` set to `1970-01-01T00:00:00.000Z` so the very first sync is unambiguous.

### Library (remote) variables and dangling bindings

`getLocalVariablesAsync` only sees variables defined in the current file. If a node in this file binds to a variable from a team library (e.g. a `| tech` variable kept in a separate library file), the binding's id appears on the node but the variable definition isn't in the local list — and the JSON would miss it.

To close that gap, the plugin does a second pass:

1. `await figma.loadAllPagesAsync()` (required by the manifest's `documentAccess: "dynamic-page"`).
2. Walks every scene node, harvesting every id touched by `boundVariables.*` (on the node, on each fill / stroke / effect) and every `*StyleId`. Local styles' own `boundVariables` are also harvested so a remote variable reached only through a text or paint style still resolves.
3. For each id the local pass didn't already cover, calls `figma.variables.getVariableByIdAsync` / `figma.getStyleByIdAsync`. Resolved entries are emitted into `variables` / `styles` with `remote: true`. Null returns — meaning the source library deleted the entry after this file bound to it — are recorded in `_unresolved.{variables,styles}`.
4. For every remote variable collection picked up in step 3, joins against `figma.teamLibrary.getAvailableLibraryVariableCollectionsAsync()` (which returns only libraries currently subscribed by this file) and stamps `library: <libraryName>` on the collection. Collections whose source library isn't linked end up with `remote: true` but no `library` — that's the signal for the `unlinked-library-variable` lint warning.

   This call requires `"permissions": ["teamlibrary"]` in the manifest. Without that permission, every `figma.teamLibrary.*` call throws `"teamlibrary" permission not specified in manifest.json` — caught silently in the plugin (with a `console.warn`), leaving every remote collection without a `library` field. Symptom: every linked library in Figma's UI nonetheless shows as unlinked in `figma_dump.json`, and lint surfaces a flood of false `unlinked-library-variable` warnings. The manifest already declares the permission; if the warnings reappear, check it hasn't been edited out.

Emitted shape:

```json
{
  "collections": {
    "global_colors":   { "defaultMode": "default", "modes": ["default"] },
    "tech_palette":    { "defaultMode": "default", "modes": ["default"], "remote": true, "library": "Example Library" },
    "orphan_palette":  { "defaultMode": "default", "modes": ["default"], "remote": true }
  },
  "variables": {
    "VariableID:44:95":  { "figmaName": "brand_primary", "type": "COLOR", "collection": "global_colors", "valuesByMode": { "default": "#e9483d" } },
    "VariableID:99:1":   { "figmaName": "tech_red",      "type": "COLOR", "collection": "tech_palette",  "valuesByMode": { "default": "#ff0000" }, "remote": true },
    "VariableID:101:7":  { "figmaName": "orphan_blue",   "type": "COLOR", "collection": "orphan_palette","valuesByMode": { "default": "#0000ff" }, "remote": true }
  },
  "_unresolved": {
    "variables": ["VariableID:44:9999"],
    "styles":    ["S:deleted_paint"]
  }
}
```

Lint mapping:

- id in `_unresolved` → `unknown-token-binding` emits **Dangling variable / style binding** (severity `error`); fix by rebinding in Figma.
- id missing from JSON entirely → `unknown-token-binding` emits **Unknown variable / style binding** (severity `error`); usually means the plugin's data is stale and the user should re-run the export.
- variable resolves AND its collection is `remote` AND `library` is unset → `unlinked-library-variable` emits a **warning**: the binding works at render time, but the source library isn't subscribed so designers can't reach it from the variable picker. Fix by linking the library in Figma → Libraries…

**Style source files are not retrievable.** The Plugin API offers `getAvailableLibraryVariableCollectionsAsync` for variables but no equivalent for styles, so remote styles get `remote: true` but no `library` field, and the `unlinked-library-variable` rule doesn't fire on them. Truly dangling styles still surface via `_unresolved.styles`.

Cost note: `loadAllPagesAsync` plus the per-id async resolution can take a few seconds on large files. It's a manual step, run on demand, so this is acceptable; it's not run on Figma startup.

### Conventions in the CSS output

- `--base_foo` — base variables (Figma name starts with `base_`); the `base_` infix is preserved as the marker, so `base_sepia` emits as `--base_sepia`.
- `--foo` — semantic variables; aliases resolve to `var(--base_foo)`.
- `<n>px` FLOAT vars whose name ends in `_px` stay px; the rest convert to rem using `base_font_size_base_px` as the divisor.
- **Design-time variables** (Figma name ends with `| tech`) are emitted into their own `:root { … }` block at the bottom of the variables section, preceded by a multi-line comment explaining that they exist to communicate intent to designers and must NOT be referenced from production code. They are still emitted (not dropped) so a leaked binding still resolves to a real value in the browser; the `design-time-variable` lint rule flags any node that points at one.
- `.<paintStyleName>` — single-solid paint styles emitted as classes (Figma's own `getCSSAsync` keeps blend mode + opacity).
- `.<textStyleName>` — text styles emitted as classes carrying full typography (`font-family` resolves via `var(--base_font_main, …)` etc.).
- Effect + grid styles are JSON-only — they don't translate to a single CSS rule cleanly.

### Scope

- **Read-only, except the script slot.** The dump and the panel's tools only read; the script slot writes, behind a checkpoint.
- **No network access.** `manifest.json` declares `allowedDomains: ["none"]`.

## Tests

```bash
npm test          # unit tests — mocked fetch, no network
npm run test:e2e  # live Figma API test — needs the variables below
npm run test:all  # unit + e2e
```

Unit tests never touch the network. The dump-shape tests read `tests/fixtures/figma_dump.json`, and `vitest.config.ts` points `FIGMA_LOOP_TEMP_DIR` at the git-ignored `tmp/`, where the tests write their reports.

The live test needs `FIGMA_LOOP_TOKEN`, `FIGMA_LOOP_LIVE_FILE_KEY`, `FIGMA_LOOP_LIVE_FRAME_ID` (a top-level frame in that file) and `FIGMA_LOOP_LIVE_ICON_ID` (an icon component in it). It skips cleanly when they are not set, so CI without secrets shows it as `skipped` rather than failing.

## Licence

PolyForm Noncommercial 1.0.0 — see LICENSE. Commercial use needs a separate licence from the copyright holder, Jurijs Kovzels.
