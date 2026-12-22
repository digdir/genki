# 0076 Dependencies earn their place

Status: accepted, 2026-12-06 (built, 2026-12-16; theme CSS without the Designsystemet CLI at run time, #1179, 2026-11-30; import rules in ESLint without dependency-cruiser, #1174, 2026-12-16). Proposed 2026-11-30

## Context

Every third-party package is code we debug, patch and upgrade without steering where it goes, and every one is supply-chain surface. On 30 November main had 52 external direct dependencies, about 24 of them at run time, and 376 packages in the run-time tree. Updates sat for weeks. Altinn Studio wrote the same principle into its architecture on 24 November 2026 ("Minimal dependencies").

## Decision

A dependency, whether a library, a service or a tool, has to earn its place.

- **The platform first.** Node 24's standard library and the browser come before a package: `fetch`, `Intl`, `crypto.subtle` and `node:util`, and CSS transitions with `@starting-style` instead of an animation library.
- **Small libraries we use a sliver of are written by us,** as a small function with tests against the behaviour we need.
- **Libraries stay where writing our own is the risk:** parsing untrusted input (PDF, Word, YAML, HTML, Parquet), crypto and tokens, protocols, and the frameworks the platform is built on (React, Hono, Zod, pg, pg-boss, Designsystemet's components).
- **Vendor SDKs stay fenced** in `packages/providers-*`, but for the one browser file [ADR 0095](0095-a-cited-pdf-page-is-drawn-in-the-browser.md) names, and only composition roots import those providers. The `vendor-sdks-only-in-providers` and `vendor-providers-only-in-composition` rules in `eslint.config.js` hold it.
- **A run-time dependency is not a dev tool.** A formatter, a CLI or a build tool is a dev dependency of the root or the app that runs it, never a `dependencies` entry of a package other code imports.
- **A pull request that adds a dependency says why** under "What and why": what it does for us, what the platform alternative was, and how much of it we use. Renovate's updates are exempt.

## Why

The fewer packages we carry, the fewer updates wait, the fewer advisories reach us and the less a compromised maintainer can do. Most of what we pulled in for convenience is a few lines on Node 24 or in a modern browser. Writing our own parser or crypto is where our own code is the larger risk, so those stay libraries. We turned down a fixed allow list: it would need its own process, and a reason in the pull request, read by the review, does the same with less ceremony.

## Consequences

- AGENTS.md tells coding agents the rule before they add a package, and [development.md](../development.md#dependencies) points here.
- Built with this record: `prettier` left `@genai/block-export`, which now writes indented code itself (`needs no third-party package at run time` in `packages/block-export/src/react-export.test.ts`); `motion` left `@genai/docs-site` for CSS transitions and `useExitThenEnter`; `globals` left the ESLint config for a four-name map. `framer-motion`, `motion`, `motion-dom`, `motion-utils` and `globals` are gone from the lock file.
- Built alongside it: our own model HTTP client replaced the OpenAI and Anthropic SDKs (#1177).
- Built in #1179: the API builds theme CSS from genki's own template without the Designsystemet CLI at run time, so `@digdir/designsystemet` is a dev dependency of the API only (ADR 0063).
- Built in #1174: dependency-cruiser gave way to ESLint and a small script of our own. Its path rules are `no-restricted-syntax` rules under their old names in `eslint.config.js`, and `npm run imports:check` (`scripts/import-graph.ts`) finds runtime import cycles and imports that do not resolve. The script also found a runtime cycle through `apps/api/src/kept-documents.ts` that dependency-cruiser missed, because a type import closed a shorter path; it is broken. 31 packages left the lock file.
- Built in the image trims: the API and worker image installs with `--omit=optional`, so the `@napi-rs/canvas` binary that pdf.js only needs for rendering is gone; PDF text extraction without it is held by `packages/providers-documents/src/pdf-without-canvas.test.ts`.
- Built with the Renovate gates: CI's `deps` job runs GitHub's dependency review on every pull request and fails on a moderate or worse advisory, and `check` waits for it. Renovate leaves the root `overrides` alone, groups runtime and dev updates apart, and opens a security update at once. The hourly Renovate watch also lists Dependabot alerts past their target (critical 6 hours, high 48 hours, medium 2 weeks, low 4 weeks), read with the workflow token's `vulnerability-alerts: read`; on a 403 it skips the alerts and says so in its log.

## Verified by

- The block export needs no third-party package at run time: `packages/block-export/src/react-export.test.ts` "needs no third-party package at run time"
- The vendor SDK and provider rules refuse a violating import: `scripts/boundaries.test.ts` "the import boundaries in eslint.config.js"
- A runtime import cycle fails the import check: `scripts/import-graph.test.ts` "reports a runtime cycle even when a type import closes a shorter one"
- PDF text extraction works without the optional canvas package: `packages/providers-documents/src/pdf-without-canvas.test.ts` "reads the text layer of a PDF with a bitmap Type3 font, whose glyphs pdf.js draws with DOMMatrix"
- A pull request that adds a vulnerable dependency fails CI: `scripts/ci-scope.test.ts` "reviews the dependencies a pull request adds and fails on a moderate or worse advisory"
- Renovate leaves the root overrides alone: `scripts/renovate-config.test.ts` "leaves the root overrides alone"
- An overdue alert opens the Renovate issue: `scripts/renovate-watch.test.ts` "opens the issue for an overdue alert even when no pull request is stuck"
