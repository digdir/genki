# genki for coding agents

genki is Digdir's shared platform for AI services: an organisation describes a service in a definition, and the platform runs it with its models, datasets, tools, guardrails, rights and audit log. It is under development and not in production. Kunnskapsassistenten and Kudos are examples, not the product: build nothing only one service can use.

This file is enough to start. [REVIEW.md](REVIEW.md) is what every pull request is reviewed against. The full testing and security rules and the recurring mistakes are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Where things are

- `apps/api`: the platform API. `apps/portal`, `apps/console`: its frontends. `apps/assistant`: the hosted assistant. `apps/worker`: durable jobs.
- `packages/kernel` and `packages/port-*`: contracts only. `packages/providers-*`: the only place a vendor SDK is imported, but for the one browser file that draws PDFs with pdf.js (ADR 0095). `packages/composition`: wires them.
- `packages/definitions`: the service definition schema. `packages/i18n` and each app's `src/i18n`: user-facing text, bokmål and English.
- `docs/adr`: decisions. `docs/security`: what genki protects. `docs/architecture/modules`: the module atlas. `docs/components`: the component pages.

## The gate

```sh
mise install && npm start                 # Node 24 from mise.toml, then setup and every app
npx vitest run --changed origin/main      # while you work
npm run typecheck                         # never npx tsc -b alone: it skips the test files CI checks
npm run verify                            # the gate: PR CI's checks, with the tests your change can affect
```

Run every command through the Node that mise pins (`mise exec -- <command>` if your shell has another). Docker must run.

`npm run verify` passes, or the work is not done. There is no "could not run it" escape: if a step cannot run, fix that first or say the work is unfinished. Install gitleaks too; without it verify skips the secret scan with a warning. Verify writes a stamp for the working tree and its merge base with origin/main (only the tree under `--base`). Any later edit makes it stale; a rebase onto a later origin/main does not, when replaying the verified change there has no conflict and gives exactly the new tree (CI runs every test on the push). While it is stale, the Claude Code hooks in `.claude/settings.json` block `git push` and `gh pr create`, and block the end of a turn once when the change holds code: not for a docs-only change or untracked files outside `apps/`, `packages/`, `scripts/`, `infra/`, `.github/`, `examples/`, `docker/` and `test/`, and not while the session's own subagent or a verify run is still going in the background: that work wakes the session, and the check runs again when the next turn ends. The pre-push hook pushes when the stamp matches what you push, runs verify when what you push is the working tree, and refuses otherwise. `git push --no-verify` is for emergencies only. CI still runs every test when a change is more than source; verify runs the related ones, less those that loaded none of the changed files when they last passed in this clone, and the tests that read files from disk from the apps, packages and folders the change touches. When the machine is loaded (on Windows, always), verify gives vitest fewer workers, and a test file whose only failures are timeouts runs once more on its own; any other failure fails verify at once.

If you hand your changes to a maintainer who finishes and ships them, you can turn verify off in your clone: `npm run setup -- --no-verify`. The Stop hook, the push check and the pre-push hook then let you through without it; `npm run setup -- --verify` turns it back on. CI still checks every pull request. An agent never changes this setting.

## Rules that CI does not catch

- **A test for every rule,** named as the rule: `refuses to start without a database unless dev mode is on`. A bug fix comes with the test that fails before it. Use the fakes and harnesses, a fixed `now`, and your own data.
- **Fake secrets are built at runtime** in tests, for example joined from parts or from `randomBytes`, never written as a literal: gitleaks scans every commit.
- **Tenants, the model gate and dev mode.** Take the tenant from the verified principal on every path to the data. Every model call goes through the gate. Dev-only settings refuse to start outside dev mode. Never log a secret or personal data.
- **Wiring.** New wiring in apps/api goes in its area's file under `apps/api/src/composition/`; a `createRuntime` option that worker jobs also need goes in the worker's (`apps/worker/src/main.ts`) too.
- **Expand, then contract.** The old and new version run side by side during a deploy, so a migration, an API field or a stored shape is only added or made optional in one release, and dropped or renamed in a later one.
- **Component pages.** Each building block (chat, approach, sources and the rest) has a page in `docs/components`. A change to one updates its page in the same pull request: phase, variants, what we learned, open questions, and a file under `docs/components/changes/` (`<yyyy-mm-dd>-<slug>.html`, starting with the date in bold) for the change log; verify runs `npm run components:changes:check`.
- **ADR index.** A record's status lives only in its `Status:` line. Change that line and run `npm run adr:index`; never edit the table in `docs/adr/README.md`. `npm run adr:check`, in verify and CI, fails while the table is not what the records give.
- **Atlas.** A new module or cross-package import updates `docs/architecture/modules/*.yaml`; verify checks that the atlas builds (`npm run atlas:build -- --check`). The built `system-atlas.html` is git-ignored: `npm run atlas:build` writes it to open locally.
- **Docs say only what the code does.** Change the doc or ADR in the same pull request, with an honest status.
- **Dependencies earn their place** ([ADR 0076](docs/adr/0076-dependencies-earn-their-place.md)). Before adding a package, use Node 24 and the browser, or write the sliver you need as a small tested function. Keep libraries for parsing untrusted input, crypto, protocols and our core frameworks; vendor SDKs only in `packages/providers-*` (but for the file ADR 0095 names). A pull request that adds one says why.
- **English in code,** bokmål and English for users, through the i18n catalogues. No em-dashes in copy or docs (`npm run comments:check` fails on one a change adds to `docs/` or an i18n catalogue).

## Before you build

Before writing code for a new feature or architectural change, run `/philosophy-check` (or `.claude/skills/philosophy-check/SKILL.md`) in a fresh agent against the issue or plan, and resolve any `breaks` it finds.

## Before you push

1. `npm run verify` is green on the final tree, after your last edit, or on the same change before a rebase onto origin/main without conflicts.
2. The model review runs in CI on the first push and posts everything it finds at once. Run `/review-change` (or `.claude/skills/review-change/SKILL.md`) first in a fresh agent that sees only the diff, REVIEW.md and `.github/review-security.md`, and fix what it finds.
3. If the change touches `.tsx` or `.css` in `apps/*/src` or `packages/ui-*`, run `/design-system-check` (or `.claude/skills/design-system-check/SKILL.md`) and fix what it flags: Designsystemet's components and tokens, not hand-rolled HTML or fixed values. A deviation that is on purpose gets a `ds-ok: <reason>` comment. An agent that is about to push such a change runs it, or asks first.
4. If the change is visible in the UI, attach screenshots (before and after, or after for a new screen) to the pull request description following `.claude/skills/writing-pr-descriptions/SKILL.md`, so reviewers can inspect the change without running the app locally.
5. Fill in the pull request template with Risk and Undo; tick only what is true. One change per pull request.

## Shift left

A fast deterministic check (a lint rule, a script or a unit test) beats a prose rule or an AI review: it fails before the push, the same way every time.

- **Same pull request:** when you trip over a mechanical mistake (two lists that must stay in sync, an API that is easy to misuse, a test that leaks state into another) and a check of about 10 to 20 lines that runs in under a second catches it without touching unrelated files, add that check with your change.
- **Follow-up issue:** when the new check would mean fixing many files already on main or reshaping shared CI, file an issue for it instead, so the feature pull request stays small.
- When the same mistake comes back and no check can hold it, add the rule here or in REVIEW.md.
