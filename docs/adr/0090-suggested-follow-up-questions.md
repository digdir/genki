# 0090 Suggested follow-up questions after an answer

Status: proposed, 2026-12-05 (built in the platform's strategy wrapper `withFollowUps`, `/v1`, `@genai/client` and the hosted assistant; not run against a live model yet; amended 2026-12-05: stored with the turn, and the wait before sources measured; amended 2026-12-08: no call for an answer `citations@1` holds back; amended 2026-12-09: reasoning and the JSON schema only where the model has them, the primary model as a fallback, and the wait bound)

Left: the same steering on A2A, MCP and the tool calls, which ignore it today; and a round on genki-test that reads a sample of suggestions for KA before the owner turns them on.

## Context

An answer that ends with «Er det noe annet jeg kan hjelpe deg med?» leaves the reader to find the next question alone. Claude Code and the chat products end a turn with a few next steps the reader can take with one click. Chat's `followUps` setting only showed a fixed list from the profile, over the question field, and only in the current look; the next look, which Kunnskapsassistenten uses, drew nothing.

## Decision

- **The platform writes them, after the answer, in the same run.** `withFollowUps` in `packages/composition/src/follow-ups.ts` wraps every strategy that uses a model, inside the guardrails. When the run's answer is ready it makes one model call with the question, the answer (at most 4,000 characters) and the titles of up to 8 sources, and adds a part `application/vnd.genai.follow-ups+json` with two or three questions (`followUpsPart` in `@genai/contracts`). The call goes through the run's own context, so the model gate, the service's residency, PII masking, the token budget and the cost on the run apply as to any call of the service. The questions are asked in the language the answer is written in.
- **A cheap model role, a small budget.** The call tries the service's `spec.model.roles.followUps` first, then its primary model (amended 2026-12-09). `maxTokens` is 400. The request asks for `reasoning: low` and a JSON schema only when the model's capabilities include `reasoning` and `json-schema`. Each model gets its own 8-second timeout. When the role model fails or times out, the primary model is tried and the failure is logged in the audit notice (`failed`, and `timedOut` for a timeout). The answer comes without the questions only when every model failed, timed out or wrote fewer than two usable questions.
- **Opt-in twice.** The owner turns Chat's `followUps` on in the layout (`spec.interface.layout`, default off), which compiles to `followUps: true` in the capability's config. The caller asks per turn with `genai_follow_ups: true`, which `/v1` passes as server-set steering (`TurnSteering.followUps`), like a plan. Without both, no call is made, so an API client that does not show them pays nothing.
- **Skipped where they make no sense:** an answer marked `noAnswer` (not covered), an empty answer (a refusal), a clarifying question, a plan turn, an output that is not an answer, and a strategy without the model port. A plan turn is a turn whose answer is a plan card; the run the user starts from the card with `genai_plan` is an answer like any other and gets them (amended 2026-12-06; test: `suggests follow-ups after a research answer started from a plan`). An output guardrail that replaces the answer drops them with it. An answer the technique's `citations@1` guarantee holds back gets no call at all: the wrapper asks the guarantee first (`heldBackBy` in `guarantees.ts`, amended 2026-12-08). The run timeline shows the call as «Foreslo oppfølgingsspørsmål» / «Suggested follow-up questions».
- **Their own event.** `/v1` sends `follow_ups: [..]` in a frame of its own after the answer and its sources and before `finish_reason: "stop"`, and as a top-level field of an answer that is not streamed. `@genai/client` yields a `follow-ups` event and keeps them as `followUps` on the answer.
- **Chips under the answer in both looks.** The hosted assistant asks for them when the layout has `followUps` on, and draws `FollowUpChips` from `@genai/ui-blocks` under the latest finished answer; a chip asks its question as written. The profile's fixed list is still drawn over the field in the current look when no question was written for the answer.

## Why

- In the run rather than a separate call after it: a separate call outside the kernel would need its own gate, residency, masking and metering, and a confined key or guest could not start a second run of another capability. The cost is that the sources and the end of the answer wait for one small call, about 8 seconds, or about 16 when the role model times out and the primary model is tried too (amended 2026-12-09); the text has already streamed. The audit notice of the call records that wait as `sources-held-ms` (test: `measures how long the sources wait for the follow-up questions`).
- A role rather than a fixed platform model: the service's data stays with models the service names, and the owner chooses the price.
- Turned down: a closing question written by the answer model itself (it wanders, and costs the expensive model's tokens), and a fixed list per service (it does not follow the answer).

## Cost

One call per answer that gets questions. With about 2,000 input tokens and at most 400 output tokens, on `gpt-5-mini` (`apps/api/config/local/prices.yaml`) that is at most about 0.012 kr per answer, usually under 0.01 kr; on the primary `gpt-5.4` it would be about 0.11 kr. A service that turns follow-ups on should name a cheap `followUps` role.

## Consequences

- A new optional model role, `followUps`, in the service schema; it is a model the service is granted, like the others.
- Chat's `followUps` option is now off by default and offered in both looks; a current-look layout that relied on the old default to show the profile's fixed list shows it again once the owner turns the option on.
- The questions are stored with the answer's message (`followUps`), returned by the conversations API and drawn again when the thread is reopened. Tests: `stores the follow-up questions with the answer, so a reopened thread shows them`, `shows a stored answer’s follow-up questions when the thread is opened again`.

## Verified by

- Questions only when the owner and the caller ask: `packages/composition/src/follow-ups.test.ts` "adds the follow-up questions to the answer when the owner turned them on and the caller asked"
- No call without the owner's switch: `packages/composition/src/follow-ups.test.ts` "makes no model call when the owner has not turned follow-ups on"
- No call without the caller's request: `packages/composition/src/follow-ups.test.ts` "makes no model call when the caller did not ask for follow-ups"
- The follow-up model role: `packages/composition/src/follow-ups.test.ts` "writes them with the follow-up model role, not the primary model, when the service names one"
- A small budget: `packages/composition/src/follow-ups.test.ts` "keeps the follow-up call to a small token budget and grounds it in the answer and its source titles"
- In the answer's language: `packages/composition/src/follow-ups.test.ts` "asks for the questions in the language the answer is written in"
- Skipped for a not-covered answer: `packages/composition/src/follow-ups.test.ts` "skips a not-covered answer"
- No call for a held-back answer: `packages/composition/src/follow-ups.test.ts` "calls no follow-up model when the answer is held back, and passes the answer on unchanged"
- The guarantee decides what is held back: `packages/composition/src/guarantees.test.ts` "an answer the citations guarantee would refuse counts as held back, a cited one does not"
- Labelled in the timeline: `apps/api/src/run-steps.test.ts` "shows the follow-up questions as «Foreslo oppfølgingsspørsmål» with how many, not as an unknown event"
- The answer comes without them when the model is slow: `packages/composition/src/follow-ups.test.ts` "gives the answer without follow-ups when the model is too slow"
- The wait is measured: `packages/composition/src/follow-ups.test.ts` "measures how long the sources wait for the follow-up questions"
- Output guardrails drop them: `packages/guardrails/src/guardrails.test.ts` "drops a follow-up question that an output rule would refuse or mask, and keeps the answer"
- genai_follow_ups is server-set steering: `packages/adapter-openai/src/follow-ups.test.ts` "passes genai_follow_ups to the run as steering the server sets"
- Their own frame before the stop: `packages/adapter-openai/src/follow-ups.test.ts` "sends the follow-up questions in a frame of their own after the answer and before the stop"
- Stored with the answer: `packages/adapter-openai/src/follow-ups.test.ts` "stores the follow-up questions with the answer, so a reopened thread shows them"
- The host asks only when turned on: `packages/ui-assembly/src/follow-ups.test.tsx` "asks genki for follow-up questions only when the owner turned them on"
