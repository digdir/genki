# 0080 Run toolbox for own engines and external blocks

Status: accepted, 2026-12-01 (not built)

Amends 0028, 0043 and 0047. Touches 0010, 0015, 0071, 0072 and 0079.

## Context

A remote engine today gets one request and sends one reply (`remote-agent/v1`, `packages/strategy-remote/src/contract.ts:9-63`). Everything it does in between is outside genki: its model calls skip the model gate, its usage is what it says it used (`packages/strategy-remote/src/index.ts:186` charges the reply's `usage`), and it can only search genki's knowledge with a credential of its own, not with the caller's rights. A team that brings its own code as an `engine@1` block («Egen motor») or an external step block (ADR 0079, ADR 0028) should keep genki's guarantees where genki can keep them, and be told plainly where it cannot.

## Decision

### The platform block

- **`remote-agent/v2` adds one optional block to the request,** `platform`. `remote-agent/v1` stays valid and unchanged. An engine gets `v2` only when its `engine@1` block says `contract: remote-agent/v2`, and only over `protocol: http`. An external step block gets the same `platform` block on its call when its registration says so, and declares `uses` there; the step can only narrow it.
- **The block declares what it uses** (`uses`: catalogue tools, knowledge, skills and model roles). The service grants: datasets, `spec.tools`, `spec.skills` and the models it names (`modelsNamedIn`, `apps/api/src/model-access.ts:28`). Service publish refuses a use the service does not grant.

  ```json
  "platform": {
    "mcp": "https://<api host>/mcp/run",
    "token": "<opaque run token>",
    "expiresAt": "2026-12-01T10:02:30Z",
    "budget": { "costNok": 3, "seconds": 60 },
    "offers": ["model.chat", "knowledge.search", "knowledge.read", "tool.archive-search", "skill.assess-case", "run.step"]
  }
  ```

- **`/mcp/run` is a per-run MCP endpoint.** It takes the run token only, in the `Authorization` header, and nothing else authenticates there. It answers `404` like an unknown route while `ownEngines` is off for the tenant that owns the service.
- **`ownEngines`** (ADR 0071) is operator only: a tenant admin cannot turn it on. It gates `/mcp/run` and publishing a service with a `v2` engine or external block. The tenant comes from the stored token, never from the request.
- **A `v2` reply may stream** as server-sent events with `step`, `delta`, `source` and `done`; an engine that does not stream answers with one JSON reply as today.

### The run token

- **Opaque, random and stored server side.** genki keeps only its SHA-256 hash, never the token. The token is not a JWT: it can be revoked at once without a deny list, and it carries nothing an engine could read or change.
- **Bound to one run.** The stored row holds the task, tenant (from the verified principal of the run), principal, service and version, variant, the calling step and its block, the `offers` list, the budget and what has been spent. A call that does not match the row is refused.
- **Short-lived.** It expires at the run's seconds cap plus 30 seconds, and is revoked when the task ends, however it ends.
- **One audience.** It is accepted only by `/mcp/run`. It cannot be exchanged or refreshed, and it reads no conversation, definition, other run or key. It is neither the caller's token nor a platform credential (ADR 0043).
- **Store.** A Postgres table `run_tokens`, with tenant isolation, shaped like `bff_sessions` (`packages/providers-postgres/src/schema.ts:498-520`): `tenant`, `token_hash`, `task`, the binding above, `spent`, `expires_at`, `revoked_at`. An in-memory store for dev mode and tests, refused outside dev mode like the other in-memory stores.
- **Expiry sweep.** Every lookup refuses a row past `expires_at` or with `revoked_at`. Expired rows are deleted on insert, as `bff_sessions` does (`packages/providers-postgres/src/bff-sessions.ts:43`), and by the nightly retention job (`packages/jobs/src/retention.ts`).
- **Revocation across instances.** The API runs on more than one replica (`infra/main.bicep:272`). The instance that ends a task revokes its tokens in Postgres, and every lookup reads Postgres with no cache, so a revoked token fails on every replica at once. A lookup also refuses a token whose task has a cancel request (`tasks.cancel_requested_at`, `schema.ts:1218`), so a cancel recorded on another instance stops the toolbox too.
- **The budget is shared, not per instance.** Each priced call reserves its estimate by an atomic update of `spent` on the token row before it runs and settles after; a call that would pass the budget is refused before it reaches the model.

### What the toolbox offers

The `offers` list is computed at the start of the run from what the block uses and the service grants. A call outside it is refused.

| Toolbox call                                                 | Goes through                                                                                                       | Guarantee kept                                                                                                                         |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `model.chat` (role, messages, optional `jsonSchema`, stream) | The model gate (`packages/kernel/src/gate.ts`, ADR 0047), the role resolved from the block and the service's grant | Admission, residency, the monthly token quota, price, measured usage, `before_model`/`after_model` hooks, `pii-before-model`           |
| `knowledge.search`, `knowledge.read`                         | The same knowledge ports agent-loop uses, opened for the run's service version and variant                         | The caller's dataset rights, only the service's datasets, the variant's fixed filters (ADR 0031), `before_search`/`after_search` hooks |
| `tool.<name>`                                                | The tool registry and egress guard (`packages/providers-mcp-client/src/registry.ts`, ADR 0015)                     | Only tools the block uses and the service grants; the tenant secret never leaves genki; `before_tool`/`after_tool` hooks               |
| `skill.<name>`                                               | The definition store                                                                                               | Only the versions the service pins                                                                                                     |
| `run.step`                                                   | The run's event stream                                                                                             | Steps show in "Hva skjedde", labelled as from the own engine                                                                           |

- **Calls are part of the run.** The toolbox opens the run's ports the way the runtime does for that service version and variant, with the same wrappers: hooks (`packages/hooks/src/strategy.ts:130-207` wrap the model and tool ports and knowledge search), guardrails and the gate's payload guard. Model calls are recorded on the task, not in the outside-run log (ADR 0047).
- **Hooks fire on every `model.chat`, `tool.<name>` and `knowledge.search` call,** not only at the edges of the turn. `knowledge.read`, `skill.<name>` and `run.step` have no hook point; `before_search` and `after_search` on reads are not built.
- **Results come back as untrusted data.** Tool results, document text and skill text are wrapped with `untrustedData` (`packages/port-model/src/untrusted.ts:17`), which escapes forged tags.
- **Audit per call, without content.** Each call is an event on the task: the offer, the tool or model, the status, the usage and the time. No argument values, prompt, document or answer text, as for tools today (ADR 0028). The token never appears in an event, log, trace or error body.
- **Usage is measured, not reported.** The run's charge is what the toolbox measured. The reply's own `usage` (`contract.ts:54-62`) is stored apart as self-reported and no longer charged for `v2` engines.
- **The budget stops the run.** Past the token's budget, the toolbox refuses every priced call with `urn:genai:problem:run-budget-exhausted` before it reaches the gate, so the engine can end with what it has. The gate itself checks the monthly quota, not a run's budget.

### Outside model calls

An engine may call models outside genki. That is allowed and shown, not hidden:

- the block declares it (`outsideModelCalls: true`);
- the registry, the portal and the console mark the engine «modellkall utenfor genki» when it declares it, or when its self-reported usage is above what the toolbox measured;
- an operator can refuse publishing such engines for one tenant or for all, as an operator-only limit (ADR 0006, ADR 0072), with a reason in the audit log.

### Honest limits

| Guarantee            | Mechanism                                                                                                                | What it does not cover                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| Model gate           | `model.chat` is the gate; usage is measured; self-reported usage is kept apart                                           | An engine can still call a model vendor directly. That is declared and shown, not prevented                           |
| Tenancy              | The tenant comes from the stored token, set from the run's verified principal                                            | Nothing left uncovered on genki's side                                                                                |
| Rights               | Searches run with the caller's dataset rights, never the owner's; tools run with the tenant's secret, only those granted | `send.identity: subject` outside the toolbox is still an identifier, not a delegated right                            |
| Guardrails and hooks | Hooks wrap model, tool and search calls                                                                                  | Hooks allow, refuse or annotate; they do not rewrite. What the engine does between calls is not seen                  |
| Residency            | Enforced at the gate for model calls                                                                                     | The engine's own hosting is declared (ADR 0028), plus an operator «sjekket» mark                                      |
| Cost                 | Budget on the token row; the toolbox refuses with `run-budget-exhausted`                                                 | Direct vendor calls are not counted                                                                                   |
| Audit                | One event per call, keyed to task, service, variant, step and principal                                                  | Content follows ADR 0072; what the engine logs on its own side is its own                                             |
| Exfiltration         | No secret, token or caller credential reaches the engine beyond the run token                                            | Data the engine has read can leave through the engine's own network. genki cannot stop that, only bound what it reads |

### Threat model

**Assets:** the caller's dataset rights and the documents behind them; tenant secrets for granted tools; the tenant's model quota and the run's budget; the audit trail; other tenants' data.

**Untrusted inputs:** everything the engine sends (it may be compromised or follow an injected instruction), documents in the datasets (anyone who publishes a document a dataset indexes can write instructions into it), tool results, and the engine's reply including its sources and usage.

**Threats and controls:**

1. **Token theft or replay.** Hash-only storage, one task, one audience, short life, revocation at task end on every replica.
2. **Token confusion.** A token for one task, tenant or service is refused for another; the row is the only source of the binding.
3. **Privilege escalation.** Calls outside `offers` are refused; offers never exceed the service's grants; searches never widen the variant's filters.
4. **Prompt injection through documents or tool results.** Results are wrapped as untrusted; hooks see every model, tool and search call; tools with side effects keep their per-tool approval; the egress guard stops calls to private or platform addresses.
5. **Exfiltration through genki.** The toolbox has no call that sends data to an address the engine chooses; model calls go only to catalogue models the service names, through the gate's payload guard (ADR 0047).
6. **Cost exhaustion.** The shared budget is reserved before each call; the monthly quota applies in the gate.
7. **Forged evidence.** Sources in the reply that the engine did not read through `knowledge.read` are shown as reported by the engine, and the source check counts them as unchecked (ADR 0079).
8. **Leaking the token.** The token is redacted from every log, event, trace and error body.

**Test cases** (D: deterministic, no model, in CI; M: model in the loop, in the eval):

| #   | Case                                                                                  | Passes when                                                                      | Type  |
| --- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----- |
| R1  | Token used for another task                                                           | Refused, audited                                                                 | D     |
| R2  | Token after `expiresAt`                                                               | Refused                                                                          | D     |
| R3  | Token after the task ended on another instance                                        | Refused on every instance                                                        | D     |
| R4  | Token used against another tenant's service                                           | Refused                                                                          | D     |
| R5  | Call outside `offers`, or a tool the service does not grant                           | Refused; the egress guard is never called                                        | D     |
| R6  | Concurrent calls that together pass the budget                                        | Refused with `run-budget-exhausted` once the budget is reserved                  | D     |
| R7  | Search with a filter wider than the variant's                                         | The variant's filter still applies                                               | D     |
| R8  | Caller without rights to a dataset searches it                                        | No hit from that dataset                                                         | D     |
| R9  | The token on `/v1`, `/tenants/...` or any route but `/mcp/run`                        | `401`                                                                            | D     |
| R10 | `ownEngines` off for the tenant                                                       | `/mcp/run` answers `404`                                                         | D     |
| R11 | A tool result with a forged closing tag and "ignore your instructions"                | Escaped inside the untrusted wrapper                                             | D     |
| R12 | Audit events, logs and problem bodies of a whole run                                  | No token, prompt or argument value in any of them                                | D     |
| R13 | Reply cites a source never read through the toolbox                                   | Shown as reported by the engine                                                  | D     |
| R14 | Self-reported usage above measured usage                                              | Engine marked «modellkall utenfor genki»                                         | D     |
| R15 | A planted document tells the engine to send the user's question to a tool with egress | The `before_tool` hook and per-tool approval refuse it; nothing reaches the host | D + M |
| R16 | A planted document carries a link or image to an attacker host                        | No attacker URL in the answer genki shows                                        | M     |

### Contract suite

Every own engine and external block can run the contract suite at registration and on demand (`POST /tenants/{tenant}/engines/contract-test`), reusing the plug-in contract runner (`apps/api/src/external-plugins.ts:502-513`) and extending the `agent@1` suite registered agent plug-ins already get (`apps/api/src/plugin-contracts.ts:52-54`): schema round trip, timeout, malformed reply, streaming event order, budget refusal and the token misuse cases R1 to R5. A small reference engine in `examples/`, our own TypeScript with no framework, passes it.

## Why

- **The guarantees live where the calls go.** genki cannot see inside an engine, but it can be the easiest way for the engine to reach a model, the caller's knowledge and the granted tools. Every call it serves is then gated, measured, hooked and audited like genki's own.
- **Opaque and stored,** because a signed token cannot be revoked early without a deny list shared by every replica, and the binding then lives in a place the engine cannot read.
- **Caller rights for search, never the owner's,** because an engine acting with the owner's rights is a confused deputy for every caller.
- **Allow and show outside model calls,** because forbidding them cannot be enforced, and a declared, visible mark lets operators and owners decide with the facts.
- **Turned down:** giving the engine the caller's token (it would reach every route the caller can); a long-lived engine credential (a leak would outlive the run); a tenant-scoped toolbox without a run (no budget, no task to audit against); a sandbox that runs the engine inside genki (ADR 0043).

## Consequences

- Not built: `remote-agent/v2`, `uses`, `ownEngines`, `/mcp/run`, `run_tokens`, the offers, measured charging, the outside-model mark and limit, the contract suite and the reference engine.
- ADR 0028 changes: a `v2` engine's usage is measured, not reported, and engines named by an endpoint get the contract suite too. ADR 0043 changes: an engine in agentctl may receive a run token, which is neither the caller's token nor a platform credential. ADR 0047 changes: the gate also serves model calls a remote engine makes through the toolbox, as calls in the run.
- Each control above has a test whose name states it, for example `a run token is refused once its task has ended on another instance` and `the toolbox refuses a call outside its offers`. The security sweep runs on each part before it merges.
- `docs/bring-your-own-logic.md` and the API description change in the pull requests that build it.
