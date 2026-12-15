# 0092 The portal previews a service with its own app

Status: accepted, 2026-12-09 (partly built: the frame, the bridge, the preview build, its nginx location and the local dev server)

Left: the host's menu and pages in the preview, since the draft names none the portal can hand over; renaming and deleting a thread, a document's file, the organisation and the choice of language, which neither the draft's api nor the bridge carries; and the interface as genki resolves it for the draft, which the frame does not ask for: it draws the layout, pins, looks and theme the portal already reads, so no «Dine dokumenter» or «Egne dokumenter» in projects.

## Context

The service builder's «Prøv», in the service page's «Utforming» tab, drew the assembly (`<Assistant>`, ADR 0054) in the portal's own page. The hosted assistant (ADR 0061) draws the same layout with code of its own: its stylesheet, the theme on `:root`, the look editions' stylesheet, its shell and the body's attributes. The portal copied each of those, scoped the theme to a box, and undid its `zoom` for menus that float out of the preview. The two drifted, and a service looked one way in «Prøv» and another at its address.

## Decision

- **The service's own app draws the preview.** The try view (`apps/portal/src/screens/services/blocks/TryView.tsx`) frames `/preview/` (`appPreviewPath`) on the portal's own origin. It is a second build of `apps/assistant` with Vite's base `/preview/`, in the portal's folder of the apps image. The host's own build is unchanged.
- **The portal hands the draft over on the frame element.** `createAppPreviewBridge` in `@genai/ui-assembly` (`packages/ui-assembly/src/app-preview.ts`) makes a bridge, version 1, which the try view sets as the property `genkiAppPreview` of its `<iframe>`. `current()` is what to draw (`AppPreview`): the tenant and service, the layout as drawn, with each pinned block in its place, the draft's `AssistantApi` and the visit's projects, the pinned blocks and look editions, the theme's stylesheet and settings, the portal's language and the signed-in person's name. `subscribe` draws a change in the same page, without loading the frame again. `thread()` and `threadChanged` keep the thread on screen for a frame that loads again. `errors` are the portal's own error classes.
- **Only from a page of its own origin.** The preview build reads the bridge with `appPreviewOf(window)` (`previewStart` in `apps/assistant/src/preview.tsx`): only from `window.frameElement`, which a browser gives only to a frame whose parent is of its own origin, and only when the parent's origin is its own. Nothing is read from `postMessage`. At the top level, in a frame of another origin, or without a bridge of version 1, it draws a page that says the preview is shown only in the portal, and calls nothing. The host's build reads no bridge. A frame whose page goes (`pagehide`, not kept in the back-forward cache) stops drawing, so the bridge calls it no more.
- **The host's code path in both.** Both builds start in `apps/assistant/src/main.tsx`, which imports the app's stylesheet. `HostAssistant` in `apps/assistant/src/App.tsx` draws the host and the preview: the look editions (`LookScope`: their words, and their variables on `:root`, which the host links from genki's `/api/v1/looks/<sha>.css` and the preview writes with `drawnLook`), the colour scheme and language, the shell's sizes and the decorations. `showTheme` in `apps/assistant/src/host.ts`, which the host's `App` and the preview's `PreviewPane` call, puts the theme on `:root`: the host links `/api/v1/themes/<sha>.css`, the preview writes the stylesheet the portal read.
- **What the preview leaves out.** No sign-out, no host menu or pages, no renaming or deleting a thread, no «Dine dokumenter» or «Egne dokumenter» in projects, no document's file in the document view, no organisation under the person's name, no choice of language, feedback said and not sent, and no project goal in answers (ADR 0081). It keeps the assistant's storage under `genki.preview.<tenant>/<service>.`, apart from the host's `assistant.<service>.`; the reader's colour scheme stays under `assistant.colorScheme`, which every service's preview shares.
- **The portal's errors become the frame's own.** The draft's api runs in the portal's realm and throws the portal's classes. `inOwnRealm` turns `HttpError`, `NotAsked`, `TypeError`, `FilterTooLarge` and `DocumentUploadError` into the frame's own, so the assembly tells a refused question, a missing thread, a cut-off connection, a filter with too many values and a refused upload apart. The last two are optional on the bridge, so a portal page loaded before they were added still frames the app.
- **Only the portal frames it, and only from its own origin.** In the portal's container (`docker/apps/30-genki-config.sh`), `/preview/` is sent with `X-Frame-Options: SAMEORIGIN` and `frame-ancestors 'self'`, revalidated, and falls back to `/preview/index.html`; `/preview/assets/` is cached for a year with the usual headers, and a missing file's 404 is `no-store`, as on `/assets/`. Besides `/system-atlas.html`, it is the one path of the portal sent with `SAMEORIGIN` and `frame-ancestors 'self'`; the portal's own files keep `DENY` and `frame-ancestors 'none'`. The console and the hosted apps have no `/preview/`.
- **The frame keeps its page when the preview moves.** The try view's keeper moves the frame between the preview on screen and a hidden place in the page (`moveInto` in `TryViewKeeper.tsx`) with `moveBefore` where the browser has it, so the page and the answers on their way stay. Elsewhere the frame loads again and opens the thread it had (`openThread` in `useAssistant`); an answer on its way stops, and its question stays in the thread.
- **Locally,** `npm run dev:all` runs the app's dev server with base `/preview/` on `GENAI_PREVIEW_PORT` (5178), and the portal's Vite proxies `/preview/` to it, its HMR socket included.

## Why

- One code path draws a service in «Prøv» and at its address, so a change to the host shows in the preview without a copy in the portal.
- The frame is of the portal's own origin because the draft is run through the portal's session and playground: the api the frame is handed is the portal's, and calls genki as the portal does. Turned down: the app on a hostname of its own with `postMessage`, which cannot carry functions or a stream, and would need a protocol for every call and the person's session on another origin.
- The bridge is a property of the frame element, not of the page: a frame reads only what its own element offers, and a frame of another origin gets no element. Turned down: a global on the portal's window, which every frame of the page could read.
- Turned down: keeping the assembly in the portal's page with the host's stylesheet scoped to it. `:root` rules, the body's attributes and `zoom` keep leaking either way.

## Consequences

- The apps image builds `apps/assistant` twice. The portal's first load does not grow: the frame is a page of its own. The host's own build leaves the preview out when it is built (`main.tsx` loads `preview.tsx` only when its base is `/preview/`); the shared `HostAssistant` and the written theme add under 1 kB gzip to its first load, whose budget is 285 kB.
- A browser without `moveBefore` loads the frame again when the preview is shown larger or smaller, or comes back from «Plasser»: the thread comes back, an answer on its way does not.
- The portal's scoped theme (`scopeThemeCss`, `ThemedPreview`) stays for the design page's stage; the try view asks for it unscoped.
- A preview that leaves something out that the host draws, the menu, pages and the rest listed above, differs from the address until the portal can hand it over.

## Verified by

- The portal frames the app at /preview/: `apps/portal/src/screens/services/blocks/try.test.tsx` "draws the draft in the preview frame with the host’s own app, served from this origin"
- A change is drawn without loading the frame again: `apps/portal/src/screens/services/blocks/try.test.tsx` "draws each change of the layout in the same frame, without loading it again"
- The frame draws the draft as the host does: `apps/assistant/src/preview.test.tsx` "draws the draft in the preview frame with the host’s own app: its theme, look and words"
- The frame draws a change in the same app: `apps/assistant/src/preview.test.tsx` "draws each change of the draft in the same app, without loading it again"
- No sign-out, no menu pages, storage apart: `apps/assistant/src/preview.test.tsx` "offers no sign-out and none of the host’s menu pages, and keeps its storage apart"
- Feedback is said and not sent: `apps/assistant/src/preview.test.tsx` "lets the feedback under an answer be tried in a draft, says what it would have sent, and sends nothing"
- The preview build refuses at the top level: `apps/assistant/src/preview.test.tsx` "refuses the preview mode outside a same-origin parent"
- At the top level it draws only the refusal and asks nothing: `apps/assistant/src/preview.test.tsx` "draws only the refusal at the top level, never the host’s app, and asks nothing"
- A frame whose page goes stops drawing the draft: `apps/assistant/src/preview.test.tsx` "stops drawing the draft when the frame’s page goes, so the portal’s bridge reaches it no more"
- The theme's colour scheme is the reader's until they pick one: `apps/assistant/src/preview.test.tsx` "takes the theme’s colour scheme as the reader’s until the reader picks one, also when the draft’s theme changes"
- The host's build reads no bridge: `apps/assistant/src/preview.test.tsx` "leaves the host’s own build as it is: it reads no bridge"
- Only a parent of the same origin: `packages/ui-assembly/src/app-preview.test.tsx` "refuses the preview mode in a frame of a page of another origin"
- Not at the top level: `packages/ui-assembly/src/app-preview.test.tsx` "refuses the preview mode at the top level"
- Only a bridge of this version: `packages/ui-assembly/src/app-preview.test.tsx` "reads nothing from its frame element that is not a bridge of this version"
- The portal's errors become the frame's own: `packages/ui-assembly/src/app-preview.test.tsx` "makes the page’s errors the frame’s own, so a refusal and a missing thread are told apart"
- The thread is kept for a frame that loads again: `packages/ui-assembly/src/app-preview.test.tsx` "keeps the thread a frame had on screen for the frame that loads next"
- A frame that loads again opens it: `packages/ui-assembly/src/app-preview.test.tsx` "opens the thread it had on screen, where the address names none"
- Only the preview may be framed: `scripts/app-headers.test.ts` "serves the preview with frame-ancestors 'self' and the portal's own files with 'none'"
- Only in the portal: `scripts/app-headers.test.ts` "is no part of the %s, which has no /preview/"
- The frame keeps its page where the browser can: `apps/portal/src/screens/services/blocks/kept.test.tsx` "moves it with its page where the browser can, and puts it in the old way where it cannot"
- Elsewhere it opens the thread it had: `apps/portal/src/screens/services/blocks/kept.test.tsx` "keeps the thread on screen when the preview is shown larger, with the question of the answer it stopped"
- The local dev server: `scripts/dev-all.test.ts` "serves the service’s app for the portal’s preview from its own build at /preview/, through the portal"
