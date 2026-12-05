# 0084 Techniques are step flows with slots, presets and fixed guarantees

Status: proposed, 2026-12-04 (partly built; the portal behind `techniques`; «teknikk» the only word for how a service answers, built, 2026-12-05)

Left: holding streamed text until the guarantees have judged the answer, own code inside genki, a technique bound to a service by recipe share without a copy, slot options the runtime cannot honour yet (`plan-covered@1`, `ledger@1`, `injection-screen@1`), and the switch of any live service to a technique.

Amends ADR 0031 and ADR 0079. Builds on ADR 0003 (evaluation gates), ADR 0031 (ways of working), ADR 0043 (no code in the platform) and ADR 0083 (Katalog).

## Context

ADR 0079 decided that how a service works is chosen inside the service, from recipes and agentic blocks, and that `agent@2` and `source-check@1` replace the closed `agent-loop@1` box. It left open how a recipe is stored, versioned, shared, changed one part at a time and proven no worse than what it replaces. A technique is that recipe: a named way of working an organisation can copy, change step by step and bind a service to.

## Decision

- **One word: «teknikk» / "technique".** For an owner: a technique is the steps a service follows to make its answer, which you can copy and change one step at a time. Every text a person reads (portal, console, API messages, docs) uses this word for how a service answers. «Arbeidsmåte» / "way of working" (ADR 0031) and «oppskrift» / "recipe" (ADR 0031, ADR 0079) are retired there. The built-in strategies (`single-call`, `rag-single-shot`, `agent-loop`, `step-flow`, `remote-agent`) are shown as built-in techniques, and a `StepFlow` with `spec.recipe` is shown as a technique. The console's model API descriptors (ADR 0049) are «API-beskrivelse» / "API description". Code identifiers, API fields and routes (`strategy`, `spec.recipe`, `/step-flows/recipes`) keep their names. The portal and console retired-word tests fail on either old word in any form.
- **A technique is a `StepFlow` with `spec.technique`**, not a new kind. It has a `purpose`, open `slots`, at least one `preset` and `testSets`. It reuses the definition store, versions, seeding and the step-flow runtime. A flow without `spec.technique` runs as before.
- **Slots.** A step may be `slot: { id, iface, default }`, filled from a small registry of interfaces (`Verifier@1`, `RoundCheck@1`, `StopRule@1`, `ContextPolicy@1`, `ToolResultFilter@1`, `Reranker@1`) in `packages/definitions/src/technique.ts`. `agent@2` steps and `subflow` steps take `fills`. Each option says whether the runtime honours it; publish and compile refuse an option that is not honoured.
- **Presets.** A preset may switch steps `off`, set step params and flow settings, pick models per role, set a budget (`seconds`, `kr`) and a residency. A service binds with the existing step-flow strategy: `config: { flow: <id>@<n>, preset, fills }`.
- **Guarantees are fixed and enforced on the server.** `citations@1`, `not-covered-without-sources@1`, `model-gate@1`, `residency@1`, `untrusted-tool-output@1`, `failure-visible@1` and `budget@1` apply to every run bound to a technique. One strategy wrapper (`withGuarantees`, `packages/composition/src/guarantees.ts`) checks citations and not-covered answers, the preset's budget and residency, and that every step says how it ended. It runs inside the organisation's sources setting, so hiding sources does not turn answers into refusals. `model-gate@1` and `untrusted-tool-output@1` are the platform's model gate and the step-flow runtime's wrapping of tool output, which every run already has. The wrapper judges the final result: text streamed before it is not held back. A definition that names or drops a guarantee is refused. Runs not bound to a technique pass through unchanged. A technique runs as a subflow only inside another technique, so a plain flow cannot run one outside the guarantees.
- **Publish checks the binding.** Service publish refuses a preset the technique lacks, a fill for a slot that is not open or not honoured, and a preset model the service is not granted. Technique publish refuses a preset model that is not released or belongs to another organisation, and a preset that makes a step's params invalid (`techniques` module `checkPublish`, `checkTechnique`).
- **Digdir and own.** Techniques in the platform tenant are Digdir's: every organisation reads them, none writes them. To change or bind one, an organisation copies it (`origin` records the source) and may later take updates from it. A technique marked `ownOrganisationOnly` is seen only by its own organisation, even in the platform tenant; no other organisation can name it as an origin or take updates from it.
- **API.** `/tenants/{tenant}/techniques`: list, read, versions, slots, copy or blank, save a version (`if-match` and a change reason), update from origin, rollback, archive (refused while in use) and compile preview. Writes need `manage-services` and are audited (`platform.technique.*`). Katalog lists techniques as kind `technique`.
- **Binding in the portal.** On the service page, «Bytt teknikk» binds the test edition to a technique; a Digdir technique is copied first. The change is a draft change, published like any other.
- **Golden set gate.** A technique is proven by the service's existing evaluation gates (ADR 0003): the service that binds it lists the golden set in `spec.evaluation`, and publish runs the gate against the edition in use. `testSets` on the technique names the sets it is meant to pass; it is not a gate on its own.
- **Own code stays outside.** A technique step that runs an organisation's own code calls it as an external endpoint through `tool@1` or `remote-agent@1` (ADR 0043). The portal hides code tiers against a real API.

## Why

A new kind would touch every switch over `Definition['kind']` and repeat versioning, sharing and seeding that step flows already have. Slots make one part swappable and measurable at a time, so an improvement is one fill or preset change judged on its own. Fixed guarantees mean the flexibility cannot cost the answer its sources, its model gate or its budget. Copy-first keeps tenant isolation simple: runs only read their own tenant's flows or recipes shared on purpose.

Turned down: guarantees as optional preset fields (a cheaper preset could drop citations), and running organisation code in the platform (ADR 0043).

## Consequences

- Built: the schema, slot registry and compile; `agent@2` and `source-check@1`; preset and fill resolution in the step-flow runtime; `withGuarantees`; the evidence ledger in the run timeline; the API; the portal against the API (behind the `techniques` flag; the API and runtime act only on step flows with `spec.technique`); the seeded Digdir techniques and copies of the shipped flows.
- Tests state the rules, for example `agent@2 with classic fills sends the same model requests as agent-loop`, `withGuarantees is a no-op for a service without a technique`, `a tenant cannot write a Digdir technique`, `refuses a service whose preset names a model the service is not granted`, and `a technique for its own organisation only is hidden from every other organisation`.
- Not built: the slot options marked not honoured; binding a Digdir technique without a copy; the golden set imported into the platform for a service that binds a technique.
- No live service is bound to a technique. Switching one needs its evaluation gates and an owner's publish.
