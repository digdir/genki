# 0079 Agentic building blocks and recipes inside a service

Status: superseded in large part by [ADR 0084](0084-techniques-are-step-flows-with-slots-and-presets.md), 2026-12-06 (partly built; `agent@2`, `source-check@1` and recipes as techniques built in ADR 0084, 2026-12-04; «Oppskrift» retired for «Teknikk» in ADR 0084, 2026-12-05). Accepted 2026-12-01

Superseded in large part by [ADR 0084](0084-techniques-are-step-flows-with-slots-and-presets.md). Recipes became techniques, and «Oppskrift», «Fast oppskrift» and «Lagre som oppskrift» are retired. The flag `agentBlocks` was never added: techniques sit behind the operator-only flag `techniques`. Inline steps in a service, the five starting points and the console's recipe library were not built as written below. `source-check@1` is not in every technique, and a technique without it needs no reason: ADR 0084's fixed guarantees check that a cite exists, not that it supports the claim. The operator lock `answers.sourceCheckRequired` was never built. What still holds: the `agent@2` and `source-check@1` blocks, built under ADR 0084.

Amends 0006, 0028, 0031 and 0050. Touches 0007, 0026, 0037, 0071, 0072, 0078 and 0080.

## Context

How a service works is one way of working per variant (ADR 0031), chosen from six strategies in code (`packages/composition/src/runtime.ts:802-816`). Only `step-flow` is built from blocks. `agent-loop` is a closed box with about 25 settings, and the step `agent@1` runs it with an untyped config (`packages/strategy-step-flow/src/blocks/control.ts:62-66`). Owners get recipes only for fixed flows, and the way of working sits under Avansert. An expert who wants another agentic way of working leaves genki through `remote-agent` and loses its search, citations and source check (ADR 0028). The service is what people build, so how it works is chosen inside the service, not in a separate agent record.

## Decision

### The service holds its blocks

- **No new definition kind.** Service, variant and way of working stay as in ADR 0031. There is no `Agent` kind.
- **A way of working is a list of building blocks stored in the definition.** `step-flow` takes inline `steps` as an alternative to `flow`, exactly one of the two (`stepFlowConfig`, `packages/strategy-step-flow/src/runtime.ts:33-40`), with the step schema of `StepFlow` (`packages/definitions/src/schema.ts:303-360`). A variant holds its own steps the same way. A shared flow can still be pinned by `flow` or as a `subflow` step.
- **YAML is the same definition.** The portal form, the block editor, the API and YAML read and write the same steps. No editor holds anything the others cannot show.

### Recipes

- **A recipe is a named starting point that expands into blocks.** It is a published `StepFlow` with `spec.recipe` (ADR 0031). Picking one copies its steps and default settings into the service or the variant and records the source in `config.recipe` (`<id>@<N>` and its origin), so the portal can say «Basert på Forskningsassistent, 3 endringer».
- **Five starting points come first,** when a service is created and in each variant. «Fast oppskrift» lists the fixed recipes, and «Egen motor» asks for the engine:

  | Bokmål              | English               | Blocks                                                                                                               |
  | ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------- |
  | Enkelt svar         | Simple answer         | `model@1`, `source-check@1`                                                                                          |
  | Svar fra dokumenter | Answer from documents | `retrieve@1`, `rerank@1`, `synthesize@1`, `source-check@1`, `answer@1`                                               |
  | Forskningsassistent | Research assistant    | `agent@2` with its tools, writer, stop rule and effort, then `source-check@1`                                        |
  | Fast oppskrift      | Fixed recipe          | The steps of a chosen fixed recipe, the platform's three (ADR 0031) or the organisation's own, with `source-check@1` |
  | Egen motor          | Own engine            | `engine@1` (ADR 0080), then `source-check@1`                                                                         |

- **A newer recipe version changes nothing by itself.** «Oppdater til versjon N» shows the new version's changes beside the owner's own and applies only what the owner picks, as a service publish.
- **Own recipes.** «Lagre som oppskrift» publishes the service's blocks as a `StepFlow` with `spec.recipe`, private to the organisation. Sharing with everyone stays an operator task with a reason: an operator copies it into the platform's recipes and shares it (`PUT /operator/recipes/shares/{flow}`, ADR 0031).

### Agentic work is a set of blocks

`agent@2` is a model that picks its own tools in a loop. Its params are typed and checked at publish. `agent@1` stays as it is.

| Block        | Param            | For the owner                                                                      | Runs as today's `agent-loop`                                                                                 |
| ------------ | ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Agent        | `instructions`   | What it should do                                                                  | `instructions`, `promptSections` (ADR 0068)                                                                  |
| Tools        | `tools`          | What it may use: search, read, plan, rerank, filters, granted tools, pinned skills | the six built-ins (`packages/strategy-agent-loop/src/tools.ts:1217-1238`), `spec.tools`, `spec.skills`       |
| Writer       | `writer`         | How the answer is written                                                          | `model.roles.synthesis`, `generationPrompt`, `synthesisTemperature`, `synthesisMaxTokens`, `citeBy`          |
| Stop rule    | `stop`           | When it stops looking                                                              | `maxIterations`, `budget.*`                                                                                  |
| Effort       | `effort`         | «Rask», «Grundig» or «Egen» (`fast`, `deep`, `custom`)                             | `effort: low` or `high` (reasoning effort on agent turns, thinking counted in their cap); `custom` sets none |
| Source check | `source-check@1` | Every claim checked against what was read                                          | The verifier of ADR 0078 (`verification: final`)                                                             |

- **Every other `agent-loop` key goes in `advanced`,** with the same validation as `agentLoopConfig` (`packages/strategy-agent-loop/src/index.ts:173-209`), so any valid `agent-loop` config can be held as blocks.
- **Publish refuses what the loop cannot honour yet:** a built-in tool switched off, a per-tool description. Each comes with the loop change that gives it a key, defaulting to today's behaviour.
- **Fixed steps around the agent are ordinary steps,** such as `classify@1` before it or `approval@1` after it.

### The source check

- **`source-check@1` is in every recipe.** It checks each claim in the answer against the excerpts this run read, with the per-claim verifier and abstain policy of ADR 0078 (`verification: final`, `abstain.partial: gaps | not-covered`). Where the service has no sources, it checks only that the answer cites nothing it was not given. For an own engine, a source the engine did not read through `knowledge.read` counts as unchecked (ADR 0080).
- **Switching it off or removing it takes a reason,** stored with the publish (`off: { reason }`) and shown on the service.
- **An operator can lock it on** for an organisation, or for named services, with the tenant-level `operatorOnly` setting `answers.sourceCheckRequired` (`{ services: string[] }` or `all`). This amends ADR 0006, which lists it beside the cost limits. Publish then refuses removing it or switching it off in any variant, and refuses a classic way of working in a locked service. A service is locked once it runs on steps; Kunnskapsassistenten is locked at its switch.

### Three levels

1. **Pick a recipe.** «Hvordan skal tjenesten jobbe?» comes right after the service's purpose, with the five recipes.
2. **Adjust blocks in plain words.** Each block says what it does in one sentence and offers a few choices. Model choices and `advanced` sit behind «Avansert».
3. **Compose your own.** Add, remove and reorder blocks, put fixed steps around the agent, and save the result as a recipe for the organisation. An operator can copy it into the platform's shared recipes.

The builder assistant proposes at all three levels (ADR 0026).

### Experts' own code

- **Own code is a block or a tool behind a contract,** never code inside genki (ADR 0028, ADR 0043): `tool@1`, an external step block with declared input and output schemas, or `engine@1` for a whole turn.
- **The blocks around it still apply:** search with the caller's rights, cost caps, audit and the source check. With the run toolbox (ADR 0080), its model calls, searches and tool calls go through genki too.

### Portal and console

- **The portal is for owners:** the recipe picker and blocks in the service's Oppsett, and the organisation's own recipes in Integrasjoner, Arbeidsflyter (ADR 0050).
- **The console is for operators:** the shared recipe library (share, unshare, which services pin each version), the blocks and ways of working in use, and the source check locks. `/operator/building-blocks` already returns strategies and blocks with their users.

### Built beside, then switch

- **Nothing published changes.** Today's strategies, `agent@1` and pinned flows keep working. The portal shows an existing way of working as its nearest recipe, marked «klassisk», until the owner moves it to blocks.
- **The flag `agentBlocks`** (ADR 0071, self-service, owner the lab) gates authoring inline steps, `agent@2`, `source-check@1`, `engine@1` and the recipe picker. A published service runs whatever anyone's flag says.
- **Agent loop changes are built beside `agent-loop`,** reached only through `agent@2` while the flag is on.
- **A live service is compared before any switch,** with Kunnskapsassistenten first. A variant built from blocks is published to the service's test edition beside the live default. It becomes the default only when the fixed genki-test scorecard passes and no golden criterion regresses, claim support rate and citation precision first, judged with `pairedBootstrap` (`packages/eval/src/stats.ts:59`). Rollback is the previous service version.

## Why

- **The service is the unit.** ADR 0031 already says a service or a variant is never called an agent. A separate agent record would be a second thing to version, share, gate and explain. Turned down: `kind: Agent` run through an `agent-ref@1` strategy, the first draft of this record.
- **One definition, several editors.** The market moved there in 2026 (Agentforce Agent Script, Dify DSL, AgentCore harness), and canvases as the source of truth were retired (OpenAI Agent Builder, Flowise).
- **Recipes that expand, not hide.** The owner sees what the recipe chose, can change it, and never ejects from the simple editor.
- **Agentic work as blocks** lets an expert change tools, writer, stop rule and checks inside genki instead of leaving through `remote-agent`.
- **A source check by default** makes "verifiable" a block that is there unless someone turns it off with a reason.
- **Inline steps, not a flow per service.** A flow per service would be the separate record again under another name. Shared logic lives in recipes and subflows.
- **Turned down:** a new strategy id per recipe (more engines, none composable); free code in blocks (the Langflow code execution advisories of 2026); keeping the way of working under Avansert (owners inherit `single-call` without choosing).

## Consequences

- Built in ADR 0084: `agent@2`, `source-check@1`, and recipes as techniques (step flows with slots and presets) that a service binds by `flow`, `preset` and `fills`.
- Not built: inline `steps` and `config.recipe` in `stepFlowConfig`, `engine@1`, `answers.sourceCheckRequired` and its line in ADR 0006, the flag, the five platform recipes, the recipe picker and block editor in the portal, and the recipe library in the console.
- Publish checks inline steps as it checks a pinned flow (ADR 0031): inputs, tool grants, settings, a dataset for search steps, and the models it names (`modelsNamedIn`, `apps/api/src/model-access.ts:28`, learns to read inline steps and `agent@2`).
- Tests state the rules, for example `inline steps run like the same steps in a pinned flow`, `publish refuses an agent@2 param the loop cannot honour yet`, `publish refuses switching off or removing the source check without a reason`, `publish refuses removing a locked source check`, `a newer recipe version changes no service until the owner updates`.
- The claim support and citation precision graders are not on main yet. The switch waits for them.
- Owners see the labels in ADR 0031, pending a Klarspråk check.
- `docs/development.md`, `docs/bring-your-own-logic.md`, the API description and the component pages change in the pull requests that build each part.

## Verified by

- The agent@2 block builds the agent-loop config: `packages/strategy-step-flow/src/techniques.test.ts` "agent@2 turns its typed params and slot fills into the agent-loop config"
- The source-check@1 block keeps only supported claims: `packages/strategy-step-flow/src/techniques.test.ts` "source-check keeps only the claims the sources support, cites them and says how many it removed"
