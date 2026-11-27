# Push design changes from code to Figma

[**#1**](backlog.md#push-design-changes-from-code-to-figma) · To design · 2026-10-13

## What is pushed

1. **Variables and styles.** Values decided in code (a changed value, a line height, a renamed variable) and variables created in code. This is `pull` run backwards, and `pull` afterwards confirms that Figma now matches. How a push is specified is still open ([below](#how-a-push-is-specified)).
2. **Designs reworked in the browser.** Recreated in Figma from the file's existing components, variables and styles, so a designer can keep working on them. Figma's `generate_figma_design` is ruled out: it captures a page as flat layers, with no components and no variable bindings. Recreating a design means running the [layer-naming conventions](../docs/conventions.md) backwards: a CSS class becomes a `.foo` layer, a prop a `{foo}` layer.

## The route: the plugin's script slot

Every push goes through the plugin, because every push starts with a named checkpoint and `use_figma` cannot save one: it rejects `figma.saveVersionHistoryAsync` as "not a supported API" (tested 2026-10-14). A test script in the plugin's slot saved a checkpoint, then created, changed, renamed and removed a variable collection, a variable and a text style, and left the file as it was. `use_figma` stays for reading: `pull`, and checking a push's result.

How an agent writes the script, hands it over and checks the result (the checkpoint first, masters left alone by default) is in the README's [Script slot](../README.md#script-slot-figma-execution) section. What `push` adds on top is generating that script from a description of the change, instead of an agent writing it by hand each time.

Figma stores some numbers with less precision than they were set: a line height set to 140% reads back as 139.9999976%. The check after a push compares with a small tolerance.

## How a push is specified

The open question is who decides what changes in Figma:

- **A change list** (recommended): the intended changes, written out, such as `update-variable content_width 700`, `rename-variable accent_op20 → accent_op10`, `update-text-style h1 lineHeight 140%`. An agent drafts it from a token audit, a person approves it, and `push` checks each line against the dump before generating the script.
- **Automatic comparison**: `push` compares the project's CSS with the dump and pushes every disagreement. It goes wrong where the CSS differs on purpose (a font family the CSS overrides), where rem values rounded in CSS convert back inexactly, where a rename looks like a removal plus an addition (which unbinds every layer using the variable), and where one CSS variable stands for several text styles. It is useful for finding candidates for the list, not for deciding.
