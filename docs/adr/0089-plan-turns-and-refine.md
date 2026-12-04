# 0089 Plan turns and refine: the user steers a long run before and after it

Status: proposed, 2026-12-04 (built in the `sparring` technique, `plan@1`, `refine@1`, `plan-covered@1`, `/v1`, the stored conversation and the hosted assistant; builds on the contracts of #1331)

Left: `format: table` handing a plan to the deep-research technique (ADR 0087, a small integration change once both have landed), the plan's scope as dataset filters rather than as text the agent reads, plans and refine in A2A, MCP and REST, and a scorecard round on genki-test that shows the `fast` preset keeps claim support. Until that round has run, the `fast` preset is not offered to any live service.

## Context

A broad question («Hva sier årsrapportene 2023 for Skatteetaten, Nav og Lånekassen om KI?») runs for a minute or more, and the user learns only at the end what the agent understood the question to be. After the answer, steering it («kortere», «som tabell») meant asking again, which searched again. Gemini Deep Research shows a plan the user edits before the run, and ChatGPT canvas and Claude artifacts change a result with short actions in place. Kunnskapsassistenten's promise is an answer every claim of which is supported by an excerpt it read, so neither speed nor steering may weaken that.

## Decision

- **Depth as presets.** The `sparring` technique has two presets: `thorough` (KA's fills and budget) and `fast` (`gpt-5.4-mini`, `verify-claims-final@1`, no per-round check, 3 searches and 4 reads). A preset may now set slot `fills` (`TechniquePreset.fills`); a service's own fills still win. «Rask / Grundig» is two variants of a service bound to those presets, drawn as a two-way toggle by the variant picker whenever a service has exactly two variants.
- **A plan is its own turn.** `plan@1` decides with one cheap structured call whether the question is broad (several documents, years or bodies). If it is, the turn ends with a plan part (`application/vnd.genai.plan+json`, `ResearchPlan` from #1331) and one lead line; if not, the agent answers at once. The technique setting `plan` is `auto` (default), `always` or `never`; `never` makes no call. The user edits the plan and starts it as a second turn with `genai_plan`; there is no paused task and no resume, so the project goal and the user context are read again as on any turn (ADR 0081).
- **The edited plan is user input.** The adapter reads `genai_plan` with `planOf`, writes the plan into the question text (so the input checks and the thread history read it like any question) and passes it as `input.data.plan`. The user turn stores it in `input.plan`; the assistant turn of a plan stores `plan`, and `GET /api/conversations/{id}/messages` gives it back.
- **`plan-covered@1` is honoured.** With a plan, the agent loop puts the sub-questions and scope in its system prompt. With the stop rule it does not accept an answer while a sub-question has no read excerpt that holds its names and numbers (or half its terms), at most twice and only while searches remain. At the end it names the sub-questions no cited excerpt covers, under the answer. The test is lexical on purpose: it is cheap, deterministic and errs towards searching once more.
- **Refine rewrites from what was cited.** `genai_refine: { of, ask, scope? }` names an earlier answer of the thread by its task. The server reads that answer and the sources it cited from the caller's own conversation (`ConversationTurns.cited`, owner-checked; another owner's answer is 404 like a missing one), never from the request. `refine@1` rewrites from those excerpts only, with no search tool, and `source-check@1` then keeps only claims the excerpts support. `scope` keeps the excerpts of one document type («Bare årsrapporter»); if none are left the answer says so without a model call.

## Why

- Two turns rather than `approval@1` and a resume: a resumed run loses the project goal and the user context, and a turn keeps the thread and its history simple.
- The plan in the question text, not only in data: the input checks and the PII rule read text, and the user wrote the plan.
- Refine reads the stored cited sources rather than the run's trace: it is the answer the user saw, owner-checked by the conversation store, and a refined answer cannot cite what the first answer did not.
- Turned down: a classifier step and a separate planner step (two calls where one structured call decides and drafts), and a plan per preset (the plan does not depend on the depth).

## Claim support

Every path ends in a check: `direct` and `run` through the preset's verifier, `refine` through `source-check@1` against the same excerpts. The `fast` preset ships only if `claim-support-no-decrease` and `citation-precision-no-decrease` pass against `thorough` on the scorecard, in block mode for the service that offers it; `apps/api/src/sparring-gate.test.ts` holds that rule on recorded scores.

## Consequences

- A service gets the toggle and the plan card by binding variants to `sparring` presets, and the refine chips by turning on the chat block's `refine` switch (off by default); no new tab and no new table.
- Answers stored before this release have no plan, and a client that ignores `plan` shows the lead line.
- Cost per run on the KA copy: plan turn about 0.05 kr, thorough run about 1.6 kr, fast run about 0.6 kr, refine about 0.6 kr.
