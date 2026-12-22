# 0053 Building blocks for assistants

Status: accepted, 2026-12-06 (partly built: the package and Approach, used in the workspace; the package's rules and their lint, 2026-11-10; the components from #403 to #413, 2026-11-11; a playground, the Frontend tab of the portal's Prøveområdet, 2026-11-23; the workspace retired, the hosted assistant (ADR 0061) draws a published service with them through `@genai/ui-assembly`, 2026-11-26; the builder preview's try mode draws the assembly, 2026-12-06). Proposed 2026-11-02

Not built yet: notes, and the real components in the builder preview's setup mode, which still draws a sketch; its try mode frames the hosted assistant, which draws the real assembly (`apps/portal/src/screens/services/blocks/TryView.tsx`, ADR 0092). Projects are built ([#1188](https://github.com/digdir/genki/issues/1188)): the Prosjekter block in `packages/ui-blocks/src/projects`, whose «Egne dokumenter» the hosted assistant shows only where the service's interface says `projectDocuments`, that is where `uploads.projectDocuments` is on (left out, it follows `uploads.kept`) and the technique searches. A service owner turns them on with «Dokumenter i prosjekter», and a person's «Dine dokumenter» with «Brukernes egne dokumenter», both under Avansert, Samtale on the service page ([#1374](https://github.com/digdir/genki/issues/1374)).

Decided in their own records: how an answer's footnotes cite excerpts (ADR 0052); and the layout format and the package that fetches, `@genai/ui-assembly` (ADR 0054).

## Decision

The components an assistant is made from (chat, threads, approach, sources, filter and the rest) are React components in one shared package, `@genai/ui-blocks`, in this repository. They are what a person sees and uses, not the reusable definition parts that ADR 0050 calls building blocks.

- **One component, every place.** The hosted assistant draws a published service with them, and the builder's preview in the portal draws the draft with the same components. A component is not drawn a second way anywhere else.
- **Data in, events out.** A component does not fetch and does not know about the API. It gets plain props (the steps, the counts, whether the assistant is working) and reports what the person did through callbacks. Each app turns what the API sends into those props. A declarative block (ADR 0067) keeps this by construction: its template is data, it reads only the fields the host gives it, and its events go to the host's handlers.
- **Text from the platform is shown as sent.** Where the platform sends text, such as a step label, the component shows it. Where it sends a kind, such as a tool name, the app translates it, and a kind it does not know is left out rather than shown raw.
- **Designsystemet first.** Components are built from `@digdir/designsystemet-react` and its tokens, with React and Designsystemet as peer dependencies. Own markup only where Designsystemet has nothing, and then with semantics and keyboard support from the start.
- **Not shown without data.** A component, or a part of one, is shown only when there is something to show. An empty card or a link to nothing is a bug.

### How a block is made

- **One folder per block,** `packages/ui-blocks/src/<block>/`, with the component, its stylesheet `<block>.css`, its catalogue `i18n.ts` and its tests. Its own classes are `uib-<block>` and `uib-<block>-*`; the few that blocks share, such as `uib-visually-hidden`, are in `ui-blocks.css`.
- **Ids in English.** Block ids, folders, classes, variables and catalogue namespaces are English (`approach`, `document-view`). What a person reads comes from the catalogue («Fremgangsmåte»).
- **Styles in one layer.** A block's sheet starts with `@layer ds.theme, ds.base, ds.components, genai.components;` and holds one `@layer genai.components` block, so a host's own CSS wins. `ui-blocks.css` imports every block's sheet and holds only what blocks share.
- **Every value through a variable.** Each Designsystemet token in a block's sheet is read where it is used as `var(--genai-<block>-<element>-<property>, <token>)`, with that one fallback, or through a private `--_` holder that is read only as such a fallback, for a default a container query changes. A length no token has, such as a width in `rem`, is a literal fallback the same way. Neither a length nor a font weight is ever bare. A block sets no `--genai-` variable and no literal colour.
- **Checked by the lint.** `packages/ui-blocks/src/styles.test.ts` reads every block's sheet and fails on a hex, functional or common named colour, a length with a unit or a font weight outside a fallback, a bare `var(--ds-…)`, a second layer, a variable not named after the block's folder or not named on a component page, and a sheet `ui-blocks.css` does not import.
- **Each block's words in its own catalogue,** bokmål as the source and English held to it with `satisfies`. The package declares only its stylesheets as side effects, so a host that imports one block bundles only that block's words. `uiBlocksNb` and `uiBlocksEn` combine them for a host's own text.
- **One page per block** in `docs/components/`, listing every prop and every variable with its default. A PR that changes a block updates its page in the same PR.

## Why

The builder proposed in #210 drew the components as sketches with example content, and the workspace, retired since, drew its own chat. The two would drift, and the preview would show a service owner something their users never see. A shared package makes the preview true by construction.

The component library was first planned in kunnskapsassistenten (digdir/kunnskapsassistenten#167). Building it here puts it next to the API it depends on, the apps that run services and the builder that composes them, so a change to the stream, a component and the builder can land in one PR. Kunnskapsassistenten can use the package once it is published.

The styling rules are Designsystemet's own: its components sit in cascade layers and read their values through variables. A host brands a block the way it brands everything else, with a theme for all of them and a variable for one detail. Variables are read where they are used, not set on the block's root, because a value set on the root is resolved there and an inner `data-color` would no longer change it.

## Consequences

- `@genai/ui-assembly`, and through it the hosted assistant, depends on `@genai/ui-blocks`, and so does the portal, whose preview frames the hosted assistant in its try mode (ADR 0092). Of this repository's packages it depends on `@genai/i18n`, and on `@genai/contracts` for the list of built-in block ids (ADR 0067), both without dependencies of their own, so it stays usable outside this repository; its icons come from `@navikt/aksel-icons`.
- The lint reads a new block's sheet as soon as it is in a folder, and runs in `npm test`. A new block brings its own test that reads its props against its page, as `approach/docs.test.ts` does.
- The variables and props are public once the package is published: renaming one then breaks a host. Until then they may still change.
- What a component needs from the platform shows up as gaps. Approach is the first: the stream sends tool calls and agent iterations, but not what the assistant understood, how many documents it read or what it did not find. Those need the step frames in `docs/frontend-contract.md` to carry more, which is a separate change.
- The layout templates proposed for the builder in #210 and the kits in kunnskapsassistenten describe the same thing, a layout and a set of components. They should become one description in the service definition: the layout format of ADR 0054.

## Verified by

- The lint reads every block's sheet: `packages/ui-blocks/src/styles.test.ts` "the lint"
- No literal colour in a block sheet: `packages/ui-blocks/src/styles.test.ts` "hold no literal colour, only Designsystemet tokens"
- Variables are named after their block: `packages/ui-blocks/src/styles.test.ts` "name every variable after the block whose folder holds the sheet"
- Only stylesheets are side effects: `packages/ui-blocks/src/package.test.ts` "declares only its stylesheets as side effects, so a host bundles only the blocks it imports"
- A block's page names every prop: `packages/ui-blocks/src/approach/docs.test.ts` "names every prop the block takes"
