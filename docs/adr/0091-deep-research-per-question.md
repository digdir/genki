# 0091 Deep research per question

Status: proposed, 2026-12-05 (built in `/v1`, `@genai/client`, the hosted assistant and the API; not run against a live model yet; amended 2026-12-06: a research turn asks first)

Left: the same flag on A2A, MCP and REST; a field for it in Utforming (the owner sets it in the definition); running the research technique in the service's eval runs; one research run at a time per login.

## Context

Deep research reads many documents and costs more and takes longer than an answer. Until now a service offered it as a variant of its own, or as a service of its own. Claude, ChatGPT, Gemini, Perplexity and Copilot all make it a mode the user picks for one question. The owner should decide which technique and preset it runs and how much each person may spend on it, and a caller must not be able to pick another technique or go past that.

## Decision

- **The owner binds it to Chat.** The chat block in `spec.interface.layout` takes `research: { technique, preset, monthlyKr }`: a technique reference, one of its presets and a monthly cap in kroner per login. Only the chat block takes it. Publishing checks that the technique exists and that the preset is one of it, as for any technique binding (ADR 0084).
- **The user turns it on per question.** The hosted assistant shows a «Dyp research» chip in the composer when the layout has it. It is on for the next question only, which is sent with `genai_research: true` on `/v1/chat/completions`.
- **The server picks the technique.** `/v1` reads `research` from the definition of the version the caller's entry runs and runs that technique and preset for that turn, in the same conversation. Nothing in the request names them. The run is a capability of its own, `<base capability>.research@<version>`, compiled like a variant with the step-flow strategy, registered when first asked for, with the same grants, sharing and decorators as the base it was asked through, and reachable by an API key only when the key reaches the base. It is not listed in `/v1/models` and has no public name.
- **A research turn asks first** (amended 2026-12-06). A research technique may stop at a plan card before it searches; the `deep-research` technique does, with its scope (ADR 0089). The card is the answer of the research turn. Its «Start» sends the edited plan as `genai_plan` with `genai_research: true` again, so the run is the same technique and preset and is checked against the cap like any research turn. The hosted assistant knows a card came from a research turn because it asked it; after a reload, a card with a scope (`research` in the plan) starts as deep research when the service offers it.
- **The cap is per login, service and month.** The priced model calls of research runs are added up in `research_spend` (tenant of the service, service, login, calendar month in UTC). Before a research turn starts, `/v1` refuses with `429 research_limit_reached` once the login has spent `monthlyKr`. A caller from another organisation that the service is shared with is counted under the service's owner like anyone else. The check reads the sum; it reserves nothing, so a run that started finishes, and runs started at the same moment can together go past the cap by up to one run each.
- **Errors.** `400 invalid_research` when `genai_research` is not a boolean, `400 research_off` when the service has no `research`, `429 research_limit_reached` when the month's cap is spent.
- **Eval.** The technique and preset are part of the subject a publishing gate looks runs up by (`definitionSubject`, `answerSubject`), so changing them needs a new passing run. The cap is not part of it.

## Why

A chip keeps the cost and wait visible to the user for one question, and keeps the variant picker for the owner's own alternatives. Binding it in the definition keeps the technique a decision of the owner, not of whoever calls the API. A cap per login stops one person from spending a service's money on research without a ceremony around each run.

## Consequences

- A service needs no deep research variant.
- Model calls on an unpriced model count as nothing toward the cap; an owner should bind research to priced models.
- Removing or erasing a guest of a hosted app deletes its research spend rows with its other usage.

## Verified by

- The server picks the technique: `packages/adapter-openai/src/research.test.ts` "runs the capability the server picks for the service when the caller sends genai_research"
- Nothing in the request names it: `packages/adapter-openai/src/research.test.ts` "takes no technique, preset or capability from the caller"
- invalid_research: `packages/adapter-openai/src/research.test.ts` "refuses genai_research that is not a boolean"
- research_off: `packages/adapter-openai/src/research.test.ts` "refuses research on a service without it, and runs nothing"
- research_limit_reached: `packages/adapter-openai/src/research.test.ts` "refuses with research_limit_reached and a clear message once the login's monthly cap is spent"
- The research capability is bound to the base: `apps/api/src/research-turns.test.ts` "runs the research capability of the version the caller is on, bound to its base capability"
- The cap is per login and service: `apps/api/src/research-turns.test.ts` "is refused once the login has spent the owner's monthly cap on this service, and others still may"
- The cap is per month: `apps/api/src/research-turns.test.ts` "starts each month with nothing spent"
- Guest removal deletes research spend: `apps/api/src/research-turns.test.ts` "keys a guest's research spend as guest removal deletes it"
- The chip is on for one question: `packages/ui-assembly/src/research-chip.test.tsx` "sends the next question with research, then turns itself off for the question after"
- A plan card starts deep research: `packages/ui-assembly/src/research-chip.test.tsx` "starts the run as deep research, with the edited scope, though the chip turned itself off"
