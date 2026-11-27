# Backlog

What is planned or left for later in gooder-figma-loop. An item holds only what stays open: a decision, or work not done yet. Each item's first line gives its number, its stage (Inbox, To design, Ready, Building, Built) and the date it was filed; longer context is in its details file. The README's [Known limitations & follow-ups](../README.md#known-limitations--follow-ups) lists smaller gaps in the lint rules.

## Moving changes into Figma

### Push design changes from code to Figma

**#1** · To design · 2026-10-13 · [details](push-design-changes-from-code-to-figma.md)

**As is:** `pull` brings Figma's variables and styles into code, but nothing carries the other way: values decided in code, variables created in code, and designs reworked in the browser reach Figma only by hand.

**Proposal:** a `push` command that generates a script for the plugin's script slot, which saves a checkpoint and writes variable and style changes into Figma; later, recreating designs from the file's existing components, variables and styles ([details](push-design-changes-from-code-to-figma.md)).

**Decide:**

**How is a push specified?**

- [ ] A change list an agent drafts from a token audit and a person approves (recommended)
- [ ] An automatic comparison of the project's CSS with the dump

### A checkpoint and a preview before the plugin's class-layer sync

**#2** · Inbox · 2026-10-15

**As is:** the plugin's **Sync `.foo` with other `.foo`s** restyles every same-named layer in the file in one click, on every page and inside components: it edits component masters, writes overrides on instances that stop those properties following their master, and can replace a layer's variable binding with a fixed value. It saves no checkpoint and does not say beforehand how far it reaches. In one real file, 61 of the 102 `.foo` layers on the design-system page sat inside masters or instances, and one class alone in 7 masters and 14 instances ([class-layer-sync.ts](../plugin/class-layer-sync.ts)).

**Proposal:** give Sync what the panel's Run button has: a label that says beforehand how many layers it will change, on how many pages and how many inside masters and instances; and a checkpoint, "Before: sync `.foo`", saved before it applies anything.

## Working within Figma's limits

### A budget for Figma calls

**#3** · Ready · 2026-11-24 · [details](a-budget-for-figma-calls.md)

**As is:** Figma limits how often its REST API and its MCP server may be called, but a successful response says nothing about how much of the limit is left, so a limit is found only when Figma refuses. After a refusal the client waits its own back-off instead of the time Figma asks for in the `Retry-After` header.

**Proposal:** a ledger of every call in the user's home folder, a budget per tier below Figma's limit, a `usage` command that shows where the user stands, and reading `Retry-After` from the header ([details](a-budget-for-figma-calls.md)).

## Implementing from Figma

### A known-divergence signal in lint and blueprint

**#4** · Inbox · 2026-06-16

**As is:** a project sometimes builds a component differently from its Figma master on purpose, because CSS can do what Figma's model cannot. An agent re-syncing that component from Figma (`plan` → `lint` → `blueprint`) sees the code not matching the master and may "fix" it back, undoing the choice; nothing in the toolchain knows the difference is deliberate.

**Proposal:** a marker a project puts beside such code (a comment of an agreed shape, such as `DIVERGENCE FROM FIGMA:`), which `lint` and `blueprint` report as "known divergence here, do not reconcile" when a node maps to a component that carries it.
