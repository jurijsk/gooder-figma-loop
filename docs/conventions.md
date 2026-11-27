# Figma layer-naming conventions

gooder-figma-loop's `lint` and `plan` commands read **layer, component, variable and style names** in a Figma file as signals about how the design should become code. This page lists those signals as numbered rules. The numbers are stable: comments in the source refer to them ("Rule 1").

The examples assume a Vue app laid out like a Nuxt 4 project (`app/components/`, `public/css/main.css`, `app/assets/icons/`). `plan` looks in those places by default; see [Where `plan` looks](#where-plan-looks) to point it elsewhere.

Run the tools like this:

```sh
npx gooder-figma-loop plan --stdout <figma-url-or-node-id>   # what to build, and what already exists
npx gooder-figma-loop lint --stdout <figma-url-or-node-id>   # what to fix in Figma first
```

`plan` walks the subtree and lists every component, `.foo` class and `{foo}` placeholder the rules below imply, checks each against the code, and links each item back to its Figma node. See the [README](../README.md) for the full command reference.

## Where `plan` looks

| What              | Default                              | Override                       |
| ----------------- | ------------------------------------ | ------------------------------ |
| Vue components    | `<project-root>/app/components/`     | `plan --components-dir <path>` |
| Global stylesheet | `<project-root>/public/css/main.css` | `plan --global-css <path>`     |
| Icons             | `<project-root>/app/assets/icons/`   | none                           |

`<project-root>` is the nearest directory above the current one that contains both `app/` and `public/`. When none is found within a few levels, the current directory is used.

## COMPONENT_SET — the component identity, but its frame is scaffolding

A `COMPONENT_SET` is the canonical Figma component for translation: its **name** is the Vue component's name (`MarkerHeader` → `MarkerHeader.vue`, per Rule 0), and each child `COMPONENT` is a **variant** of it, typically mapped to a `variant`, `view` or `size` prop. The set and its children together describe one Vue component and the states it supports.

The set's own **frame** is not part of the translation. That is the dashed purple outline Figma draws around the variants in the editor, its frame-level strokes, fills, layout and bound variables, and any Figma defaults that live there (a `#9747FF` stroke, a design-time variable binding). It is scaffolding for the designer; the variants stack inside it for reference, not for layout.

What follows for the tools:

- **`lint`** walks into a `COMPONENT_SET` but does not run rules on the set node itself. `unbound-fill`, `unbound-stroke`, `design-time-variable` and `unknown-token-binding` fire only on its descendant variants. The carve-out is in the unified walker in [`src/lint.ts`](../src/lint.ts) (search for `node.type === 'COMPONENT_SET'`). The set's name and description are still available to helpers such as `isDesignTimeInstance` and `parseRuleSuppressions` through `ctx.componentSets`.
- **Screenshots** must target an individual `COMPONENT` (a variant), never the set. The set's render includes the scaffolding outline and stacks every variant vertically, which buries the per-variant visual. Take the variant ids from the `components` map in `blueprint` output.
- **`blueprint` and `plan`** take the set name as the component identity (it becomes `<PascalCase>.vue`) but do not report the set frame's visual properties as translation tasks. The variant `COMPONENT`s carry the real visuals.

A new lint rule that has a reason to read set-level metadata (a description tag, for example) should look the set up through `ctx.componentSets` rather than rely on the walker visiting the set node.

## Rule 0 — Component name case decides SFC vs. reuse

**What.** The first character of a Figma component (or component-set) name decides whether it becomes a Vue single-file component (SFC) or reuses an existing one.

- **Starts with an uppercase ASCII letter (PascalCase)** — `Button`, `ViewHeader`, `OrderSummaryPanel`. The component maps to an SFC at `app/components/<PascalCase>.vue`. The designer is committing to a real, file-backed component.
- **Starts with anything else (a lowercase letter)** — `arrow-symbol`, `chevron-right`, `pill-filled`. The component is **not** an SFC. It reuses an existing component, often an icon component for glyphs and sometimes a generic primitive. No file under `app/components/` is created.
- **Starts with `.`** — a global CSS class, handled by Rule 1. The component-sets rule skips these.

**Optional `[vue:X]` description marker.** A lowercase-named component can carry an explicit reuse hint in its description: `[vue:Icon]`, `[vue:ButtonGroup]`, and so on. It tells the implementer, and `plan`, which existing component to render in its place. Without it, `plan` lists a "pick a reuse target" to-do; with it, the choice is recorded in Figma and cannot drift.

**Where / How.** Run `npx gooder-figma-loop plan <node-id>`. The Components section has two kinds of row. PascalCase rows show `<Name>.vue` with status `present` or `missing`. Lowercase rows show "Reuse existing for `name`", with the hint when there is one and a prompt to add `[vue:X]` when there is not. A lowercase name that matches an SVG under `app/assets/icons/` is reported as "present as icon", the unambiguous reuse target.

**Why.** If every Figma component became an SFC, the file count would explode and decisions the designer never meant to make would be locked in. The case of the first letter is a deliberate signal: PascalCase means "this earns its own file", lowercase means "this is a reusable building block, don't fork it". Without the rule, a Figma master with three siblings turns into three near-identical SFCs, each a thin wrapper over an icon component, and the design system slowly fills with dead files.

**Example.** The Figma file has `chevron-right` and `chevron-down`, both lowercase, as separate components for the designer's convenience. The Vue side renders both through one icon component (`<Icon name="chevron-right" />`, `<Icon name="chevron-down" />`); there is no `ChevronRight.vue` or `ChevronDown.vue`. `FilterGroup` (PascalCase) is a real SFC at `app/components/FilterGroup.vue` that uses those icons.

## Rule 1 — `.foo` → global CSS class

**What.** A Figma layer whose name starts with `.` carries a DOM class. Every visual property declared on that layer (fills, borders, padding, shadows and so on) belongs in a **global CSS class** of the same name, not in a Vue `<style scoped>` block of the component that uses it.

**Where the class is authored.**

1. If the page has a dedicated stylesheet linked, put the class there.
2. Otherwise put it in the project's global stylesheet. By default that is `public/css/main.css`; `plan --global-css <path>` points `plan` at another file.

The Vue component only writes `class="foo"` on the element. The styles live once, in a global place, and are shared.

**Why.** `.foo` class names are a DOM contract the designer sets and several pages share. Scoping a class inside one component loses the sharing: a `<style scoped>` block in one page component that defines `.main` cannot be reused by a sibling page that also wants `.main`. The period is a deliberate signal from the designer: "this is a CSS-level concept, not a per-component detail."

**Example.** A page frame contains nested frames named `.sidebar`, `.main`, `.aside` and `.article`. Their fills, borders and padding are written once in `main.css`. The page component writes `class="sidebar"`, `class="main"` and `class="aside"` on the matching panels. `.article` is the exception: it maps to the `<article>` element, so `article {}` in the CSS reaches it directly. The `.` still signals "CSS-level concept"; here the concept is a semantic element.

**Snake_case enforcement.** `.foo-bar` is treated as a typo of `.foo_bar`. `blueprint` and `plan` rewrite the layer name on the way into their output (one stderr line per fix, plus a summary in the plan report). The `kebab-named-global-class` lint rule warns about the same shape so the Figma source gets cleaned up: the rewrite keeps the code side clean while lint nudges the designer to rename in Figma. The same convention applies to **variable** names, through the `kebab-named-variable` lint rule and the plugin's status line.

## Rule 2 — `{foo}` → bindable property

**What.** A Figma layer whose name is wrapped in `{…}` is a **dynamic placeholder**, not a fixed value. The text (or icon, or image) Figma draws is an illustration. The Vue code must **bind a real value** and never hard-code what Figma happens to show.

**Naming.** The name inside the braces becomes the prop or binding name. Keep the Figma snake_case as written. It matches snake_case CSS naming and survives template attribute syntax.

**Where / How.** `plan` lists one `bindable-properties` to-do per unique `{foo}` id. It does not search templates to check whether the binding is already wired, so each is always listed.

**Why.** A placeholder is the designer saying "this value comes from data". Hard-coding the sample they picked (a demo name, a placeholder avatar) is a common source of visual regressions once real data arrives.

**Example.** Inside a `page-header` component, a TEXT layer named `{customer_name}` shows "Jane Example" in Figma. In Vue it is bound from data (`{{ customerName }}`, resolved from the record being shown), never the literal "Jane Example".

## Rule 3 — `[replace]` variable / style name → master placeholder, instance must override

**What.** A Figma variable, or a paint, text, effect or grid style, whose source name begins with `[replace]` (alone, or with a tail such as `[replace] icon-fill`, `[replace] padding`, `[replace] label`) is the master designer's loud "commit this" placeholder. It is a real shipped variable: the master Vue component uses it like any `var(--…)`. But every concrete usage of the master **must override** the binding with a real value.

This applies to **any bindable property**, not only colors: corner radius, opacity, min and max sizes, padding, item spacing, text content (`characters`), shadow color and so on. If Figma lets you bind a variable to it, that variable can be marked `[replace]`.

The two cases differ on purpose:

- **On master ink** (a layer directly inside a `COMPONENT` or `COMPONENT_SET`, not nested inside an `INSTANCE`) the rule is silent. The placeholder is the master's signal to its consumers.
- **On a concrete usage** (an `INSTANCE`, top-level or nested inside another master) the rule reports `replace-not-overridden` as an error. The consumer chose to use the component here and must commit a real value.

The walker decides "concrete usage" like this: the chain from the current node up to the nearest `COMPONENT` or `COMPONENT_SET` crosses an `INSTANCE`. The same vector inside a button master is silent. But if the button master contains an icon `INSTANCE` whose `[replace]` binding flows through, the icon instance's binding fires: the button designer must commit a concrete icon there, or mark the area `[tbd]` (Rule 5) to defer the decision.

**Difference from `| tech` (Rule 6).** `| tech` (a suffix) means "design-time only: must not ship anywhere, master or instance". `[replace]` (a prefix) means "must ship on the master, must not ship un-overridden on instances". They are different problems with different rules. A name that carries both (`[replace] | tech`) follows the design-time rule, and `replace-not-overridden` stays silent for it so messages are not doubled.

**Where / How.** Run `npx gooder-figma-loop lint <node-id>`. `replace-not-overridden` fires once per leaked usage, with a deep link to the node. To fix it in Figma, rebind the instance's property (fill, stroke, text style and so on) to a real shipped variable or style. In code, the master component uses the placeholder variable (for example `<Icon color="var(--replace)" />`, with whatever name the snake-cased variable has), and every caller passes an explicit color through a prop, a CSS variable or a class.

**Why.** A "must override" contract needs to be a first-class signal. Without one the designer has two options. Either bind master properties to real tokens that ship as they are, so every instance silently inherits whatever the master picked, even when the master never meant to choose. Or leave master properties unbound, which `unbound-fill` and `unbound-stroke` report as errors and so breaks the master itself. `[replace]` is the third option: a real shipped variable that visibly shouts "replace me" in the design preview, and that lint catches when the override does not happen.

**Examples.**

- **Color.** An icon master has `fills[0].boundVariables.color = [replace]`. It renders magenta in Figma, loud on purpose. A button master uses an icon instance, and the button designer rebinds the icon's fill to `--ui_control_text` at the call site, which satisfies `replace-not-overridden`. If the fill stays on `[replace]`, lint reports it.
- **Sizing.** A `card` master has `boundVariables.minHeight = [replace] card-height` (default 8, clearly wrong). Every page that uses the card commits a real height. A page that forgets to override fires `replace-not-overridden`.
- **Text content.** A `chip` master has `boundVariables.characters = [replace] label` (default "REPLACE-ME"). Every chip instance binds a real label, and one that does not stays loud and is reported.

## Rule 4 — `[ignore]` layer names → `<Placeholder figma-src="…"/>`

**What.** A layer named `[ignore]` (alone) or with the `[ignore] <description>` prefix is a deliberate black box: the designer chose not to translate its contents. The parent Vue component renders a single `<Placeholder figma-src="…"/>` pointing at the layer's Figma deep link, and the subtree is **left out of `plan`'s enumeration and of every lint rule**.

**Where / How.** The `figma-src` value is the deep link to the marker layer (for example `https://www.figma.com/design/<key>/?node-id=820-4471`). The width and height come from the frame's bounding box and are applied as inline CSS or a class on the placeholder. Run `npx gooder-figma-loop plan <node-id>`: its `placeholder-regions` section lists every `[ignore]` layer with the URL ready to paste.

**Why.** Some parts of a design cannot sensibly be translated: complex charts, embedded third-party content, regions another tool generated. Forcing a translation produces broken Vue or throwaway work. The marker lets the designer say "skip this" cleanly, so the rest of the page stays implementable, while the visible `<Placeholder/>` keeps the untranslated region noticeable in review.

**Example.** A frame named `[ignore] charts panel` holds 200 nested layers exported from a charting tool. The Vue caller writes `<Placeholder figma-src="https://www.figma.com/design/<key>/?node-id=820-4471" />`. The chart panel shows up as an obvious placeholder, the rest of the page can be built, and the Figma link makes the source easy to find again.

## Rule 5 — `[tbd]` layer names → lint-only design-gap signal

**What.** A layer named `[tbd]` (alone) or with the `[tbd] <description>` prefix marks a design gap: the designer has not decided what goes there yet. **`[tbd]` is a lint-only signal.** Planners and implementers walk through `[tbd]` subtrees as if the marker were not there. Translate the contents like any other frame; the component, class and property enumeration in `npx gooder-figma-loop plan` includes them, and `plan` does not list `[tbd]` regions as `<Placeholder/>` to-dos.

`lint` treats `[tbd]` differently. When it meets the marker it reports exactly one `pending-design-gap` warning and **suppresses every other lint rule on the marker and its subtree**, so work in progress does not produce noise about unbound fills or missing token bindings.

**Why it is separate from `[ignore]`.** The two markers record different intents:

- "I am choosing not to translate this" is `[ignore]`, a black box on the code side.
- "I owe a decision here" is `[tbd]`, a to-do for the designer. The contents may already be a perfectly translatable design; the marker is a flag for the next design review.

Treating `[tbd]` as a `<Placeholder/>` would be wrong. It would force implementers to delete working translations whenever a designer wants to flag an area as "still under review", and it would give the team no way to surface "the designer still has to override that `[replace]` fill" without throwing away the surrounding implementation. With the split, `[ignore]` is a code decision, and `[tbd]` is a designer's note that lint shows and code ignores.

**Where / How.** Designers add or remove the `[tbd]` prefix in Figma. Implementers do nothing in code: the subtree is translated normally on the next pass. The lint output has one `pending-design-gap` warning per marker, with a deep link to the Figma node. While `[tbd]` is set, the findings inside the subtree stay quiet; once it is removed, all other rules fire there again.

**Example.** A designer flags `action` (a frame inside a master) as `[tbd] action`. Three buttons inside have icons whose fills are not all overridden yet. Lint shows one `pending-design-gap` warning for the marker, and the other rules (`replace-not-overridden`, for one) stay silent in the subtree until the designer finishes the unfinished parts and removes `[tbd]`, or settles on a different design. The Vue side keeps rendering the three buttons as before. Adding or removing `[tbd]` needs no code change.

## Rule 6 — `| tech` variable / style name → design-time only, must NOT ship

**What.** A Figma variable, or a paint, text, effect or grid style, whose source name **ends with** `| tech` (for example `magenta | tech`, `grid-overlay | tech`, `dev-spacing | tech`) is a design-time scaffold. Designers use it in Figma to highlight regions, debug layout or annotate intent. It must **never** appear in shipped code: no CSS variable, no Vue prop and no exported asset should carry a `| tech` value at runtime.

**Difference from `[replace]` (Rule 3).** `[replace]` (a prefix) ships on the master, and lint catches instances that do not override it. `| tech` (a suffix) ships nowhere, master or instance. A name that carries both (`[replace] | tech`) follows this rule: `replace-not-overridden` stays silent for it, so the design-time-only signal is not doubled by an "override me" complaint.

**Where / How.** `npx gooder-figma-loop lint <node-id>` flags any node whose resolved fill, stroke, text, effect or variable resolves to a `| tech`-suffixed source (`design-time-style` for styles, `design-time-variable` for variables). Fix it in Figma by rebinding to a real shipped variable or style. `export-svg --transform` refuses `| tech` colors as well (see Rule 12).

**Why.** Designers need debugging aids inside Figma, such as overlay grids, region tints and callout swatches, that have no place in production. Without a suffix that marks them as design-time, every code-generation pass risks turning them into real tokens. The suffix gives the tooling a hard signal to filter on, and gives reviewers a recognizable name when something does leak.

**Example.** A designer uses a `magenta | tech` paint style to outline a region still being worked out. It is loud and obvious in Figma, and it is tagged with the suffix in `figma_dump.json`. If a node accidentally binds a real fill to `magenta | tech`, lint reports it with a deep link, and the fix is to rebind in Figma.

## Rule 7 — `[placeholder]` in a component description → empty Vue SFC shell

**What.** A Figma component (or component-set) whose **description** contains `[placeholder]` should exist in code as an empty Vue SFC: same place and same dimensions as in Figma, no internal implementation. Create `Foo.vue`, give it the right outer class so it takes the correct slot in its parent's auto-layout, and stop. No fills, no nested layout, no slot defaults.

**Difference from Rule 4.** Rule 4 (`[ignore]` layer) means *do not create an SFC at all*; drop a `<Placeholder/>` in the caller. Rule 7 (`[placeholder]` description) means *create the SFC, just empty*. `[ignore]` is for one-off regions in a specific page. `[placeholder]` is for reusable components whose visuals are not designed yet but whose footprint matters for layout.

**Where / How.** `npx gooder-figma-loop plan` annotates the affected component-set rows with "create as empty shell, no internal implementation", and does not list the component's inner classes or props. Inside the SFC, an outer `<div class="foo" />` takes its size from the parent's auto-layout (see Rule 8). No `<slot>`: the shell does not accept content yet either. `lint` skips the instance subtree entirely.

**Why.** Designers often rough out a layout with components that will be designed later (a `Sidebar` that is a plain grey rectangle for now). Translating its current visuals would mean redoing the work. Skipping it would break the parent's layout. The empty shell keeps the layout and makes the unfinished state explicit.

## Rule 8 — Vertical auto-layout children: fill horizontally, hug vertically

**What.** Inside a **vertical** auto-layout parent, a non-floating child should size as `horizontal: FILL`, `vertical: HUG` in Figma. In Vue and CSS that becomes `width: 100%` (or `flex: 1 1 auto` along the cross axis) and natural content height, with no fixed height.

**Scope: vertical flows only.** Horizontal auto-layout parents (toolbars, button groups, rows of an icon and a label) are not covered. Sibling sizing along a horizontal axis depends on the role of each child (icon, text, flexible filler), so no single answer can be enforced there. `auto-layout-child-sizing` only reports violations on vertical parents.

**Where / How.** This is the default layout for vertical stacks, which makes columns of variable-height rows the dominant pattern. `npx gooder-figma-loop lint` includes the `auto-layout-child-sizing` rule. Floating children (Figma's `layoutPositioning: ABSOLUTE`) are exempt: they are positioned by hand and opt out of auto-layout flow.

**Per-component opt-out.** When a component deliberately has its own sizing in consumer layouts (a chip that is always fixed-width, whatever column it lands in), add `[-auto-layout-child-sizing:<component-or-set-name>]` to the description of the component master or set. The lint rule then skips every `INSTANCE` whose master (or master's set) name matches the tag. The mechanism is generic: any rule id can be opted out the same way with `[-<rule-id>:<name>]`.

**Why.** Reports and document-style UIs are vertical stacks of rows of arbitrary height. If each row handles its own width, the layout becomes brittle as content changes: a `FIXED`-width row that was right at one viewport breaks at the next. Fill and hug make rows respond naturally and let content decide height. Horizontal flows are left out because "fill horizontally" there would push every sibling aside, which is almost always wrong.

**Example.** In a page whose `.main` column holds rows such as `view-header`, `.article` and `.aside`, each row is `H:FILL V:HUG` in Figma. That becomes `.main > * { width: 100%; }` (or an equivalent per-row class). When the article body grows from one paragraph to ten, the column grows, and nothing else changes.

## Rule 9 — Respect Figma slot defaults; don't re-pass them in Vue

**What.** A Figma component instance inherits the master's nested content unless the designer overrides it. When the designer has not overridden a nested instance, the Vue caller should **not** pass that content again. Vue's `<slot>` default does the same job as Figma's component default.

**Where / How.** Write the Vue component with `<slot>…default content…</slot>` that mirrors the Figma master. In the **caller**, pass slot content only where Figma shows an override at that instance. `npx gooder-figma-loop plan <node-id>` has a **Component instances (slot defaults vs. overrides)** section that sorts every top-level instance into *master-defaults* (no children at the call site) or *has-overrides* (pass the overridden children as slot content).

```vue
<!-- ViewHeader.vue (the master) -->
<template>
  <header class="view_header">
    <ViewEscape :label="escapeLabel ?? 'Back'" @escape="emit('escape')" />
    <div class="title view_title">{{ title }}</div>
    <div class="actions">
      <slot>
        <Button label="Toggle" icon-only size="medium" @click="emit('toggle')">
          <Icon name="panel-left" size="20" />
        </Button>
      </slot>
    </div>
  </header>
</template>

<!-- Caller: the Figma instance has no override -->
<ViewHeader title="Library" escape-label="Back to list" @toggle="toggleSidebar" />

<!-- Caller: the Figma instance HAS overridden the slot
     (here a collapsed-sidebar state swaps the default
     panel-left button for a panel-right one) -->
<ViewHeader :title="sidebarTitle" :escape-label="sidebarEscapeLabel">
  <Button label="Expand sidebar" icon-only size="medium" @click="toggleSidebar">
    <Icon name="panel-right" size="20" />
  </Button>
</ViewHeader>
```

**Why.** Passing the default again in every caller defeats the point of the slot: if the default changes in `ViewHeader.vue`, those callers do not pick it up. It is also noise in the template, because a reader cannot tell which children are real overrides and which are copies of the default. Mirroring Figma's behavior (defaults are inherited unless overridden) keeps Vue and Figma in step.

**Anti-pattern.** Passing the master's default content again at a call site that does not override it, such as `<ViewHeader>…default Button copy…</ViewHeader>` when the Figma instance has no slot override.

**Legitimate overrides.** A second `<ViewHeader>` that does pass children is not always a violation. The collapsed-sidebar state above swaps the `panel-left` default for a `panel-right` button. That is a real override, driven by Vue state instead of a Figma instance, and Rule 9 does not apply to it.

## Rule 10 — `[design-time]` description → CSS pseudo-classes, NOT a Vue component

**What.** Some Figma components exist only to document interaction states for the designer and implementer: a component named `:state`, for example, whose variants are `hover`, `active`, `selected` and so on. These components are tagged `[design-time]` in their **description**. They must **not** become Vue SFCs. The states they document become CSS pseudo-classes (`:hover`, `:active`, `&.selected`, …) on the parent component that uses them.

**Difference from Rules 4, 5 and 7.** All four mean "don't translate this directly", but the action differs:

- `[ignore]` / `[tbd]` (layer name): drop `<Placeholder figma-src="…"/>` in the caller. No SFC, no styles. (`[ignore]` is silent in lint; `[tbd]` warns once per marker.)
- `[placeholder]` (component description): create an empty SFC shell that takes the right place. No internal markup, no styles.
- `[design-time]` (component description): create *no* code for the design-time component itself. It means "the parent component should support these CSS states". Translate it into pseudo-class selectors (or modifier classes for states that are not pseudo-classes, such as `selected`) on the *parent's* CSS rule.

**Where / How.** `npx gooder-figma-loop plan` lists `[design-time]` components under a separate `design-time-states` section instead of `component-sets`, so they do not show up as missing SFCs. The implementer reads each row, looks at the variants the design-time component documents in Figma, and adds matching CSS to the parent's class. For `:hover`, `:active` and `:focus` use real pseudo-classes. For application states such as `selected` and `expanded` use modifier classes (`&.selected`, `&[aria-expanded="true"]`, …) driven by the parent's reactive state. `lint` skips the subtree entirely.

**Why.** Treating these as real Vue components would multiply the component count for no functional reason: the variants exist to *show* states, not to *be* states. CSS already has a first-class mechanism for state styling, and a design-time component in Figma is documentation layered over it. The translation should go straight to CSS.

**Example.** A `[design-time]` component named `:state` shows how `Button` looks across hover, active, selected and disabled. In Vue there is no `:state` SFC. The global stylesheet (or `Button.vue`'s scoped style, if the rules are not shared) holds `.button:hover { … }`, `.button:active { … }` and `.button.selected { … }`, with the color, border and background changes the Figma component documents.

## Rule 11 — No phantom-remote components (`remote: true` wrapping a local component)

**What.** When a component's name in the Figma library has been swapped or replaced over time (published, renamed, then a new "real" version published), the file can end up with a "phantom" component. The REST API marks it `remote: true`, but in the Figma UI, *Go to instance* lands on a different *local* component. It looks right, because the phantom delegates to the local master, but the design system now has two addresses for one thing. That confuses designers and makes code generation ambiguous.

**How to spot it.** Run `npx gooder-figma-loop lint <node-id>`. The `remote-phantom-component` rule checks every `remote: true` instance against the file's local component tree. A finding reads like this:

> instance points at `panelCollapse` (`87:3165`), marked `remote: true`, but its child id `87:3143` matches a node inside the local component `panel-left` (`87:3142`).

That means `panelCollapse` is a phantom: its rendered content lives inside `panel-left`. Confirm it in Figma by selecting the instance and clicking **Go to instance**. If that lands on the local component, the wrapper is a phantom.

**How to fix it in Figma.**

1. **Best:** swap the phantom for the local component. Select the instance, open the right-hand panel, and use the component-swap dropdown to point it at the local master (here `panelCollapse` → `panel-left`). Do this for every instance.
2. **If the phantom is widely used:** keep the wrapper name but re-anchor it to a local master (right-click → *Restore main component* when available), so the API stops reporting `remote: true` and there is one source of truth.
3. **Don't:** leave it as it is. The next implementer will hit the same confusion, and code generation will spend effort reconciling two names for one glyph.

**Why.** The identity of a symbol matters for translation. If 30 places use `panelCollapse` and 5 use `panel-left`, and both render the same SVG, the code ends up with duplicate icon files (one per name) or an arbitrary choice between them. Catching the phantom in Figma keeps the design system one-to-one with the code.

**Example.** `panelCollapse` (`87:3165`) is a phantom for `panel-left` (`87:3142`). Lint finds it on the page frame; the fix is to swap its usages to `panel-left` or to republish `panelCollapse` as a real local component. The same applies to a `chevron-down` (`84:29731`) that wraps another `chevron-down` (`84:29101`).

## Rule 12 — Icon export uses `--transform auto`, never `--transform off`

**What.** Every Figma icon master is defined with the `[replace]` paint style, magenta `#ED21FF`. That magenta is a **designer-side signal** ("no real fill picked yet") and must not reach runtime CSS. Export icons with `npx gooder-figma-loop export-svg … --transform auto`. Do not use `--transform off` for icons.

**Where / How.** `--transform auto` rewrites monotone colors to `currentColor` and strips fixed dimensions, so the icon takes whatever `color` the consuming element sets. For example:

```sh
npx gooder-figma-loop export-svg --file <fileKey> --ids <node-id> --out app/assets/icons --transform auto
```

At the consumer, carry Figma's `boundVariables.fills` overrides over into the CSS `color` of the icon's wrapper: `color: var(--ui_decoration)`, `color: var(--ui_control_text)` and so on. **An icon whose `[replace]` fill was never overridden should show the loud magenta in the browser too.** To get that, write `color: var(--replace)`, where the project's `--replace` token mirrors the Figma `[replace]` paint style (`#ed21ff`). The magenta tells the designer in Figma and the developer in the browser that a design gap remains, so making it visible in the running app is part of the workflow. Lint reports the gap too, but the visible color is the primary signal. Inside `[tbd]` subtrees lint is silent (Rule 5), so there the browser-visible magenta is the only signal.

**Why.** Loud signaling is for designers in Figma. In the SVG file an icon's purpose comes from its shape and its surroundings, not from a hex value. Keeping the magenta literally (which is what `--transform off` does) writes a temporary designer-only marker into runtime CSS, and cuts it off from the `[replace]` and lint workflow that is meant to surface design gaps.

**Caveat.** `| tech` (Rule 6) is different: those bindings really must not ship. The default `rejectStrategy: 'warn'` in `transform-svg.ts` handles them by substituting `currentColor` and logging a warning. Set `rejectStrategy: 'throw'` (library use) for a hard gate.

## Rule 13 — "Figma is the source of truth" means visual fidelity, not just structure

**What.** When someone says "I updated X in Figma", treat it as: fetch the master again and bring the Vue component in line with it **visually**, not only by renaming layers and classes. Reconcile padding, gaps, fills, strokes, border radius, shadows, paint styles and text styles.

**Where / How.**

1. After `npx gooder-figma-loop blueprint --ids <id>`, read the master's `fills`, `strokes`, `effects`, `cornerRadius`, `paddingLeft|Right|Top|Bottom`, `itemSpacing` and `layoutMode`, plus the `styles` map (paint and text style references). Anything in the component that does not trace back to one of those is suspect. Anything in the master that is missing from the component is a gap.
2. **Always capture and compare images, not only text diffs.** Render the component in a browser and save a screenshot of the element (for example with Playwright, or any script that screenshots a CSS selector), and export a screenshot of the matching Figma master (a variant, never the set; see the COMPONENT_SET section). Open both images and iterate until they match. If you have a Figma MCP server, its screenshot tool can fetch the Figma side; otherwise use Figma's own export.
3. **Don't keep old CSS just because it was there.** If the global stylesheet has a rule for a `.foo` layer that was retired in Figma, remove it. If a scoped style adds a border, shadow or radius that the Figma master does not have, remove that too.
4. **Padding, gap and spacing use the exact CSS variable the Figma binding resolves to, not a same-value alias.** Several tokens often share one number (`--panel_outline` and `--tree_indent` may both be 16px). The Figma master picks one of them; use that one. Look up the bound `VariableID` in `figma_dump.json` and derive the CSS reference with `toCssVar(v)` (returns `--<name>`, keeping `base_` in the name for base tokens) or `cssIdentifierOf(v)` (which also handles `class_`-prefixed variables; they become `.<name>` global classes). Both are in [`src/naming.ts`](../src/naming.ts). Use a literal pixel value only when the property is not bound in Figma at all.
5. Text styles (such as `ui_control_label`, `view_title`, `body_text`), paint styles and `class_*` Figma variables (such as `class_surface` → `.surface`) are exposed as **global utility classes**. Put them on the element (`class="surface"`, `class="view_title"`) instead of working out the typography or background again in scoped CSS.

**Why.** Carrying old visuals over "because they were already there" creates silent drift between code and design. A walk over text properties misses layout, typography and spacing drift, and an image comparison catches it. Same-value, different-name aliases are bugs waiting to happen: the day the Figma binding resolves differently, the rendered component follows Figma, and using the right token name makes the component follow too.

## Rule 14 — Text-node spacing rides on a wrapping frame; don't translate the frame as a `<div>`

**What.** Figma `TEXT` nodes cannot carry padding, margin, item spacing or any spacing variable directly. Those controls exist only on `FRAME` and `COMPONENT` nodes. To attach a `paddingBottom` (or any other spacing binding) to a text element, the designer wraps the text in a `FRAME` named after the HTML tag the text stands for and binds the spacing on the frame. That produces patterns such as `FRAME "p" > TEXT ".body_text"`, `FRAME "h2" > TEXT "#text"` and, for lists, `FRAME "ul" > FRAME "li" > TEXT`.

**Where / How.** When translating, read the frame's `paddingBottom`, `paddingTop`, `paddingLeft`, `paddingRight` and `itemSpacing` as the margin or padding of the HTML tag, and write a type-selector rule directly (`article p { margin-block-end: var(--paragraph_spacing); }`). **Do not** add a wrapper `<div>` to the Vue or HTML output for the Figma frame. The frame is scaffolding for Figma's text model, not structure. Rule 8 still applies to the frame: it has to be sized FILL and HUG inside its vertical-flow parent, but that does not change the decision to skip it in code.

**Why.** Without the wrapping frame, designers could not bind `--paragraph_spacing` (or any spacing token) to a prose element, because the spacing has to live on a frame to be reachable from Figma's variable panel. The wrapping frame is Figma's only way to attach those tokens. Treating each frame as a real DOM wrapper would add a pointless `<div>` per prose tag and make what Figma shows differ from what the prose components render.

**Example.** In the prose section of a page, every `<p>` text is wrapped in a `FRAME` named `p` with `paddingBottom` bound to `--paragraph_spacing`, and every heading text is wrapped in a `FRAME` named after its tag (`h2`, `h3`, …) with a literal `paddingBottom`. The project's reading stylesheet turns these into type-selector rules under the `<article>` element, not into wrapping divs.

**Applies to.** All prose tags whose text needs spacing tokens: `h1`–`h6`, `p`, and (when designed in Figma) `li`, `blockquote`, `figcaption`, `dt` and `dd`. Inline text inside paragraphs (`strong`, `em`, `code`, `a`) is the inverse case: it usually stays a bare TEXT span, because inline elements need no block-level spacing, and the lint walker does not fire `auto-layout-child-sizing` on them.

## Adding a rule

A new rule is appended below the last one, numbered next, in the same shape: one heading, then **What**, **Where / How**, **Why** and at least one concrete example. Keep each rule self-contained and short, since an agent reads this page top to bottom at the start of every Figma-to-Vue task, and each rule has to earn its place. When a rule is implemented in code, refer to it by number in the code comment, and add the lint or plan rule id here.
