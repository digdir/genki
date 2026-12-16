# 0031 Services, variants and ways of working

Status: accepted, 2026-10-12 (partly built; fixed filters per variant, 2026-11-10; ways of working without a dataset, 2026-11-13; recipes and building blocks and their labels, not built, 2026-12-01; «Arbeidsmåte» and «Oppskrift» retired for «Teknikk» in ADR 0084, 2026-12-05; the recipes and building blocks part superseded by ADR 0084, and the text uses «teknikk», 2026-12-06; search before answering on by default for a service with a dataset, 2026-12-16)

Not built yet: the builder assistant panel in the portal's step-flow editor (the API route for step-flow drafts exists), and the read-only diagram on the assistant's proposal cards. "Recipes and building blocks" below was superseded by [ADR 0084](0084-techniques-are-step-flows-with-slots-and-presets.md) before it was built.

Amends 0004, 0007 and 0017. Touches 0026 and 0030. Amended by 0079. Superseded in part by 0084.

## Decision

- **Five nouns.** Portal, console, docs and API texts use one model: a **service** has one or more **variants**; each variant has a **technique**; a fixed technique is a step flow made of **steps**; services use **parts** from the catalogue. The third noun was «Arbeidsmåte» / "way of working" until ADR 0084 retired it for «Teknikk» / "technique".

  | Bokmål   | English   | In the definition                                                |
  | -------- | --------- | ---------------------------------------------------------------- |
  | Tjeneste | Service   | `kind: Service`, `metadata.id`                                   |
  | Variant  | Variant   | `spec.variants[]`, public name `<service>__<variant>`            |
  | Teknikk  | Technique | `strategy: { id, version, config }`, on the service or a variant |
  | Steg     | Step      | `StepFlow.spec.steps[]`                                          |
  | Katalog  | Catalogue | catalogue entries: models, datasets, tools, skills               |

- **"Modus" and "mode" are not used** for a variant in any text a person reads. Field names that already exist (`_mode`, `modes` in key grants) stay.
- **"Agent" has one meaning for owners and end users:** the technique where the model plans and searches by itself, `agent-loop`, shown as "Agent (søker selv)" / "Agent (searches by itself)". Everything else gets another word:
  - the step type `agent@1` is "La modellen søke selv" / "Let the model search by itself";
  - `remote-agent` is "Egen motor" / "Own engine", and its registered plug-in is an engine;
  - a service is never called an agent, and a variant is never called an agent.

  "Agent" stays as a protocol term in the integration screens (A2A, agent card) and in existing API names (`_agent_id`, `agent`, `agentId`, the operator plug-in kind `agents`).

- **Recipes and building blocks (decided 2026-12-01, superseded by ADR 0084 on 2026-12-05).** This was never built as written: the flag `agentBlocks` was never added, recipes became techniques behind the operator-only flag `techniques`, and «Oppskrift» and «Søker selv (klassisk)» are retired. As it was decided: while the flag `agentBlocks` (ADR 0079) is on for the person reading, a way of working is shown as a recipe and its steps, and "Agent" means the `agent@2` block: a model that picks its own tools. A service is still never called an agent, and a variant is still never called an agent. With the flag off, every text stays as above. The labels, all pending a Klarspråk check:

  | Bokmål                | English                      | What it is                                                                |
  | --------------------- | ---------------------------- | ------------------------------------------------------------------------- |
  | Oppskrift             | Recipe                       | A named starting point that expands into blocks, `StepFlow` with `recipe` |
  | Steg                  | Step                         | One building block of a way of working, stored in the service definition  |
  | Agent                 | Agent                        | The `agent@2` block                                                       |
  | Skriver               | Writer                       | The agent's `writer`                                                      |
  | Stoppregel            | Stop rule                    | The agent's `stop`                                                        |
  | Innsats               | Effort                       | The agent's `effort`: «Rask», «Grundig», «Egen»                           |
  | Kildesjekk            | Source check                 | `source-check@1`                                                          |
  | Egen motor            | Own engine                   | `engine@1`, and the `remote-agent` way of working                         |
  | Søker selv (klassisk) | Searches by itself (classic) | Today's `agent-loop`, during the transition                               |
  - **Innsats, not mode.** The rule against "Modus" and "mode" holds. A service may give its own variants titles such as «Sparring».
  - **Steg, not byggekloss.** The console retires «byggekloss» and "building block", and `kind: Block` stays «designelement» in Utforming, so a block in a way of working is a «steg» / "step", the noun above.
  - **Transition labels.** While the flag is on, an existing `agent-loop` way of working is shown as «Søker selv (klassisk)», and the step type `agent@1` keeps «La modellen søke selv». The transition label goes when no service uses `agent-loop`.

- **A variant may have its own technique, including a step flow.** This replaces the rule in 0007 that a variant cannot switch to a step flow. A variant without its own `strategy` uses the service's. Every flow a service can run, from the service, a variant's own strategy, or a variant's `overrides.flow`, is checked at publish like the service-level one: the flow is published, its inputs match the input fields, its tool steps use tools the service lists, and a table output comes only from a flow. The runtime compiles one capability per variant with that variant's strategy, and the builder test run, the playground (`setup.service.variant`) and eval runs (`variant`) can run one named variant.
- **A variant may pin a retrieval filter** (`variants[].filters`, the shape a caller sends as `filters`). It applies to every search the variant makes, a caller's filters are added to it, so a caller can narrow it but not widen it, and publish refuses a field that none of the service's datasets declares or a type the field cannot run. Reading a document by its id is not filtered.
- **A technique that searches needs a dataset; an agent does not.** An `agent-loop` service with no `knowledge.datasets` runs with only its tools and skills: the model is not offered the search, read, rerank, filter or answer tools, gets a system prompt about its tools instead of the knowledge base, and the "search before answering" rule (`noToolCallRetry`) does not apply. With a dataset that rule is on unless the service sets it to `false` (issue 1652; it was opt-in before), and a decline after only lookup tools does not count as having searched. Documents the user attaches go into that prompt as untrusted data, since there is no `generate_response` to give them to. With a dataset nothing changes. Publish refuses a `rag-single-shot` service or variant with no dataset, and a step flow whose steps, or the steps of a subflow it reaches, search or read documents (`retrieve`, `rerank`, `documents`, `read-document`) on a service with no dataset; an unpublished draft may still lack one.
- **Techniques from step flows** (called recipes until ADR 0084). A published `StepFlow` with `spec.listing` (title and "pick this when", in bokmål and English; the old `spec.recipe` is still read) is a technique. `spec.settings` is a JSON Schema for plain settings with the `x-` metadata of 0030; steps read them as `{{settings.<name>}}`, and missing values take the schema defaults. A variant or service fills them in `strategy.config.settings`. Publish refuses a flow whose steps read an undeclared setting, and a service whose settings the schema refuses. `GET /tenants/{tenant}/step-flows/techniques` lists them (`/step-flows/recipes` is kept as a deprecated alias), and the portal's Varianter section offers them, drawn with the shared schema renderer. The platform ships its own built-in techniques (ADR 0084).
- **Digdir shares techniques with every organisation.** Techniques are shared the way skills are: a share decision stored as a config entry (`recipe-share`, scope the platform tenant), not a copy. Only an operator shares or unshares (`PUT`/`DELETE /operator/techniques/shares/{flow}`, with `/operator/recipes/shares` kept as an alias), as an audited admin task with a change reason (0010); only Digdir's own published techniques can be shared, and an organisation keeps its private ones. A flow reference is resolved from the service's own tenant first, then from Digdir's shared techniques, in the same way in the in-memory store, the Postgres store and the runtime. Published definitions are already readable platform-wide under 0022, so no policy changes; writes stay limited to the tenant in context. A variant names an exact version (`flow@N`), so the published service is pinned: a newer version of a shared technique changes nothing until the owner chooses «Oppdater til utgave N» in the Varianter section. Unsharing stops new use (listing, publishing, the assistant), while services already published keep running the version they pinned. The list gives own techniques, then shared ones, with `origin`, and the builder assistant sees the same list.
- **The builder assistant proposes variants and edits step flows.** From a plain sentence it proposes a new variant with a technique and settings, or with a new step flow when no technique fits, as a level-1 change (0026). A new flow travels in the proposal and is published by the portal before the change is applied. Step-flow drafts are a builder target of their own.
- **The owner decides which variants end users can pick** ("Kan velges i chat" / "Can be picked in chat" per variant, `variants[].chat`), and A2A agent cards are named "Service · Variant" (the default variant's card carries the service name alone).
- **`GET /v1/models` names the service and the variant on every row:** `_service`, `_service_title`, `_variant`, `_variant_title`, `_pickable` (always present; `true` when an end user may pick the row in chat: a chat variant of a service exposed for chat, not paused, not an alias) and `_alias_of` (on an alias row, the `id` it points to). `_agent_id`, `_mode`, `_default`, `_chat` and `title` keep their meaning for headless-rag compatibility (0017).
- **Conversation routes accept `service`** (also `service-id`, `serviceId`, `service_id`) as well as `agent` and `agent-id`, and return `serviceId` next to `agentId`.
- **Frontend rule.** A frontend shows "service, then variant" and never presents a variant as a separate service ([frontend contract](../frontend-contract.md)).

## Why

Owners and end users met one concept under four names, and one word with seven meanings. A specialised flow for one service could only be made as a second service, which then showed up in KA's picker as another "agent". A small fixed vocabulary, fields that say which service a row belongs to, and per-variant techniques let an owner say "KA, but annual reports first" and get it as a variant of KA.

## Consequences

- Ids and YAML keys are unchanged. Existing definitions stay valid, and `variants[].overrides.flow` keeps working; it is now checked at publish.
- The new `/v1/models` fields are additive. KA and other frontends can group by `_service` and offer `_pickable` rows as variants; until they do, nothing changes for them. The `/v1/models` parity scenario compares the whole row, so it now sees the new fields as well as `_chat`.
- Validation and problem texts say "variant" in bokmål and English. headless-rag's compatibility error texts (`Agent not found`, `API key cannot use mode`) stay as they were.

## Verified by

- A variant can narrow a pinned filter but not widen it: `apps/api/src/composition.test.ts` "applies a variant fixed filter to every chunk search, and lets a caller narrow it but not widen it"
- Every model row names its service and variant: `apps/api/src/composition.test.ts` "names the service and the variant of every /v1/models row, so a frontend can group variants under their service"
- Only chat variants are pickable: `apps/api/src/composition.test.ts` "marks as _pickable only the chat variants of a chat service, never a non-chat variant or an alias"
- An agent without a dataset has no search tool: `packages/strategy-agent-loop/src/agent-loop.test.ts` "an agent-loop service without a dataset runs with its tools and no search tool"
- Retired words stay out of the catalogues: `apps/portal/src/i18n/retired-words.test.ts` "never uses a retired word in the bokmål catalogue"
