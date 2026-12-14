# 0091 Chat modes per question, deep research first

Status: proposed, 2026-12-05 (built in `/v1`, `@genai/client`, the hosted assistant and the API; not run against a live model yet; amended 2026-12-06: a research turn asks first; amended 2026-12-06: research is one of a list of modes, on `/v1`, MCP and A2A)

Left: REST; a field for modes in Utforming (the owner sets them in the definition); the agent suggesting a mode (`agentMaySuggest` is stored and validated only); running a mode's technique in the service's eval runs; one mode run at a time per login.

## Context

Deep research reads many documents and costs more and takes longer than an answer. Claude, ChatGPT, Gemini, Perplexity and Copilot all make it a mode the user picks for one question. It was first wired as research only, so no other technique could get a button in the chat. The owner should decide which techniques are offered this way, with which preset, and how much each person may spend on each, and a caller must not be able to pick another technique or go past that.

## Decision

- **The owner lists modes on Chat.** The chat block in `spec.interface.layout` takes `modes: [{ id, label: { nb, en }, technique, preset, monthlyKr, agentMaySuggest }]`, at most eight. `id` is lowercase letters, digits and dashes, unique on the block; `technique` is a technique reference; `preset` is optional; `monthlyKr` is a monthly cap in kroner per login. Only the chat block takes modes. Publishing checks that each technique exists and that a preset is one of it, as for any technique binding (ADR 0084).
- **Research is one mode.** The older `research: { technique, preset, monthlyKr }` on the chat block still works and is read as the first mode, `research`, labelled «Dyp research» / «Deep research». A block with `research` may not list another mode with id `research`. Stored definitions are not migrated.
- **The user turns one on per question.** The hosted assistant shows one chip per mode in the composer, labelled from the config in the user's language. A chip is on for the next question only, which is sent with `genai_mode: "<id>"`. A declarative block's `ask` action may carry a mode too, so an owner's own button can offer a mode; in a new edition it comes from a text prop (`mode: props.mode`), so a service that pins the block can change it (ADR 0067). Such an ask never starts a run by itself, since a block may be shared by another organisation and a mode costs money: it fills the composer with the question and turns that mode's chip on, and the person sends it. A mode the chat block does not offer does nothing.
- **The server picks the technique.** `/v1` reads the mode from the definition of the version the caller's entry runs and runs its technique and preset for that turn, in the same conversation. Nothing in the request names them. The run is a capability of its own, `<base capability>.research@<version>` for research and `<base capability>.mode.<id>@<version>` for any other mode, compiled like a variant with the step-flow strategy, registered when first asked for, with the same grants, sharing and decorators as the base it was asked through, and reachable by an API key only when the key reaches the base. It is not listed in `/v1/models` and has no public name. The kernel's turn steering carries the mode the server granted.
- **The same on every conversational entry point.** MCP takes `genai_mode` in a tool's arguments and A2A in a message's `metadata`; both go through the same lookup and cap as `/v1`, and refuse with the same codes.
- **A mode turn may ask first** (amended 2026-12-06). A technique may stop at a plan card before it searches; the `deep-research` technique does, with its scope (ADR 0089). The card is the answer of the mode turn. Its «Start» sends the edited plan as `genai_plan` with the same `genai_mode`, so the run is the same technique and preset and is checked against the cap like any mode turn. The hosted assistant knows which mode a card came from because it asked it; after a reload, a card with a scope (`research` in the plan) starts as the research mode when the service offers it.
- **The cap is per login, service, mode and month.** The priced model calls of mode runs are added up in `research_spend` (tenant of the service, service, login, calendar month in UTC). The research mode keeps the bare service id as its key, so spend recorded before modes still counts; another mode's key is `<service>/<mode id>`. Before a mode turn starts, the server refuses with `429 mode_limit_reached` once the login has spent that mode's `monthlyKr`; other modes are not affected. A caller from another organisation that the service is shared with is counted under the service's owner like anyone else. The check reads the sum; it reserves nothing, so a run that started finishes, and runs started at the same moment can together go past the cap by up to one run each.
- **The alias.** `genai_research: true` is read as `genai_mode: "research"`. Sending both with different modes is refused. On the alias path the refusals keep their old codes, so callers from before modes see no change.
- **Errors.** `400 invalid_mode` when `genai_mode` is not a well-formed mode id (`^[a-z][a-z0-9-]{0,31}$`) or names another mode than `genai_research`, `400 invalid_research` when `genai_research` is not a boolean, `400 mode_off` (`research_off` whenever `genai_research` is sent) when a well-formed id names no mode the service offers, `429 mode_limit_reached` (`research_limit_reached` whenever `genai_research` is sent) when the month's cap is spent.
- **Eval.** Each mode's technique and preset are part of the subject a publishing gate looks runs up by (`definitionSubject`, `answerSubject`), so changing them needs a new passing run. Labels and caps are not part of it.

## Why

A chip keeps the cost and wait visible to the user for one question, and keeps the variant picker for the owner's own alternatives. A list instead of one field lets an owner give any technique a button with configuration only. Binding modes in the definition keeps the technique a decision of the owner, not of whoever calls the API. A cap per login and mode stops one person from spending a service's money on one technique without a ceremony around each run, and keeps a cheap mode usable when an expensive one is spent. Keeping research's spend key and refusal codes means no reset mid-month and no break for existing callers.

## Consequences

- A service needs no variant for a deep research or other per-question technique.
- Model calls on an unpriced model count as nothing toward a cap; an owner should bind modes to priced models.
- Removing or erasing a guest of a hosted app deletes its mode spend rows with its other usage.
- The agent's handoff tool that would use `agentMaySuggest` is not built.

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
- genai_mode picks the mode: `packages/adapter-openai/src/research.test.ts` "genai_mode runs that mode's technique instead of the service's own"
- The alias: `packages/adapter-openai/src/research.test.ts` "genai_research true still runs research"
- Both fields must name the same mode: `packages/adapter-openai/src/research.test.ts` "takes genai_research and genai_mode together only when they name the same mode"
- mode_off: `packages/adapter-openai/src/research.test.ts` "a well-formed mode id the service does not offer is refused with mode_off, not invalid_mode"
- mode_limit_reached: `packages/adapter-openai/src/research.test.ts` "refuses with 429 mode_limit_reached once the cap of the mode is spent"
- The cap is per mode: `apps/api/src/research-turns.test.ts` "a mode is refused as mode_limit_reached once that person has spent its monthly cap, and other modes are unaffected"
- An API key reaches a mode when it reaches the base: `apps/api/src/composition.test.ts` "an API key granted the service runs its modes on /v1, MCP and A2A"
- The research codes stay whenever `genai_research` is sent: `packages/adapter-openai/src/research.test.ts` "keeps the research refusal codes whenever genai_research is sent, with or without genai_mode"
- Research keeps its spend: `apps/api/src/research-turns.test.ts` "research spend recorded before the change still counts against the research mode"
- An unknown mode runs nothing: `apps/api/src/research-turns.test.ts` "a mode the service does not offer is refused"
- The same on /v1, MCP and A2A: `apps/api/src/composition.test.ts` "a mode works the same from /v1, MCP and A2A, with the same cap and refusals"
- Mode ids are unique on the block: `packages/definitions/src/definitions.test.ts` "refuses modes with the same id, a mode named research beside research, and modes on any block but chat"
- One chip per mode: `packages/ui-assembly/src/research-chip.test.tsx` "a chat block's modes each get their own chip, labelled from config"
- The old form still works: `packages/ui-assembly/src/research-chip.test.tsx` "research in the old form still offers the Dyp research chip"
- A block's ask never starts a mode by itself: `packages/ui-assembly/src/research-chip.test.tsx` "a block's ask with a mode fills the composer and never sends by itself"
