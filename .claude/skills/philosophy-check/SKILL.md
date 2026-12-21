---
name: philosophy-check
description: Check a planned change (an issue or a plan, before any code exists) against genki's principles, answering each from the code with evidence. Use when asked to check an issue or plan against the principles, or before building one; the pre-code counterpart of review-change.
---

# Philosophy check

A plan is cheapest to fix before code exists. This check answers, for one plan, whether it fits genki's principles, each answer proven from the repository as it is now.

Run it in a fresh agent that sees only the plan and the repository. If you wrote or discussed the plan in this session, start one (the Agent tool) with the plan text and this file, and relay what it returns.

## 1. Read the sources, every time

They change, so read them from the repository, never from memory or a summary:

- `AGENTS.md`, `CONTRIBUTING.md` (with "Mistakes this repository has had to fix"), `REVIEW.md` and `.github/review-security.md`
- `ROADMAP.md`, "What genki will not do"
- the README's "Configuration or code?" table
- the Decision, Why or Rules, and Consequences parts (and any alternatives turned down) of ADRs 0001, 0002, 0020, 0023, 0028, 0030, 0031, 0032 and 0047, and any ADR the plan names or touches

Then read the plan and list what it adds or changes: each route, screen action, job, stored field or table, model call, definition field, and each promise in its "done when".

## 2. Answer every question

Answer each question below for this plan. A question the plan does not touch is `fits`, with the search that shows it does not (for example, no model call: the plan names none and the code it changes calls no port). REVIEW.md "What Important means here" says which answers matter most.

1. **One service.** Name a second service, or a kind of service, that would use this unchanged. Does anything key on one service id, model id, dataset, organisation or the Kunnskapsassistenten or Kudos shape? A generic rule that reads the shape of a value (a prefix, a family name) fits.
2. **Configuration or code.** Which row of the "Configuration or code?" table is this, and which rung of the ADR 0023 ladder? If the plan writes code that replaces a definition, setting or plug-in, it breaks. A generic fallback in code that a setting wins over fits. If it is code, is it a package behind a contract, wired in `packages/composition`?
3. **The API serves it.** For every action a screen in the plan takes, name the route in `apps/api` that serves it today (`git grep` the path), or the plan's step that adds it. A screen shows only what the platform backs: one that would work only against the portal or console mock breaks ADR 0032. Labels for platform things come from the API (ADR 0030).
4. **Every path.** For each rule, check or data the plan touches, list every path to it: each route, each job, batch and eval runs, the builder assistant, import, pull and seed, startup and system work no person starts, streaming, every service version still in use (pinned environments, not only the latest), and every other screen or form that writes the same store. Name each by file and line, and say whether the plan covers it. A path the plan leaves out breaks.
   - **Composition roots.** The API and the worker each build their own runtime (`git grep -n "createRuntime("`). A rule wired as an option in one root is missing in the other. Open each call and check the plan's new option reaches every one.
   - **Replicas.** The API runs several replicas beside the worker. State held in memory on one is missing on the others.
5. **Model gate.** Does any new work reach a model? Then it goes through the gate (ADR 0047) with its admission, quota and guards, and work no person starts stays refused in lockdown (ADR 0033). For each composition root from question 4, name the line that wires the gate and what it passes.
6. **Tenants and rights.** On every path, where does the tenant come from, and which right does it check? It comes from the verified principal, never only from the path or body.
7. **Secrets, personal data and untrusted text.** For each new sink (a stored error, a log, an audit event, a response field, a recorded exchange), which secrets or personal data can reach it, and who may read it? For each new value from a user, document, tool or model, is it kept as data, marked with `untrustedData` before a model sees it?
8. **AI proposes, a person publishes.** Does AI change a service, definition, block or setting without a person publishing it through the normal path? When a person accepts a proposal, does the accept run every check a direct write runs (rights, gates, risk class)? A proposal is a diff against a version (ADR 0020), so the accept applies it against that base version, and the conflict check a direct write against the same base would get still fires.
9. **Stored data.** Does the plan drop, rename or overwrite a stored field, column, table, API field or definition field? Expand, then contract: added or made optional in one release, removed in a later one. A drop the plan decides on purpose, with evidence that nothing still reads it, fits. Also ask:
   - Can a partial or failed answer from a source erase what is stored?
   - Which writers can race on the same row (a stale instance, a retry, a sweep)? Is each write conditional, so a late writer cannot overwrite a newer state?
   - Does a path store something other than what it was sent (stamps, defaults, completion)? Then a later compare or round trip differs.
   - Is a revert safe?
10. **Contracts and ADRs.** Does it change a `/v1` route or field, a port contract, a boundary or a security property? Then it needs an ADR. Does it change what Kunnskapsassistenten's clients see compared with headless-rag? Then it needs a row in ADR 0017 and an eval run that shows no loss. Does the kernel stay paradigm neutral (ADR 0002), and does custom logic stay outside the platform (ADR 0028)?
11. **Honest promises.** Can each "done when" and each doc or ADR change the plan promises be true when it merges? A promise that depends on work in another issue, or on real Ansattporten, Entra, Altinn or Postgres where only the mock is planned, is `open` or `breaks`.

## 3. Verdicts

Each question gets one verdict:

- `fits`: the evidence that it fits.
- `breaks`: what in the plan breaks it, the evidence (a file and line, or a command and its output) and the smallest change to the plan.
- `open`: the question for the plan's owner, when the code cannot answer it.

Never guess. A verdict without evidence is `open`. A `breaks` names a principle the plan breaks; a design you would only have chosen differently fits. Before you write a `breaks`, try to prove it wrong: read the line, run the search. Keep only what holds; follow REVIEW.md "Evidence".

## 4. Report

Short. First the table, one row per question: number, name, verdict, evidence in one line. Then the breaks, each with evidence and the smallest change to the plan. Then the opens, each as one question. Nothing else.
