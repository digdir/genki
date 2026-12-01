# 0079 Agent is a definition kind

Status: accepted, 2026-12-01 (not built)

Amends 0031. Touches 0004, 0007, 0028, 0071 and 0080.

## Context

A service owner who wants "the agent, but with these tools and this model" today edits the `agent-loop` config inside a service or variant. The same agent cannot serve two services, cannot be versioned or tested on its own, and cannot be swapped for a team's own engine without editing the variant's whole strategy. Owners, developers and operators asked for one thing they can list, version, test and observe. The service stays the product: end users reach a service, and its variants decide how an answer is made (ADR 0031).

## Decision

### The kind

- **`kind: Agent` is a definition kind** beside `Service`, `StepFlow`, `Skill` and `Block`: `definitionKinds` (`packages/definitions/src/schema.ts:524`) gets `Agent`. It is stored, versioned, published and listed like `Skill` (`skillSpec`, `schema.ts:382-415`): immutable versions with environment pointers (ADR 0004), a YAML tab, and the admin-mcp `validate_definition` and `publish_definition` path.
- **Two runtimes, one kind.** `spec.runtime` is a discriminated union on `kind`:
  - `genki`: genki runs the agent with its own loop.
  - `remote`: the team's own engine runs it ("Egen motor", ADR 0031), with `endpoint` or `engine` (the id of a registered agent plug-in; mutually exclusive, as in `packages/strategy-remote/src/config.ts:48-51`), `send`, and `contract` (`remote-agent/v1` by default, `remote-agent/v2` for the run toolbox in ADR 0080).
- **Fields.** `description` (bokmål and English), `runtime`, and for `genki` only: `instructions`, `languageInstructions`, `effort`, `tools.builtin`, `guards`, and the advanced `loop` block. For both runtimes: `tools.catalogue`, `knowledge`, `skills`, `models`, `testset`, and `x-` extension keys. Validation refuses a genki-only field on a remote Agent. The key-by-key mapping is below.
- **Readers and memory are not fields of v1.** The «Lesere» row (read-only subagents) and the «Minne» row come with their own records and map onto their own `agent-loop` keys when they exist. Memory is declared on the Service (`spec.memory`), the one additive exception to "the Service schema does not change".

### The `agent-ref@1` strategy

- **A variant points at an Agent by strategy, not by a new Service field.** A variant already has its own `strategy` (`schema.ts:71-86`). The new strategy `agent-ref@1` takes `config: { agent: <ref>, overrides? }`. The Service schema does not change.
- **The reference names an exact version and, for a shared Agent, its owner.** `ka-research@3` resolves only in the service's own tenant. A shared Agent is named with its owner, `<owner-orgnr>/<id>@<N>`, and resolves only there and only while shared, the way Digdir shares recipes (ADR 0031). A tenant's own Agent can therefore never shadow a shared one, and a pinned service never changes without a service publish.
- **It resolves at run time,** as step flows do (`packages/composition/src/runtime.ts:780-791`): compile stays pure (`packages/definitions/src/compile.ts:64-76`).
- **It maps, then runs today's strategy.** For `runtime: genki` the adapter maps the Agent onto an `agent-loop@1` config; for `runtime: remote` onto a `remote-agent@1` config. There is no second loop: every loop fix lands once in `agent-loop` and both paths get it.
- **Wrappers run once and see the target.** `agent-ref@1` is registered with the kernel but is not itself wrapped. It resolves and maps, then runs the target through the same wrapper chain a service on that target gets today (`withDocumentScope`, `wrapStrategy`, `withHooks`, `withSourcesSetting`, `guardStrategy`, `withSettings`; `runtime.ts:817-845`). Settings, guardrails, hooks, sources setting and document scope therefore apply exactly once, and `withSettings` writes into the mapped config because it sees `agent-loop`, not `agent-ref` (`packages/composition/src/settings-runtime.ts:128-135`, `:282`). Inside the chain the target is the unwrapped strategy object, as step flow calls `agentLoop` (`runtime.ts:795`).
- **Every map keyed on a strategy id learns `agent-ref`,** or parity is lost silently:
  1. settings targets (`settings-runtime.ts:131-133`): covered by running the chain on the target id, above;
  2. `strategyModelNeeds` (`runtime.ts:210-217`): publish checks the needs of the resolved target (`tools` and `json-schema` for `genki`, none for `remote`);
  3. `strategyInputSchemas` (`apps/api/src/composition.ts:759-762`): the `/v1` input schema is the target's;
  4. the schema labels (`apps/api/src/schemas.ts:104-111`) and the strategy catalogue entry (`apps/api/src/strategy-catalogue.ts:166`) get an `agent-ref` entry;
  5. the portal's cost guess (`apps/portal/src/screens/services/Builder.tsx:1181`) and agent check (`apps/portal/src/data/services.ts:1441`) treat an `agent-ref` to a `genki` Agent as an agent.
- **Overrides.** `config.overrides` is a deep merge over `effort`, `models` and `guards.caps` only. A variant's own `overrides` are spread shallowly into the strategy config at compile (`compile.ts:70-74`); publish refuses a non-empty variant `overrides` on an `agent-ref` variant, so the two never mix.
- **The mapped config is validated at publish.** Publish validates `strategy.config` against the strategy's schema (`packages/definitions/src/store.ts:69-70`), which for `agent-ref` is only `{ agent, overrides }`. Service publish therefore also resolves the Agent, maps it with the variant's overrides, and parses the result with `agentLoopConfig` or `remoteAgentConfig`, so a mapping error is a publish refusal, not a run-time failure.

### Mapping a `genki` Agent onto `agent-loop@1`

`agentLoopConfig` (`packages/strategy-agent-loop/src/index.ts:173-209`) has 17 keys. Each has a row. The `loop` block on the Agent is `agentLoopConfig` without the keys that have a first-class field, with the same validation, so any valid `agent-loop` config can be held by an Agent and a new `agent-loop` key is carried there until an amendment gives it a first-class field.

| `agentLoopConfig` key                                                                        | Agent field                 | How                                                          |
| -------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------ |
| `instructions`                                                                               | `instructions`              | Same shape (`packages/port-model/src/instructions.ts:11-18`) |
| `languageInstructions`                                                                       | `languageInstructions`      | Same shape                                                   |
| `promptSections` (`role`, `reasoning`, `workflow`, `gate`)                                   | `loop.promptSections`       | Carried; the layered prompt of ADR 0068                      |
| `generationPrompt`                                                                           | `loop.generationPrompt`     | Carried                                                      |
| `budget.searches`, `budget.reads`, `budget.readChars`, `budget.chunksPerRead`                | `loop.budget.*`             | Carried                                                      |
| `budget.seconds`                                                                             | `guards.caps.seconds`       | Same bounds, 10 to 600 (`index.ts:186`)                      |
| `maxIterations`                                                                              | `loop.maxIterations`        | Carried; an `effort` preset sets it once presets exist       |
| `temperature`                                                                                | `loop.temperature`          | Carried                                                      |
| `synthesisTemperature`                                                                       | `loop.synthesisTemperature` | Carried                                                      |
| `synthesisMaxTokens`                                                                         | `loop.synthesisMaxTokens`   | Carried                                                      |
| `evaluatorTemperature`                                                                       | `loop.evaluatorTemperature` | Carried                                                      |
| `noToolCallRetry`                                                                            | `loop.noToolCallRetry`      | Carried                                                      |
| `noAnswerText`                                                                               | `guards.noAnswerText`       | Same shape                                                   |
| `instructionsInAnswer`                                                                       | `loop.instructionsInAnswer` | Carried                                                      |
| `citeBy`                                                                                     | `loop.citeBy`               | Carried                                                      |
| `sources`                                                                                    | `loop.sources`              | Carried                                                      |
| `search` (`titleOverlapWeight`, `strategyQuota`, `autoReadTopK`, `displayLimit`, `snippets`) | `knowledge.search`          | Same shape                                                   |
| `ablate`                                                                                     | `loop.ablate`               | Carried; for evaluation only                                 |

The rest of the `agent-loop` runtime config (`index.ts:211-221`) comes from the service and the Agent together:

| Runtime config                                           | Comes from                                                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `model.primary`                                          | Agent `models.agent` if set, else today's: the variant's model or the service's (`compile.ts:68`)          |
| `model.roles.synthesis`                                  | Agent `models.writer` if set, else the service's role                                                      |
| `model.roles.planner`, `.judge`                          | Agent `models.planner`, `models.judge` if set, else the service's role                                     |
| `model.fallback`, `model.residency`                      | The service, unchanged                                                                                     |
| `tools`                                                  | Agent `tools.catalogue`, each granted by the service                                                       |
| `skills`                                                 | Agent `skills` when it lists any, else the service's                                                       |
| knowledge, datasets, retrieval settings, variant filters | The service, unchanged (`retrieval.maxPerDocument` and the other retrieval settings stay service settings) |

Agent fields with no `agent-loop` key yet take only their default, and publish refuses any other value until the loop has the key: `effort` other than `custom` (until the effort presets exist), `tools.builtin.<name>.on: false` and per-tool descriptions or examples (the six built-ins in `packages/strategy-agent-loop/src/tools.ts:1217-1224` are always offered today), `guards.abstain`, `guards.verifier`, `guards.caps.tokens` and `guards.caps.costNok`, and `models.verifier`, `models.router` and `models.reader` (`sessionFor` knows only synthesis, planner and judge, `index.ts:162-171`). Each comes with the loop change that gives it a key, defaulting to today's behaviour.

A `remote` Agent maps `endpoint`, `send` (with `metadata`) and `contract` one to one, and `engine` to `agent` in `remoteAgentConfig`. `contract` is a new optional key in `remoteAgentConfig`, `remote-agent/v1` when absent.

### «Lag agentvariant» refuses rather than drops

"Lag agentvariant" copies an `agent-loop` or `remote-agent` variant into a new Agent draft and adds a hidden variant that points at it; the original variant is never changed. With the `loop` block every valid `agent-loop` config copies without loss. If the source holds a key with no row in the tables above, or a non-empty variant `overrides`, the copy is refused with `422` `urn:genai:problem:agent-copy-unmappable` naming each key. It never drops one.

### Needs flow up, grants flow down

- **An Agent declares what it needs:** catalogue tools, whether it needs knowledge, its search settings, pinned skills and a model per role.
- **The service grants:** datasets (`spec.knowledge`), tools (`spec.tools`), skills and models. One Agent can therefore serve two services with different datasets.
- **The model grant is the models the service names.** The Agent picks within the list `modelsNamedIn` (`apps/api/src/model-access.ts:28`) returns for the service: `spec.model.primary`, `fallback`, `roles` and the variants' `model`. Service publish refuses an Agent model outside that list. Tenant model access (`tenantModelRefusal`, `model-access.ts:73`) and the service's residency ceiling apply to the Agent's models, as to the service's. The Agent's pick wins inside the grant; with no pick, today's model applies.
- **The check runs at service publish,** in the API, as the skill check does (`packages/definitions/src/store.ts:184-200`): every catalogue tool the Agent needs is in `spec.tools`, every tool its skills use is too, a knowledge need has at least one dataset, every model is granted. Agent publish checks only that the Agent is valid on its own.
- **The service draws the outer line and can only narrow.** Residency, baseline guardrails, budget caps and the variant's fixed filters come from the service. Tools and the toolbox act with the caller's rights, never the owner's, and the tenant always comes from the verified principal.

### Versions and the gate

- **Services pin `agent@N`.** A new Agent version changes nothing until the owner chooses "Oppdater til versjon N", which is a service publish and passes the service's gate.
- **Agent publish runs no model.** Its unit cases (`testset`, the Skill shape) run only from a priced run button the owner presses, which is the approval.
- **The gate can be scoped to a variant.** Today the gate subject is a hash of the whole service spec (`apps/api/src/definition-subject.ts:17-23`) and runs are looked up by it (`packages/eval/src/gates.ts:219-235`), so any edit to any variant orphans earlier runs. A gate entry (`packages/eval/src/schema.ts:179-189`) gets an optional `variant`. With it, the subject is a hash of that variant's compiled capability, including the resolved Agent's owner, id and version, and eval runs of that variant record it. Without it, the subject is today's whole-service hash: behaviour does not change for any existing gate.
- **The first publish is not gated** (`apps/api/src/composition.ts:1847`). A new service whose default variant is an `agent-ref` goes live ungated, as any new service does today.
- **A change reason is required** for an Agent publish and for a service publish that changes a variant's Agent, only while `agentRecords` is on for the publisher.

### Flags

- **`agentRecords`** (`packages/contracts/src/flags.ts`), self-service, owner the lab: the Agent routes, screens, "Lag agentvariant", the builder target and the transition labels of ADR 0031. The key is not `agents`, which already names the operator plug-in kind and `input.agents` (`runtime.ts:815`). Authoring routes sit behind `requireFlag(mounted, 'agentRecords')`; reads and the run do not, so a published `agent-ref` variant serves its callers whatever anyone's flag says.
- **`ownEngines`**, operator only: publishing a `remote` Agent, a service that references one, and the run toolbox of ADR 0080. A tenant admin cannot turn it on.

### API

Routes mirror Skill (`apps/api/src/skills.ts`), behind `agentRecords`: `GET`/`POST /tenants/{tenant}/agents`, `GET`/`PUT .../agents/{id}/draft`, `POST .../agents/{id}/publish` (reason required), `GET .../agents/{id}/versions[/{n}]`, `POST /tenants/{tenant}/agents/validate`, `GET .../agents/{id}/usage` (services, variants and flows that pin it), and for a remote Agent `POST .../agents/{id}/contract-test` (ADR 0080). `GET /operator/agents` lists every Agent across tenants, config metadata only. admin-mcp gets `list_agents` and `get_agent`.

Conversations keep `agentId` meaning the service (ADR 0017 parity). A run gets a new field `doer: { kind, id, version }` naming the Agent that answered.

### Built beside today, then switch

- `agent-loop@1`, the classic strategies, step flows and the `agent@1` flow step are unchanged. `agent-ref@1` is new beside them.
- **A hidden KA variant.** KA gets a variant `agent` with `chat: false` that runs an Agent copied from the live default's config. Parity comes first from a recorded-run equality test with settings and hooks active (no model cost), then from a golden smoke against `default`.
- **Switch-over criterion.** `agent` becomes KA's default only when the fixed genki-test scorecard passes and no golden criterion regresses, judged with `pairedBootstrap` (`packages/eval/src/stats.ts:59`). Claim support rate and citation precision are the primary criteria, because KA promises transparent, verifiable and correct answers. One publish with a reason makes `agent` the first variant, renames the old default `klassisk` with `chat: false`, and adds an alias for the old public name (`variants[].aliases`, `schema.ts:84`). Rollback is the previous service version.
- **Retirement follows use, never a date alone.** `klassisk` goes after two weeks with no traffic; other `agent-loop` and `remote-agent` services are offered "Lag agentvariant"; `agent-loop` is hidden from the catalogue at zero use; `agentRecords` is removed by its `removeBy`.

## Why

- **One kind, two runtimes,** gives one registry, one test path, one version compare, one gate and one toolbox. A team that wants to swap genki's loop for its own engine changes one variant, and its frontend stays the same. A separate `Engine` kind would double the screens and the registry; a view over Service would leave nothing to version or share.
- **An adapter, not a second loop.** Mapping onto `agent-loop` makes parity provable at no model cost and keeps every loop fix in one place. A second implementation would drift from the first within weeks.
- **A strategy, not a Service field.** Variants already choose their strategy, and compile, publish and the runtime already handle per-variant strategies (ADR 0031). Nothing in the Service contract has to change.
- **Wrappers outside the adapter, not inside.** Wrapping `agent-ref` itself would make `withSettings` see `agent-ref` and skip the platform and tenant settings, and wrapping both would run hooks and guardrails twice.
- **The `loop` block** keeps the Agent kind small for owners while holding every key a real service uses; without it the KA copy and "Lag agentvariant" would lose settings.
- **Explicit owners for shared Agents,** because "own tenant first, then shared" lets a tenant's later publish change what a pinned service runs without a publish or a new gate subject.
- **Turned down:** `agents` as the flag key (collides with existing names); a self-service flag for remote engines (a tenant admin could hand a run toolbox to any endpoint before its security review); running unit cases at Agent publish (a model cost with no priced approval); defaulting remote Agents to `remote-agent/v2` (a copied variant would change what an existing engine receives).

## Consequences

- Not built: all of it. The kind, the routes, `agent-ref@1`, the mapping, the publish checks, the variant-scoped gate, `doer`, both flags and the KA variant are new code.
- New code must keep each strategy-keyed map in the list above in step with `agent-ref`, and a test states each: `an agent-ref variant gets the tenant's agent-loop settings`, `publish refuses an agent model the service does not name`, `publish refuses an Agent field the loop cannot honour yet`, `lag agentvariant refuses a key it cannot map`, `a tenant's own agent never shadows a shared one`, `a gate without a variant keeps the whole-service subject`.
- The claim support and citation precision graders are not on main yet; the switch waits for them.
- Owners see the labels decided in ADR 0031, pending a Klarspråk check.
- `docs/development.md`, the API description and the component pages change in the pull requests that build each part.
