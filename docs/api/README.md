# Platform HTTP API

Everything the portal, the console and the hosted assistant do goes through this API. Your own systems can do the same.

## Where the reference is

- `GET /openapi.json`: the OpenAPI 3.1 document for every route, with request and response schemas. Each operation has one tag for its area.
- `GET /reference`: the same document as a browsable page with search. Locally: http://localhost:8080/reference.
- `GET /api/tools/openapi.json`: a tool document with one call operation per service the caller may use.

Both are open to everyone and need no credential.

## Authenticate

Send one of these with every call.

| Caller                | Header                                                | Notes                                                                                                                                                                              |
| --------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A person              | `Authorization: Bearer <Ansattporten access token>`   | Rights come from Altinn for each organisation (tenant). Add `GenAI-Acting-For: <org number>` to pick the organisation on `/v1` and `/api`.                                         |
| A system with a key   | `X-API-Key: <key>` (or `Authorization: Bearer <key>`) | Create keys in the portal or with `POST /tenants/{tenant}/api-keys`. A server serving end users adds `X-User-Id: <pseudonymous id>`.                                               |
| A system with a token | `Authorization: Bearer <Maskinporten token>`          | Only when Maskinporten is configured and the client is registered with `POST /tenants/{tenant}/maskinporten-clients`. It reaches the registered services, never the tenant routes. |

**In local development** the API runs a mock Ansattporten. Get a token for a test person without the browser flow:

```sh
TOKEN=$(curl -s -X POST http://localhost:8080/mock/dev-login -H 'content-type: application/json' -d '{}' | jq -r .token)
curl -s http://localhost:8080/tenants/991825827/services -H "Authorization: Bearer $TOKEN"
```

`{"as":"operator"}` gives an operator token, and `{"pid":"<test person>"}` a given person from `apps/api/config/local/identity.yaml`. The `/mock` routes do not exist when real identity settings are configured.

## Rights

Tenant routes check two things, in order ([ADR 0027](../adr/0027-platform-rights.md)):

1. May the caller act for this tenant at all? If not: `404`.
2. Does the caller have the right for this action? If not: `403` with `errors: [{ "path": "right", "message": "<right>" }]`.

Every tenant route follows this order, so a tenant the caller cannot reach never answers `403`. An operator reaches every tenant as an operator, unless Altinn gives the operator rights in that organisation: then the operator acts there as an ordinary employee, with those rights only. A resource that does not exist (a client, a key, a pipeline, a run) answers `404`, not `400` or `403`.

The five rights are `use-services`, `manage-services`, `manage-datasets`, `register-building-blocks` and `view-usage`. The summary or description of each operation names the right it needs. Operators have every right in every tenant and change its configuration directly. A tenant's content (runs, documents, evaluations, people, and routes that make content leave, such as new keys or hooks) answers an operator `403` `urn:genai:problem:content-reason-required` with the tenant in `tenant` until the operator has given that day's reason with `POST /operator/tenants/{tenant}/content-reason` (see [Operations](operations.md) and [ADR 0072](../adr/0072-operators-own-the-platform.md)). In an organisation where Altinn gives them rights, operators act as employees with exactly those rights. Rights count for the Altinn resource in `ALTINN_RESOURCE` (default `urn:altinn:resource:digdir-genai-platform`).

## Changes: reason and audit

Every change is a platform task, and the audit log is the event log ([ADR 0010](../adr/0010-admin-operations-and-audit.md)).

- Every audited change requires `change-reason: <why>`, at least 10 characters. URL-encode it when it has characters outside ASCII (`æøå`). One check in front of all routes enforces it (`apps/api/src/change-reason.ts`), so no route stores a default text any more.
- A missing or short reason answers `400` problem+json with `errors: [{ "path": "change-reason", ... }]`, before the route changes anything. A request without a valid credential still gets `401` first.
- The header is not needed on writes that change nothing an administrator owns: runs and calls (`/v1`, `/api/mcp`, `/api/tools/call`, A2A, playground, assistant turns, test and eval runs), checks and previews, a person's own preferences and conversations, feedback, an access application (`POST /onboarding/requests`, whose `purpose` is its reason), ending one's own Claude connections (`DELETE /tenants/{tenant}/design-connector/grants`, audited with the reason given or a fixed text), and saying where one is in a block's working draft (`PUT /tenants/{tenant}/blocks/{publisher}/{id}/draft/presence`). The list is `reasonFreeWrites` in `change-reason.ts`, and `/openapi.json` marks the header as required on every other write.
- `POST /operator/tenants/{tenant}/content-reason` and `POST /tenants/{tenant}/clients/{client}/hostnames` also accept the reason as `reason` in the body. No other route reads a reason from the body.
- Read the log with `GET /tenants/{tenant}/audit` and one entry with `GET /tenants/{tenant}/audit/{task}`. Each entry has actor, action, target, outcome and reason. Operators see all tenants with `GET /operator/audit`.

## Errors

- Every error outside `/v1`, A2A, MCP and the design connector's OAuth endpoints answers `application/problem+json`: `{ "type", "title", "status", "detail"?, "errors"?: [{ "path", "message" }] }`. Some add a `code` or another member, such as `requirements`. A response that a route did not shape as a problem is turned into one in front of the client (`apps/api/src/problem-responses.ts`), keeping its members.
- `title`, `detail` and `errors[].message` come from the API's bokmål and English catalogues and follow `Accept-Language`.
- `/v1/*` answers OpenAI's shape: `{ "error": { "message", "type", "code", "param" } }`, so OpenAI clients work unchanged. A2A, `/api/mcp` and the design connector's `/mcp/design` answer JSON-RPC errors; its OAuth endpoints under `/oauth/design` answer RFC 6749 errors (`{ "error", "error_description" }`).
- `/api/*` (conversations, feedback, datasets, facets, tools) answers problem+json with a `code`. The body also keeps headless-rag's `error` member with the message text, for older clients ([ADR 0017](../adr/0017-parity-scope-and-intentional-divergences.md)).

## Lists

A list answers an object with the items in `data`: `{ "data": [...] }`, sometimes with more members beside it (`total`, `next`). No route answers a bare JSON array.

## API changes

The public `/v1` routes are what other systems build on, so CI refuses a breaking change to them unless this list announces it. [openapi-v1.json](openapi-v1.json) is the `/v1` part of `/openapi.json`, written by `apps/api/src/openapi/public-api.test.ts` (refresh it with `npx vitest run apps/api/src/openapi/public-api.test.ts -u`). `npm run api:compat` compares it with the copy on `origin/main`, or the base of the pull request in CI. These are breaking:

- a removed path or method;
- a removed response field, a field that is no longer always present, or a removed success response;
- a new required request field, parameter or body;
- a narrowed type or enum: a request accepts less than before, or a response can send a type or value it could not before (such as `null`);
- a changed auth requirement: an open operation that starts to need a credential, the reverse, or another security scheme.

To announce one, add a line to a new dated entry below that names the operation in backticks as the method and path, such as `` `POST /v1/chat/completions` ``. Only lines added in the same change count. Changes outside `/v1` are listed here too, but CI does not check them, nor path parameter schemas or `additionalProperties`.

`npm run definitions:compat` checks every YAML or JSON file in the repository that is a service, step flow, skill or block definition (seeds, examples and fixtures) against the current schema, including the strategy, tool and guardrail settings. Models, datasets, rerankers, tools and blocks are not looked up, since each environment has its own. Give it the path to a tenant export (`GET /tenants/{tenant}/export`) or a folder of definitions to check those instead.

### 2026-12-02: feedback shown whatever the count

- `GET /tenants/{tenant}/feedback` lists every feedback with the question that was asked, day (`YYYY-MM-DD`, never the time), comment and reasons, never the run id or who gave it, also for a rating given fewer than five times. The `task` field is gone: nothing in the list leads back to the run, and a run's timeline, its raw events and a task export no longer carry the feedback given on it (new feedback is no longer written to the run at all). Names are removed from comments and reasons when they are given and again when they are listed. The rule of at least five now applies only to counts that could point to a person, such as `people` in `GET /tenants/{tenant}/usage`.

### 2026-12-02: the name list for BankID and MinID testers

- New operator routes `GET /operator/member-names`, `POST /operator/member-names` (body `name`) and `DELETE /operator/member-names/{id}`, the last two with a change reason and audited as `platform.member-name.add` and `platform.member-name.remove`. Each entry has `id`, `name`, `addedBy`, `addedAt`, `reason`, `bound` and, once bound, `boundAt`. In the test tier, a BankID or MinID login in a portal or console session whose full name is on the list gets member rights in the platform organisation, never operator rights, and the first such login binds the entry to that person ([ADR 0033](../adr/0033-locked-test-environment.md#member-rights-by-a-name-list)). A login is audited as `platform.login.member-name`.

### 2026-12-02: models that are not released yet

- `GET /models` lists a model that is not released yet to an operator only, with `candidate: true`; other callers do not see it, also with `?all=true`.

### 2026-12-02: longer demo briefs

- `POST /operator/demo-drafts` takes a `description` of up to 12,000 characters, and `POST /operator/demos/{id}/director` a `message` of up to 12,000 (2,000 before for both). A longer one is still `400` naming the field. With `minutes`, the writer is asked for about 8 steps a minute; without it, for one step per scene the brief numbers. At most 50 either way.

### 2026-12-02: cited sentences in eval runs, and strict answers as an opt-in

- A service's test-set run scores `claim-coverage` on every case that expects sources and an answer: `claims-cited` is the share of the answer's sentences, list items and table rows that state something and carry a `[N]` the run mapped to a source, with `claims` and `cited` in its details. It calls no model and only counts markers, where `judge.claim-coverage` from `judge:claim-support` asks a judge which units are claims (see [work.md](work.md#two-kinds-of-evaluation-run)). An answer the run marks as no answer is skipped.
- The `agent-loop` strategy takes `strictAnswers` (off by default; [ADR 0052](../adr/0052-answers-cite-excerpts.md)). With it, an answer that cites nothing returns no sources on `/v1/chat/completions`, MCP and the stored turn unless the service sets `sources: read`, an answer cut at the output cap ends with a line that says so, and superscript footnotes are dropped. Sources an extra tool returns are listed as before. Its `returned-*` eval metrics then score 0 for an uncited answer. A service without it answers as before.

### 2026-12-01: owners ask for an address in lockdown and for sharing a service

- New: `GET` and `POST /tenants/{tenant}/services/{service}/address-requests`. In lockdown a person with `manage-services` who is no operator asks for an address with a change reason, while the service has no hosted client (`201`, audited as `platform.service.address.request`); asking again while one waits answers `200` with that request. `409` `urn:genai:problem:address-request-not-needed` when the caller may use `POST .../address` instead, and `urn:genai:problem:service-has-address`. `GET` has `operatorOnly`, whether the caller must ask.
- New: `GET` and `POST /tenants/{tenant}/services/{service}/share-requests` with `{ "availableTo": "*" | [org numbers] }` and a change reason (`201`, audited as `platform.service.share.request`, `manage-services`). The same request while one waits answers `200`; another answers `409` `urn:genai:problem:service-request-pending`, and one the service has already `409` `urn:genai:problem:service-already-shared`. `GET` has the service's `availableTo`.
- New, operators only: `GET /operator/service-requests` and `POST /operator/service-requests/{tenant}/{id}/approve` or `/decline` with a change reason, audited as `platform.service.request.decide` in the organisation's log. Approving an address request runs `platform.service.address` as the operator; approving a share request runs `platform.service.share` as `PUT /operator/shared-services/{tenant}/{id}` does, adding to whom the service is shared with. `409` `urn:genai:problem:service-request-decided` once decided, also by another operator at the same moment, `422` when the service is gone or archived. A refused approval leaves the request waiting. An approval whose address or share was made stays approved; when its outcome could not be saved, approving it again finishes it.
- `GET /operator/inbox` has a new `type`, `service`, for both kinds of request, with `detail.kind` `service-address` or `service-share`.

### 2026-12-01: the address comes when prod moves, and the answer says so

- A service gets its address when the version prod runs moves to one with an assistant interface: at a publish, a promote and a rollback, not only at a publish (ADR 0062).
- New: `address` on the publish answer of a service and on the answer of an environment change that moved prod, `{ outcome: 'assigned', hostname, state }`, `{ outcome: 'skipped', reason }` with `no_zone`, `not_published`, `no_interface`, `had_address`, `has_hostname` or `operators_only`, or `{ outcome: 'failed' }`.

### 2026-12-01: claim support, evaluators a test set turns on, and gates that only report

- A test set may list `spec.evaluators`, each `{ id, model? }` with `id` `claim-support` or `trajectory`, on `POST /tenants/{tenant}/test-sets`, `PUT /tenants/{tenant}/test-sets/{id}` and in `GET` answers. A service's eval run (`POST /tenants/{tenant}/services/{id}/eval-runs`) runs them beside the default evaluators; a test set without the field runs as before.
- `judge:claim-support` scores `judge.claim-support` (supported claims of all claims), `judge.citation-precision` (cited excerpts that support their claim, of all cited) and `judge.claim-coverage` (cited claims of all claims), with the claims that failed in `reason`. Its model is the one the test set names, else the tenant's judge model setting, always from another family than the answer's models and through the model gate.
- `trajectory` scores `trajectory.searched-before-answer` and `trajectory.cited-only-read`, without model calls.
- A gate may have `kind: no-decrease`, which fails when the paired mean is below the baseline by more than `maxRegression`, and `mode: report`, which reports a failure without blocking a publish. The built-in gates `claim-support-no-decrease` and `citation-precision-no-decrease` are both, in report mode.

### 2026-12-01: how many people ran a service

- `GET /tenants/{tenant}/usage` adds `people` to each service in `byService`: how many different people ran it in the period, or `null` when fewer than 5. API keys and other systems are not counted.

### 2026-12-01: PDF and Word sent with a question, one intake

- `POST /v1/chat/completions` reads a PDF or Word (.docx) file sent in `genai_documents` or as a `file` content part when the service takes that type, waits at most 2 minutes for it, and gives it to the model one page at a time ([ADR 0077](../adr/0077-one-upload-intake-two-destinations.md), [frontend contract](../frontend-contract.md)). New errors: `422 document_encrypted`, `422 document_no_text`, `422 document_too_long` and `504 document_conversion_timeout`. New response fields: `skipped_documents`, and on a stream with such a file a first chunk with `genai_reading` and the run's task as `genai_task` in a chunk, not the `genai-task` header; a quota refusal on that stream carries `retry_after` in its error chunk.
- `POST /v1/chat/completions` now takes less: at most 5 files a question in all, documents, audio, images and file parts together; every file's type checked from its content (text must be UTF-8, images and audio must start as their type does); and text over 100,000 characters across a question's files refused with `document_too_long`, where it was cut at 24,000 before. A step-flow file of PDF or Word is checked the same way and goes to its step unread.
- `POST /v1/chat/completions` takes a request body of up to 32 MiB (16 before), and a document up to 10 MiB (2 before).
- `GET /v1/models` shows `_documents.max_bytes` as 10 MiB and lists PDF and Word in `_documents.accepts` for a service that takes them, only where a worker can read them.

### 2026-11-30: the demo director in a conversation, scene edits and line previews

- New: `POST /operator/demos/{id}/director` and `GET /operator/demos/{id}/director` (demo editors; an optional change reason, never the message, goes to the audit): a message to the demo director, which edits the scenes with its tools through the model gate and saves what it changed, and the conversation. The answer has `threadId`, `reply`, `changes` (each with an `id` to undo), `skipped`, `proposals` (runs to approve; the director starts none), `runId`, `usage`, `costUsd` (null without a USD/NOK rate), `costNok`, `demoVersion` and `refused` when the API's check refused the edited demo and saved nothing. `502` `urn:genai:problem:demo-director-failed` when the model did not answer, `429` `urn:genai:problem:demo-writer-budget` once the shared `writerDailyTokens` are used, `503` `urn:genai:problem:demo-director-unavailable` without the service or a model with tools.
- New: `PATCH /operator/demos/{id}/scenes/{sceneId}` (change reason, `if-match` the scene's `version`): sets scene fields, `null` removes one; `409` `urn:genai:problem:scene-changed` with the new version in `etag`, `428` without `if-match`.
- New: `POST /operator/demos/{id}/changes/{changeId}/undo` (change reason) takes a change id or a director reply's `runId`; `409` `urn:genai:problem:change-superseded`. `GET /operator/demos/{id}/director` marks a reply whose changes are all undone with `undone`.
- New: `POST /operator/demos/{id}/scenes/{sceneId}/preview-line` (optional `say` and change reason, `costCapUsd` for a model voice; answers `202` while queued and `200` with the audio link when ready), `GET /operator/demo-line-previews/{previewId}` and its `audio`, and for the recorder `GET /recorder/line-previews`, `PUT /recorder/line-previews/{previewId}` and `POST /recorder/line-previews/{previewId}/fail`; `503` `urn:genai:problem:recorder-not-set-up` without a recorder job, `409` `urn:genai:problem:line-preview-not-queued`.
- New: `POST /recorder/recordings/{id}/director` (the recorder only): one call of the film director through the model gate within the recording's cost cap, its answer shrunk to what is left; `409` `urn:genai:problem:cost-cap-reached` under 4,000 answer tokens, `urn:genai:problem:no-cost-cap` and `urn:genai:problem:recording-finished`, `403` `urn:genai:problem:requester-not-admitted` in lockdown when the person who approved the cap could not use models, `503` `urn:genai:problem:director-not-set-up`, `502` `urn:genai:problem:director-failed`, `413` `urn:genai:problem:file-too-large` and `401` `urn:genai:problem:recorder-key`.
- A recording queued with `costCapUsd` adds `requesterAdmitted`, whether the requester could use models in lockdown.
- `GET /operator/demos/{id}` gives every step an `id` and its tag as `version`, adds `sceneTags`, and no longer gives `fromClaude`: genki has no Claude Code path for demos, and every demo route answers `403` to a request a Claude connector makes. A step takes an optional `id`, unique in the demo; `PUT /operator/demos/{id}` drops a step's `version`.

### 2026-11-29: look editions of built-in blocks

- `GET /v1/models/{id}/interface` adds `looks`, null without one: `blocks`, the look variables and the `nb` and `en` words of every built-in edition the layout pins, keyed by the built-in block it draws, and `css`, the path of their stylesheet ([ADR 0067](../adr/0067-interface-blocks-are-block-definitions.md)).
- `GET /tenants/{tenant}/blocks` adds `builtIn` to the summary of a built-in edition, the block it draws, so a look edition with its own id matches its block.
- `GET /tenants/{tenant}/blocks/{publisher}/{id}` adds `lookManifest` for a built-in block: the variables its CSS reads with their token type and default, and the text keys an edition may set.
- New: `GET /v1/looks/{sha256}.css`, public and immutable, the stylesheet of a service's look editions named by the SHA-256 of its bytes; 404 for any other name.
- A `Block` takes `spec.look` on a `built-in` block: declared `--genai-<block>-*` variables set to Designsystemet tokens, refused with 422 otherwise, and `spec.texts` on a built-in block holds only the block's own keys. An organisation now publishes its own built-in block, private or for the organisation; one shared with everyone answers 403 `urn:genai:problem:share-operator-only` with the path `spec.sharing`, and one in the platform's organisation with `spec.tier`, as before.

### 2026-11-30: names and system reasons in the audit log

- No route gives an operator's name to anyone but an operator: `publishedByName`, `updatedByName`, `byName`, `actorName`, `operatorName` and the other `*Name` fields beside an operator's id are left out for everyone else (ADR 0010). `GET /tenants/{tenant}/audit` gives `actorName` for an operator's entries when an operator reads it. A name is never an email.
- `GET /tenants/{tenant}/audit`, `GET /operator/audit` and `latestAudit` in `GET /operator/tenants/{tenant}` give a reason that matches one the platform or the portal writes itself in the reader's language, with the new `systemReason: true`.
- Audit entries carry the new optional `via` (`design-connector` when the person acted through Claude in Utforming), and `GET /tenants/{tenant}/audit` the new optional `targetName`, such as a demo's title for `demo-recording:{id}`.
- An `actor-name` header that is an email is ignored.

### 2026-11-29: real answers and saved cases for design elements

- New, behind `blockStudio`: `GET /tenants/{tenant}/services/{service}/real-answers` (a service's recent runs as scrubbed block stage data, `manage-services`, a content route) and `GET`, `PUT` and `DELETE /tenants/{tenant}/blocks/{tenant}/{id}/cases[/{case}]` (saved cases on the organisation's own element, `manage-services`, writes with a change reason and audited; `409` `urn:genai:problem:block-case-conflict`, `422` `urn:genai:problem:block-case-personal-data` and `urn:genai:problem:block-case-limit`). See [services.md](services.md) and [ADR 0011](../adr/0011-retention-erasure-and-archiving.md).

### 2026-11-29: Claude edits design elements by patch

- `POST /definitions` takes an optional `expectedLatest` in a JSON body and answers `409 urn:genai:problem:definition-stale` when that version is no longer the newest.
- `GET /tenants/{tenant}/design-connector` adds `lastUsedAt` when the caller's connection in that organisation has called genki, so Utforming can show that it works.
- A definition's versions carry `author: claude` when they were saved through the design connector; versions saved otherwise have no `author`.
- `POST /mcp/design` adds the tools `get_design_context`, `validate_design_element`, `preview_design_element` and `edit_design_element`, and the resources under `genki://design/` ([ADR 0073](../adr/0073-design-connector-for-claude.md)). `import_design` saves nothing when the import would lose part of the design. `preview_design_element` adds pictures when `GENAI_BLOCK_PREVIEW_URL` and `GENAI_BLOCK_PREVIEW_TOKEN` point at the block preview renderer, and an MCP Apps view (`ui://genki-design/preview`).
- `POST /mcp/design` also adds `get_design_request`, `edit_design_look`, `get_design_draft` and `propose_design_change` (posts to `POST .../draft/proposals`, ADR 0075); `list_design_elements` lists the organisation's own, shared and built-in elements, 50 a page; `get_design_context` gives the open request, the organisation's elements with editions and use, ten a page (`genki://design/organisation{?page}`), and the theme layers; `import_design` takes up to ten `designs` and keeps `<svg data-genki-icon>` icons from the allow-list. `preview_design_element` sends `structuredContent.body` without CSS; the view carries the CSS.
- New: `PUT`, `GET` and `DELETE /tenants/{tenant}/design-connector/request`, the prompt bar's hand-off to the person's own Claude (`PUT` and `DELETE` without a change reason), and `GET /tenants/{tenant}/design-connector/changes/{element}`, each change between two editions by JSON Pointer for «Nytt fra Claude».
- A `409 urn:genai:problem:definition-stale` has its detail in the caller's language.

### 2026-11-29: storyboard approval and checking a demo

- New: `POST /operator/demos/{id}/storyboard` (demo editors, change reason, `if-match`) approves the stored version's storyboard. `GET /operator/demos` and `GET /operator/demos/{id}` give each demo `storyboard` with `approved`, `approvedVersion`, `approvedBy`, `approvedAt` and `ownDraft`.
- `POST /operator/demos/{id}/recordings` answers `409` `urn:genai:problem:storyboard-not-approved` for a full recording (no `upTo` or `editOf`, and no `retakeOf` unless `retakeSteps` lists every step) while the storyboard is not approved. A silent recording of every step (`upTo` equal to the number of steps) started by a person approves the storyboard of that version once it is handed to the recorder; one queued through the demo connector, when that reaches these routes, does not, and the connector cannot call the approve route. A voiced recording of a demo with a claim without a source answers `409` `urn:genai:problem:claim-without-source`.
- New: `POST /operator/demos/validate` (demo editors, no change reason) checks a demo as JSON or YAML without saving it and answers `valid`, `spec`, `errors` and `warnings`.
- A demo takes optional `claims` (`text` and `source`), `style` (`digdir` or `walkthrough`) and `density` (`default` or `large`), and a step `still: true`, `effect` (`click`, `pop` or `none`) and, on a step that starts a chapter, `music` (`pulse`, `lift` or `silent`) and `cardEffect` (`whoosh` or `none`). A step's `scene` may also be a `diagram`, a title with `reveal` or a screen with `series`. The recorder may upload `contact.jpg`. `POST /operator/demo-drafts` takes an optional `minutes` (1 to 5). The writer's draft may carry `intro`, `outro`, `music`, and per step `scene` and `focus`.

### 2026-11-29: the assistant assembly for a frontend that runs elsewhere

- `GET /v1/models/{id}/interface` adds `assembly`: `{ version, script, styles }`, this deploy's assistant assembly. `script` and each entry of `styles` are `/v1/assembly/<sha256 of the bytes>.js` or `.css`. The field is left out where the API runs without a built assembly (`node scripts/assembly-build.ts`).
- New, public: `GET /v1/assembly/{sha256}.{js|css}` with `text/javascript` or `text/css`, `Cache-Control: public, max-age=31536000, immutable` and never compressed; `404` `urn:genai:problem:assembly-not-found` for any other name. Every assembly a deploy built stays servable (see [frontend.md](frontend.md#genkis-assistant-in-a-frontend-of-your-own)).

### 2026-11-29: theme layers

- `GET /v1/hosts/{hostname}` answers `theme: { css, colorScheme, shell }` when the organisation or the service has a theme, and `null` as before when neither has one. `css` is the effective theme's stylesheet under the API, `/v1/themes/{hash}.css`, which the host loads after Designsystemet's default, and `shell` the assistant shell's sizes the layers set (`primaryWidth`, `secondaryWidth`, `mainMinWidth`, `mainMaxWidth`, in CSS pixels) ([ADR 0063](../adr/0063-a-service-theme-from-designsystemet.md)).
- `GET /v1/models/{id}/interface` answers `theme` as the host does: the effective theme of the version the caller's environment runs (the organisation's Testutgave for `GenAI-Environment: test`, its version I bruk otherwise), `{ css, colorScheme, shell }` or `null` for Digdir's default, instead of the service's own layer.
- New: `GET /v1/themes/{hash}.css` (public, `text/css`, cached a year; the hash is the SHA-256 of the theme and the library version).
- New, while `blockStudio` is on for the caller: `GET /tenants/{tenant}/themes` (Digdir's default, the organisation's theme and each service's own, each with `theme`, `own` and `css`, for a theme picker), `GET /tenants/{tenant}/themes/organisation` (with its contrast `pairs`, `versions` each marked `inUse`, `inUseVersion` and `pending`), `POST /tenants/{tenant}/themes/organisation/promote` («Ta i bruk»: the newest Testutgave version is put I bruk, which hosts in prod read; `409` on a stale `ifVersion`, audited as `platform.theme.organisation.promote`), `POST /tenants/{tenant}/themes/organisation/rollback` («Gå tilbake»: `{ version }` puts any Testutgave version I bruk and leaves the Testutgave as it is; `404` for a version the theme never had, audited as `platform.theme.organisation.rollback`), `PUT` and `DELETE /tenants/{tenant}/themes/organisation` (to the Testutgave; audited as `platform.theme.organisation.set` and `platform.theme.organisation.remove`; `422` `urn:genai:problem:theme-contrast` or `urn:genai:problem:theme-invalid`, `409` on a stale `ifVersion`, `400` on one that is not a whole number) and `POST /tenants/{tenant}/themes/check` (no change reason; checks a layer without saving it). The writes need manage-services and a `change-reason`. `PUT` and the check take `config`, a pasted theme-builder config, instead of `theme`; the check answers the `layer` it read. A service's entry in the list says `draft` when its layer comes from its draft.
- A service definition takes `spec.interface.theme`. `POST /definitions/validate` and every publish refuse it with `theme-contrast:` errors on `spec.interface.theme.colors.*` when a required pair is below its minimum, and with an error on `spec.interface.theme.shell.mainMaxWidth` when the reading width is narrower than the main column's floor.

### 2026-11-28: retakes of single steps, voice samples and drafts of demos

- `POST /operator/demos/{id}/recordings` takes `retakeOf` and `retakeSteps` together: a recording of only those steps on top of a recorded film, kept in a new edition. The recording and `GET /recorder/recordings?status=queued` carry both fields; `GET /recorder/recordings/{id}/files/{name}` also answers while an open retake points at the film. `GET /operator/demos/{id}` adds `changedSteps` to each finished full recording.
- New: `POST /operator/demo-drafts` (demo editors, no change reason) drafts a demo from `description`, or changes the stored demo named in `demo`, with the demo writer model through the model gate, and saves nothing. It answers `drafter: model` with the tokens, the cost and what is left of the daily `writerDailyTokens`, `429` `urn:genai:problem:demo-writer-budget` once that is used, and `502` `urn:genai:problem:demo-draft-invalid` when the model's answer is not a valid demo. Each model draft is audited as `platform.demo.draft`. Without a demo writer model it drafts the steps by rules (`drafter: rules`), one per sentence, keeping the rest of a stored demo.
- New: `GET /operator/demo-voices`, `GET` and `POST /operator/demo-voices/{voice}/sample` (a priced voice needs `costCapUsd`; `409` `urn:genai:problem:voice-sample-exists`), and for the recorder `GET /recorder/voice-samples?status=queued|missing`, `PUT /recorder/voice-samples/{voice}` (`409` `urn:genai:problem:voice-sample-not-requested`) and `POST /recorder/voice-samples/{voice}/fail` ([ADR 0059](../adr/0059-demos-are-records-in-the-api.md)). With the recorder job, asking for a sample starts the job, answers `409` `urn:genai:problem:recording-open` while a recording is open and `503` when the job does not start.

### 2026-11-28: the recorder signs in with its workload identity

- `POST /recorder/demos/{id}/recordings`, `PUT /recorder/recordings/{id}/files/{name}`, `POST /recorder/recordings/{id}/finish` and the recorder's reads take, besides `x-recorder-key`, an Entra token in `authorization` whose `oid` is the recorder job's identity (`GENAI_DEMO_RECORDER_PRINCIPAL_ID`). Any other bearer gets `401` `urn:genai:problem:recorder-key`, also in lockdown, where it got `403` before. These writes take no change reason.

### 2026-11-27: a new service never takes another service's id

- `POST /definitions` takes an optional `newService: true` in its JSON body. The API then publishes only a version 1, and answers `409` `urn:genai:problem:service-id-taken` with the taken `id` when another service, archived ones too, already has the definition's id. A publish without it stays the next version of that id. A caller who cannot see an internal service with the id gets the `422` on `metadata.id` it got before, not the `409`.
- The admin MCP's `publish_definition` takes the same optional `newService` argument.

### 2026-11-26: the operator's inbox and organisation overview

- New, operators only: `GET /operator/inbox` (quota requests, access requests, block share and building block approval requests, work instruction shares, suggestions for Digdir, open incidents, and flag overrides that expire within seven days, each with `type`, `tenant`, `what`, `from`, `waitingSince`, `blocks` and the `action` route), `GET /operator/tenants/{tenant}` (an organisation at a glance with `needsAction`), `GET /operator/tenants/{tenant}/flags`, `GET /operator/tenants/{tenant}/hostnames` and `GET /operator/failed-runs` (see [operations.md](operations.md)).
- `GET /operator/tenants` adds `waiting` (`count`, `blocks`, `types`) to a tenant something waits for.
- `GET /tenants/{tenant}/audit` and `GET /operator/audit` take `from`, `to`, `actor`, `action` and `by`; `GET /operator/audit` also takes `tenant`, `limit` and `offset`, and answers `total`.
- `PUT /operator/flags/{key}` takes an optional `expiresAt`; the choice stops applying then. `GET /operator/flags` adds `expiresAt` and `expired` to a row that has one. An operator's change on `PUT /operator/flags/{key}` now carries `onBehalfOf`, so the tenant's own `GET /tenants/{tenant}/audit` shows it to its members.
- `POST /operator/quota-requests/{tenant}/{id}/decision` takes `monthlyTokens` with `approved`, and the new decision `postponed` with `until` and an optional `note`, audited as `platform.quota.postpone` in the platform's log. A postponed request answers operators with `postponed`; the tenant's own list leaves out that field. An approval's `decision` carries the `monthlyTokens` it set.

### 2026-11-26: where rights come from, and the language of the no-access page

- `GET /me` has `rightsFrom: entra-groups` when Entra ID groups give the rights instead of Altinn.
- `GET /auth/login` takes an optional `lang` (`nb` or `en`) for the page that says a login has no access.

### 2026-11-26: no Altinn resource without Altinn

- `GET /v1/hosts/{hostname}` answers `login.altinnResource: null`, and `GET /tenants/{tenant}/clients` leaves `oidc.altinnResource` out, when rights come only from Entra groups (no `ALTINN_PDP_URL`), so a login asks for no `authorization_details`.

### 2026-11-26: the design connector for Claude

- New, when `GENAI_PUBLIC_API_URL` is set and only on that host: `POST /mcp/design` (MCP with `list_design_elements`, `get_design_element` and `import_design`, as the person who approved the connection, in that organisation), `POST /oauth/design/register`, `GET /oauth/design/authorize`, `GET /oauth/design/finish/{request}` (issues the code only in the browser that started the connection), `POST /oauth/design/token`, `POST /oauth/design/revoke`, and the metadata at `/.well-known/oauth-protected-resource/mcp/design` and `/.well-known/oauth-authorization-server/oauth/design` ([ADR 0073](../adr/0073-design-connector-for-claude.md)).
- New, while `blockStudio` is on for the caller: `GET /tenants/{tenant}/design-connector` (the address), `GET` and `POST /tenants/{tenant}/design-connector/requests/{request}` (approve or deny a connection started in the last five minutes; manage-services, `change-reason`, audited as `platform.design-connector.connect`; on allow it answers the finish address), `GET /tenants/{tenant}/design-connector/grant-check` (the connector's own check on every refresh) and `DELETE /tenants/{tenant}/design-connector/grants` (ends the caller's connections; audited as `platform.design-connector.disconnect`).
- `GET /tenants/{tenant}/blocks` and a block's detail add `latest.fromClaude` when the newest edition came through the connector.

### 2026-11-25: archiving a block

- New, while `blockStudio` is on for the caller and once the platform has a block draft store (genki#1127), live co-editing of a block's working draft (ADR 0075): `GET /tenants/{tenant}/blocks/{publisher}/{id}/draft/live` (server-sent events: the draft's revisions in order, who is there and what they selected, and open proposals; content-gated for operators), `PUT .../draft/presence` (reason-free), `POST .../draft/proposals` (`change-reason`, audited as `platform.block.propose`, content-gated for operators; from the design connector it is marked as from Claude) and `DELETE .../draft/proposals/{proposal}` (`change-reason`, audited as `platform.block.proposal-close`). All need manage-services and answer `404` for a block without a draft or published by another organisation. Proposals expire after 24 hours.
- New `DELETE /tenants/{tenant}/blocks/{id}` (manage-services, `change-reason`, audited as `platform.block.archive`, only while `blockStudio` is on for the caller) archives one of the organisation's own blocks: the block list stops listing it, its detail and the pin route answer `404`, and no review to share it is sent or approved; its editions stay, and saving a new edition lists it again. genki's built-in blocks and other organisations' blocks answer `404`. It answers `409` with `urn:genai:problem:block-in-use` while the draft, the latest version or an environment-pinned version of any service, including a service that only has a draft, that is not archived pins it, in any organisation, so a block shared with everyone is never taken from a service that uses it. `usedBy` names the caller's own services it may see; `otherServices` counts the rest, in other organisations or internal. A new `ref` to it is refused with `422` on `PUT .../draft` and on every publish (`POST /definitions`, a draft's publish, an import); a ref the service's latest version or draft already had may stay.

### 2026-11-25: operators act without support sessions

- Removed: `POST /support-sessions`, `GET /operator/support-sessions`, `POST /operator/support-sessions/{id}/end` and `POST /operator/support-sessions/{id}/extend`, and the `support-session` header on tenant routes. Operators call the tenant routes directly, with `change-reason` on writes.
- New: `POST /operator/tenants/{tenant}/content-reason` with `{ "reason" }` answers `201` `{ tenant, reason, day, expiresAt }`. Until an operator has called it for a tenant on the current Oslo day, that tenant's content routes answer the operator `403` `urn:genai:problem:content-reason-required`. Each content read adds `platform.content.read` to the tenant's audit ([ADR 0072](../adr/0072-operators-own-the-platform.md)).
- The audit actions `platform.support.open`, `platform.support.end` and `platform.support.extend` are no longer written; `platform.content.reason` and `platform.content.read` are new.
- For an operator without the day's reason: `GET /tenants/{tenant}/export`, a skill's `definitions/skills/{id}` and its versions (also under `/operator/tenants/{tenant}/definitions`), copying, changing, fixing or importing a skill, `POST /tenants/{tenant}/definitions/input-fields`, and the batch and project run estimates answer `403` `content-reason-required`; another organisation's run read through `/v1`, MCP or A2A, or given feedback with `POST /tasks/{task}/feedback` or `/api/feedback`, answers not found; `GET /operator/quality/label-queue` leaves out `reason` for that organisation's items.

### 2026-11-25: usage counts what the quota counts

- `GET /tenants/{tenant}/usage` and `GET /tenants/{tenant}/overview` count runs of internal services in their totals for every viewer, as the monthly quota does. Where the viewer does not see internal services, `GET /tenants/{tenant}/usage` sums them under the new `internal` (and `internal` on each day) without naming them; the overview's `usageThisMonth` has them in its totals only. The quota counts neither ingestion nor the AI gateway.

### 2026-11-25: a hostname may redirect, and claims open hostnames

- `GET /v1/hosts/{hostname}` answers only `{ hostname, redirectTo }` for a hostname claimed as a redirect (ADR 0062), so every other field of the answer is no longer always present. The host sends the browser to the same path on `redirectTo`. A hostname an `active` claim holds is answered like one in `GENAI_HOSTED_HOSTNAMES`.
- New: `GET` and `POST /tenants/{tenant}/clients/{client}/hostnames`, `DELETE /tenants/{tenant}/clients/{client}/hostnames/{hostname}`, `GET /tenants/{tenant}/services/{service}/hostnames` and `POST /tenants/{tenant}/services/{service}/address`, and the binder's `GET /internal/hostnames/work` and `POST /internal/hostnames/{id}/result` (see [frontend.md](frontend.md#addresses-for-a-hosted-service)).

### 2026-11-25: feature flags

- New routes for feature flags ([ADR 0071](../adr/0071-feature-flags.md)): `GET /me/flags`, `GET /tenants/{tenant}/me/flags`, `PUT /tenants/{tenant}/me/flags/{key}`, `PUT /tenants/{tenant}/flags/{key}`, `GET /operator/flags` and `PUT /operator/flags/{key}` (see [access.md](access.md#feature-flags)). Nothing existing changes.

### 2026-11-25: a source names its document type

- A source on `/v1/chat/completions` (and on a stored conversation's messages) adds `document_type`, such as «Årsrapport», when the document's `document_type` field names one. Kudos documents get it from the type Kudos gives, at ingest and through the `kudos-document-types` fill (`POST /operator/datasets/{dataset}/fields`). A step flow's answer sources (`documentType`) and `sources` on `/api/tools/call/{tool}` add it too. The field is optional, so the shape is otherwise unchanged. Messages stored before this have none.

### 2026-11-24: the playground gives the excerpt each footnote cites

- `POST /tenants/{tenant}/playground/runs` (and `/stream`) gives `markers: [{ marker, chunk_id, document }]` when each `[N]` in the answer names one excerpt, the same list `/v1` gives ([ADR 0052](../adr/0052-answers-cite-excerpts.md)). A marker whose excerpt is not among the run's sources is left out. Without `markers`, no `[N]` names an excerpt: the answer cites documents, where `[N]` names the N-th document, or it cites no excerpt among the sources. The portal's try view turns the list into the answer's `markers`, as `@genai/client` does for `/v1`.

### 2026-11-20: archived services and catalog references

- An archived service no longer keeps a catalog model or reranker in use, so `DELETE /operator/catalog/{kind}/{id}` can delete one only archived services name, and a skipped model only they name is marked `unused`.
- `PUT /tenants/{tenant}/services/{id}/lifecycle` to `active` from `paused` or `archived` checks the latest version against the catalog as publishing does, and answers `409` with `urn:genai:problem:service-outdated` when it no longer validates; `errors` names what is missing. Pausing an archived service stays unchecked, so a fixed version can be published before activating it.

### 2026-11-20: genki checks what discovered models can do

- `POST /operator/models/refresh` also checks the capabilities of discovered models that their discovery rule does not name, with at most 12 small synthetic model calls through the gate, and answers `learned` with `checked` (model, capability, `has`), `calls`, `deferred` (checks left over the cap) and the priced `usage`. The audit `result` carries the same.
- `GET /operator/models` answers `learned` per model: each capability genki checked, with `has`, `at` and `by` (`listing` or `call`). It is absent once an operator sets the capabilities, which then win.
- A definition whose model lacks what its strategy needs is refused as before; when genki checked a missing capability, the message ends `; checked <capabilities> on <YYYY-MM-DD>`.

### 2026-11-20: readable model names, makers and operators

- `GET /models` answers a readable `name` (`GPT-6 Luna` for `gpt-6-luna`, `Borealis 27B` for `sigma2:borealis-27b`), still with the deployment or id added where two names collide, and the same names reach the playground, the step operations and the builder assistant.
- `maker` is read from the model name when the model list sets none, and `operator` is the host a gateway deployment names before its colon (`aivar:`, `sigma2:`), else the connection's operator, else one read from the connection address (Azure AI Foundry). New `gateway: true` when the connection is marked as the AI gateway.
- In `GET /tenants/{tenant}/building-blocks` a model block's `name` is the readable name, decided among the models the tenant sees, and the model block's `maker` is read the same way.

### 2026-11-19: removing unused step flows, operation kinds and platform secrets

- New `DELETE /tenants/{tenant}/step-flows/{id}` (manage-services, `change-reason`, audited as `platform.step-flow.archive`) archives one of the organisation's own step flows: Arbeidsflyter and Katalog stop listing it, its versions stay, and publishing it again lists it again. It answers `409` with `urn:genai:problem:step-flow-in-use` while the latest version, or a version an environment is pinned to, of a service that is not archived runs it, directly or as a subflow, in any organisation for a Digdir flow. Internal services count. `usedBy` names only services in the caller's own organisation; `otherOrganisations` counts the rest, and `internalServices` the internal ones the caller may not see.
- New `DELETE /operator/operation-kinds/{kind}` (operators, `change-reason`, audited as `platform.operations.kind.delete`) deletes a kind that is not built in and that no descriptor describes; `409` with `urn:genai:problem:operation-kind-built-in` or `urn:genai:problem:operation-kind-in-use`.
- New `DELETE /operator/secrets/{name}` (operators, `change-reason`, audited as `platform.platform-secret.delete` without the value) deletes a stored platform secret nothing names; `409` with `urn:genai:problem:platform-secret-in-use` and `usedBy` while a catalog entry, a configuration entry such as an operator hook, or a definition in any organisation, internal services included, names it. It answers `503` and deletes nothing when the platform cannot check the uses.

### 2026-11-19: the host route names the whole login

- `GET /v1/hosts/{hostname}` gives `login.audience` (the hosted Client's `oidc.audience`, or its client id; the API audience for a Client on genki's platform login) and `login.altinnResource` (the platform's Altinn resource, or `null`) beside `issuer` and `clientId`, so a host can start the login with nothing else. `GENAI_ASSISTANT_HOSTNAME` names genki's own assistant hostname, the one name under genki's own zones a hosted Client may claim once `GENAI_HOSTED_HOSTNAMES` opens it to the tenant (see [frontend.md](frontend.md#a-hosted-assistant)).

### 2026-11-19: ranking metrics and comparisons across engines

- The `retrieval` evaluator scores `recall@1`, `recall@5`, `recall@20`, `hit@5`, `mrr@10`, `ndcg@10` and `document-recall@10` beside `recall@10` and `citations-grounded`, from the hits the run's searches reported, and `returned-recall@1`, `returned-recall@5`, `returned-recall@10`, `returned-hit@5`, `returned-mrr@10` and `returned-ndcg@10` from the sources a run returned (see [work.md](work.md#two-kinds-of-evaluation-run)). `recall@10` keeps its values.
- `GET /eval-runs/compare` takes `metric` as a comma list and `allowDifferent` (`data`, `services`, `servedModels`). Its answer changes shape: `{ allowedDifferent, comparisons: [{ metric, n, meanBaseline, meanCandidate, difference, ci }], staleJudges? }` instead of one comparison at the top level.

### 2026-11-19: all documents of a dataset in one list

- `GET /tenants/{tenant}/datasets/{id}/documents` takes `status=all`: the failed documents, then the pending ones, then the indexed ones, paged as one list, with `total` over all three. `filters` and `sort` apply to the indexed documents only, so filters leave out the failed and pending ones. The default is still `indexed` (see [datasets.md](datasets.md#listing-a-datasets-documents)).

### 2026-11-19: environment descriptions, batch run names and the frontend of a run

- `POST /tenants/{tenant}/services/{id}/environments` takes an optional `description` (who uses the environment, at most 200 characters), and `PATCH /tenants/{tenant}/services/{id}/environments/{environment}` with `{ description }` sets or clears it (`null` or empty) with `manage-services` and a `change-reason`. Each environment in the list gives `description` when one is set, it survives promotions and rollbacks, and the history records the change as the new action `described` (see [services.md](services.md#build-and-edit-a-service-from-your-own-admin-ui)).
- A run records the registered frontend it came in through, taken from the verified login (a browser frontend's registered client) or key (one bound to a frontend), never from a header. `GET /tenants/{tenant}/tasks` gives it as `frontend` on runs of the caller's own tenant, takes `frontend` to keep only those runs, and now gives `channel` `interface` for a login through a browser frontend, which was `api` (see [work.md](work.md#rights)). Runs from before this change have no `frontend`.
- `POST /tenants/{tenant}/services/{id}/batch-runs` takes an optional `name` (at most 120 characters), and a run gives `name` when it was named (see [work.md](work.md#rights)).

### 2026-11-19: who started a running test run

- `GET /tenants/{tenant}/services/{id}/eval-runs` gives a run that is running or waiting for scores `startedBy` (`<kind>:<issuer>:<subject>`), `startedByName` when genki knows it, and `startedByYou: true` when the caller started it and so may cancel it with `use-services` (see [work.md](work.md#rights)). Only starters of the caller's own tenant are shown.

### 2026-11-19: the connection and maker of a model block

- `GET /tenants/{tenant}/building-blocks/model/{id}` adds `connection`, the id of the model connection the model is reached through, so a page can name the connection its processor facts belong to, and `maker`, who made the model when the model list says (see [access.md](access.md)).

### 2026-11-18: facts and actions for the portal's building blocks and service tabs

- `GET /tenants/{tenant}/services/{id}/environment-history`: who added, removed, promoted or rolled back each environment of a service, when and why, newest first (see [services.md](services.md#build-and-edit-a-service-from-your-own-admin-ui)). Changes from now on record their action; older ones are inferred.
- `POST /tenants/{tenant}/services/{id}/eval-runs/{runId}/cancel` cancels a running test run for whoever started it, or with `manage-services`; the run ends with the new status `cancelled` (see [work.md](work.md#rights)).
- `GET /tenants/{tenant}/tasks` takes `actor` (`me` or an actor id), gives `actor.id` for actors of the caller's own tenant and a `channel` per run (`api-key`, `interface`, `api`, `playground`, `batch` or `null`). The usage report's `daily[].byService` adds `latency` per day.
- Building blocks add `versionAt` (step flows and skills), `required` and `counts.required` (mandatory guardrail rules), and on a model block `operations` (API, built-in and maturity per call type) and `processor` (whether its connection has a processor record, its sub-processors and retention). See [access.md](access.md). A service uses a model through the draft: set `spec.model.primary` and save with `PUT .../draft`.

### 2026-11-18: playground changes on top of a service version

- `POST /tenants/{tenant}/playground/runs` (and `/stream`) now applies `setup.instructions` and `setup.datasets` when `setup.service` is set; before, they were ignored. They change that run only and never the service, a version or a draft (see [services.md](services.md#playground-changes-on-top-of-a-service-version)). A dataset the tenant may not use, or instructions for a strategy without one instructions field (a step flow), answers `422`. A dataset that does not exist or is not shared with the tenant now answers `422` before the run in the setup without a service too.
- `GET /tenants/{tenant}/playground/options` gives each version `strategy`: `id`, `version`, `title` in bokmål and English, `takesInstructions` and, for a step flow, `flow` with its `ref`, `id`, `version` and `title`. A variant with its own strategy has `strategy` too. Each model adds `price`, the same as on `GET /models`, or `null`.

### 2026-11-18: comparing two test runs case by case

- New `GET /tenants/{tenant}/services/{id}/eval-runs/compare?candidate={runId}`: two test-set runs of a service, case by case, with each verdict, a `change` per case (`better`, `worse`, `same`, `new`, `missing`, `pending`) and `counts`; the baseline is a named run or, by default, the run of the published version. Paged with `limit` and `offset` (see [work.md](work.md#two-kinds-of-evaluation-run)).

### 2026-11-18: who saved a draft, the draft a test run tested, dataset owners and file limits

- `GET` and `PUT /tenants/{tenant}/services/{id}/draft` (and the draft in a rebase answer) add `by`, who saved the draft last, and `byName`, that person's name, or `null` when genki does not know it.
- An eval run of the saved draft records its revision: `GET /tenants/{tenant}/services/{id}/eval-runs` and `GET /tenants/{tenant}/eval-runs/{runId}` add `draftRevision`. A run of a published version or of a definition sent in the request has none, nor has a run started before this change.
- `GET /tenants/{tenant}/datasets` and `GET /tenants/{tenant}/datasets/{id}` add `owner` (`tenant`, and `name` or `null`) and `updatedAt`, when an ingestion run last succeeded. `updatedAt` is `null` for another organisation's dataset, one never read in and one filled outside genki's pipelines.
- `POST /tenants/{tenant}/definitions/input-fields` adds `files`: the `documents` and `media` the definition takes, each with `accepts`, `maxBytes` and `maxCount` as `/v1` enforces them, or `null`, and `maxRequestBytes`.

### 2026-11-18: platform secrets on their own console screen

- `GET /operator/secrets` lists the platform secrets for operators: each name, whether a value is stored, when it last changed (from the audit log) and the platform catalog entries that name it, such as a connection. Never a value.
- `PUT /operator/secrets/{name}` now refuses a name longer than 63 characters, an empty value, a value over 16 384 characters (`400`) and a body over 64 KiB (`413`). The console's Platform secrets screen sets and replaces values with it.

### 2026-11-18: an outdated published version is named in the playground

- `POST /tenants/{tenant}/playground/runs` (and `/stream`) answers a published version that no longer fits the platform with `422` `urn:genai:problem:definition-outdated`, adding `service`, `version` and `latestVersion`. It was `about:blank` with the raw validation errors, which are still in `errors`.

### 2026-11-18: what the portal rework reads

- `GET /tenants/{tenant}/datasets/{id}/documents` always answers `total` and `totalExact`, and adds `status` (`indexed`, `failed`, `pending`), `statusCounts`, `listing` (whether the engine can search titles and which sort keys it has), `query`, `sort` and `order`; each document adds `status`, and `chunkCount` when the engine keeps it. `GET .../documents/{doc}?chunks=from-to` adds the chunks at those positions (see [datasets.md](datasets.md#listing-a-datasets-documents)).
- `GET /models` leaves out a model the tenant's building block policy refuses or holds for approval; `?all=true` lists it with `available: false` and `reason` (`not_allowed`, `requires_approval`). Each model adds `available`, `recommended`, and `contextWindow` and `releaseDate` when the model list has them. New setting `models.recommended` (platform, tenant): the model ids marked recommended; empty marks the model `services.defaultModel` names. A catalogue model takes `releaseDate`, and a discovery rule `releaseDates` by deployment name.
- The usage report gives each service in `byService` a `latency`: `p50Ms`, `p95Ms` and `runs`, from start to end of the runs that ended in the period, or `null`.
- `GET /tenants/{tenant}/service-failures?from=` groups each service's failed runs since `from` (default the start of today in Norway) by failure code, the most common first: `{ from, data: [{ service, failed, causes: [{ code, reason, count }] }] }`. Any member; never the error text.
- `GET /tenants/{tenant}/tasks` takes `offset` and `q` (the run id, or the question for callers with `manage-services`, among the newest 2000 matching runs; never an erased run's question), and answers `offset` and `limit` beside `total`.
- `GET /tenants/{tenant}/services/{service}/shared-with` lists who can call a service: `frontends`, `apiKeys` (bound to it, or granted it or every service, not revoked or expired) and `tenants` (`spec.availableTo` without the owner).
- `GET /tenants/{tenant}/services/{id}/draft/checks` runs the checks a publish runs on the saved draft without publishing it: `{ service, revision, ready, problems }`, with `hooksSkipped: true` when enabled on_publish hooks were not run. No model is called.

### 2026-11-18: names, causes and facts the portal shows

- Tool connection state now changes in one step (`ConnectionRegistry.update`; in Postgres a row lock in one transaction), so a revoke can no longer be undone by a sync or by the sync bookkeeping that ran at the same time.
- Tool connections: `toolDetails`, `connectedAt`, `connectedByName`, `lastSync.attempts` and `lastSync.failingSince` on `GET /tenants/{tenant}/tool-connections`, and `POST .../tool-connections/{id}/revoke` (see [access.md](access.md)). Registration (`POST /tenants/{tenant}/building-blocks`) takes `residency` (`norway`, `eu` or `global`), declared by the person who registers the tool; a tool connection then shows it as `residency` and `dataLocation`, and the residency rules match that declaration. genki does not verify where the tool really runs.
- `GET /tenants/{tenant}/building-blocks/step_flow/{id}/definition` reads a step flow's latest definition. `GET /tenants/{tenant}/building-blocks/{kind}/{id}` adds `adoptedAt` and `adoptedByName` while the block is in use. The organisation's own shared services are in its catalogue with their users. Built-in guardrails and judges have a name and description in the request language instead of their id.
- `GET /tenants/{tenant}/services/{id}/lifecycle` adds `byName`. A failed run's `failure` adds `detail` (see [work.md](work.md)). Pipeline executions and a dataset's `lastExecution` add `startedBy` (on `lastExecution`) and `startedByName`, on the organisation's own datasets only; a platform dataset's `lastExecution` never names who started it.
- New settings: `answers.showSources` (platform, tenant, service; default `true`): turned off, an answer comes without sources and without the `[n]` markers, in the streamed text too; the run's retrieval record keeps the sources. `tracing.sampleRate` (`1`, `0.25` or `0.1`; default `1`): the share of runs sent to the tracing tool, never above the platform's own rate; failed runs are always traced.
- `GET /tenants/{tenant}/settings/overrides?key=` lists the tenant's services that set their own value for one setting, `{ data: [{ service, name, value }] }`, to any member; an unknown key answers `404`.
- `GET /health` adds `environment` (from `GENAI_ENV`). `GET /tenants/{tenant}/status` adds `pastIncidents`: resolved incidents that concerned the tenant in the last 90 days, `{ date, title, text }`, newest first.
- `GET /models` adds `maker` and `operator: { name, region? }` from the model list (`maker` on a model or a discovery rule, `operator` on its endpoint).
- `GET /shared-services` and `GET /tenants/{tenant}/services` add `dataLocation`, where the service processes data: the widest place of the models, datasets, reranker and agents it uses, and of the trace sink when it receives content, or null when one is not in the catalogue. `residency` on a shared service is its rule, the widest place it allows.
- `GET /shared-services` adds `storage: { keepsText, logDays }` (the owner's retention), `languages: { in, out }` (`out` is `same`, `nb` or `nn`) and `estimatedCostPerThousandRuns: { microNok, basis }`, the average of the owner's completed runs of the last 30 days at the model's price, rounded to two significant digits, and absent with fewer than 20 such runs, so no single run can be worked out from it.
- The usage report adds `failedRequests` next to every `runs`: totals, per service, per day and service, per project and per environment.
- `GET /tenants/{tenant}/datasets` gives `documents` for shared datasets too, read from the search engine when genki cannot count its own store. `PUT /tenants/{tenant}/datasets/{id}` with `description: null` clears the description.
- `GET /tenants/{tenant}/service-drafts` adds `trialRuns7d`: the draft's playground and builder trial runs in the last 7 days. Trial runs started before this change carry no service and are not counted.
- A refused publish is audited with the definition (`Service:<id>`) as its target instead of `definition`.

### 2026-11-18: a source names its publisher

- A source on `/v1/chat/completions` (and on a stored conversation's messages) adds `publisher`, the organisation that published the document, several joined with a comma, when the document's fields name one. A step flow's answer sources and `sources` on `/api/tools/call/{tool}` add it too. The field is optional, so the shape is otherwise unchanged.
- A stored conversation's message `sources` keep `version` and `published_at` as the answer sent them, so a reopened thread shows the year. Messages stored before this have neither.

### 2026-11-17: one residency and price source, failure causes, last use and dataset documents

- `GET /tenants/{tenant}/services` gives each service `model: { id, residency }`: the primary model and where it processes data, from the platform's model list, the same source as `GET /models` and the building blocks. `residency` is `null` for a model the list does not know. `spec.model.residency` in the definition is the widest residency the service allows, not where its model runs.
- The usage totals (`totals` on `GET /tenants/{tenant}/usage`, `usageThisMonth` on `GET /tenants/{tenant}/overview` and each `usage` on `GET /operator/usage`) gain `unpricedModels`: the models with use in the period and no price in the model list. `costMicroNok` then counts only the priced part. Every kroner figure comes from the model list's prices, or from the AI gateway's charge for a model counted there. The report's `priced` is now the same as `totals.priced`, so an open unit without a price also makes it `false`.
- `GET /tenants/{tenant}/tasks` and `GET /tenants/{tenant}/tasks/{task}` give a failed run `failure: { code, reason, step? }`, as `GET /tenants/{tenant}/tasks/mine` does: a code, a fixed sentence for it and the failed step. Never the provider's or model's error text.
- An API key's `lastUsedAt` is written about once a minute per key at most (requests at the same moment, or on several replicas, can still write it more often). The key's usage count now counts the minutes in which the key was used, not each request.
- `GET /tenants/{tenant}/datasets/{id}/documents?limit=&offset=` lists one page of a dataset's documents (see [datasets.md](datasets.md#listing-a-datasets-documents)).

### 2026-11-17: text files to a step flow

- `/v1/chat/completions` takes a `file` content part in the last user message, `{ "type": "file", "file": { "filename": "brev.txt", "file_data": "data:text/plain;base64,<base64>" } }`, as OpenAI clients send it. It reaches a step flow as `{{input.files.N}}`, the same media reference as audio and images, so a `call-operation@1` step can pass it to a descriptor. A service takes a type this way when it is in `spec.input.accepts` and a `call-operation@1` step of the service's flow takes it as media input; `GET /v1/models` shows those types as `_files: { accepts, max_bytes, max_count }` (10 MiB, 5 parts with audio and images together). `file_id` is not supported. Errors: `400 invalid_documents`, `400 documents_not_accepted`, `413 document_too_large`, `415 unsupported_document_type`. A file is not masked, so the step publishes only when the service's risk assessment records unmasked input of that media type, such as `text/plain` (`spec.riskConfirmation.unmaskedInput`), and the gate checks it again on every call.

```sh
jq -n --arg data "$(base64 < brev.txt | tr -d '\n')" '{
  model: "sortering__default",
  messages: [{ role: "user", content: [
    { type: "text", text: "Les dokumentet" },
    { type: "file", file: { filename: "brev.txt", file_data: ("data:text/plain;base64," + $data) } }
  ] }]
}' | curl -s http://localhost:8080/v1/chat/completions \
  -H "X-API-Key: $KEY" -H 'content-type: application/json' -d @-
```

### 2026-11-16: rotating a key keeps it within the person's rights

- `POST /tenants/{tenant}/api-keys/{id}/rotate` answers `403` when the key's own scopes or its policy's scopes need a right the person rotating it lacks, as saving or attaching a policy does. The key stays as it was.

### 2026-11-13: runs judged by an older judge

- `GET /tenants/{tenant}/services/{id}/eval-runs`, `GET /tenants/{tenant}/eval-runs/{runId}` (the `service` answer only) and `GET /eval-runs/compare` add `staleJudges` when a test-set run was judged by an older version of a platform judge, such as `judge:criteria`, than the one in use now. The field is left out otherwise, and nothing else changes. Capability runs from `GET /tenants/{tenant}/eval-runs` and `GET /eval-runs/{id}` do not carry it.

### 2026-11-12: only operators change the limits Digdir sets

- `PUT` and `DELETE /tenants/{tenant}/settings/{key}`, `PUT /tenants/{tenant}/pins/{key}` and `POST /tenants/{tenant}/import` answer 403 `urn:genai:problem:operator-only-setting` when someone other than an operator sets, removes or pins `usage.monthlyTokens`, `usage.tenantCallsPerMinute`, `assistant.dailyTokens` or `batch.approvalLimitNok` for a tenant. A dry run of `PUT /tenants/{tenant}/settings/{key}` or of the import answers the same 403. Importing a bundle that keeps a limit at its current value is fine.
- `GET /settings` marks these settings with `operatorOnly: true`. Reading the effective value is unchanged.

### 2026-11-11: no ingest date as a publish date

- A source without a known publish date has no `published_at` (`publishedAt` in the native and table shapes) on `/v1/chat/completions` and its table cells, in MCP `structuredContent` and in a step flow's document list. It used to carry the date the document was indexed. The field was already optional, so the shape is unchanged.

### 2026-11-11: only operators change sharing

- `POST /definitions` and `POST /tenants/{tenant}/import` answer 403 `urn:genai:problem:share-operator-only` when someone other than an operator changes `spec.availableTo` of a service, compared with its published version. A dry run of the import lists the same error with 422. The console route `PUT /operator/shared-services/{tenant}/{id}` is unchanged.

### 2026-11-10: connection settings and signing modules

- `POST` and `PUT /operator/model-endpoints` take `settings` (non-secret values a descriptor reads as `$connection.<name>`) and `keys` (named platform secrets only a module reaches). Only an operator sets them, and a change is audited with its reason. `GET /tenants/{tenant}/catalog` lists a shared connection without `settings` and `keys`.
- A descriptor module may set `Authorization` when the descriptor's `auth` is `{ signedBy: module }`, reads `host`, `headers`, `header_names`, `header.<name>`, `body_sha256` and `connection.<setting>`, may sign binary, multipart and streamed requests, takes `connection.<key name>` keys and can derive keys with `hmac_sha256_derive`. A fixture may carry `settings`.

### 2026-11-10: polls, retries and uploads in parts from descriptors

- A descriptor's `until` takes `after`, the wait an answer asks for, from a field or a declared header; an error rule takes `retry: true`, which retries its status within the step's `retry`; a step takes `parts: { of, bytes, most }`, which sends a media input in byte ranges and binds the answers as lists (ADR 0049, [operations.md](operations.md)). Descriptors without them load and run as before.

### 2026-11-10: provider errors are kept for the audit, and a non-streamed descriptor step answers with its text

- When a provider answers a model's descriptor call (chat, decide or an operation step, not embeddings) with an error, the run's audit `kernel.error` event carries `provider: { status, body }`: the HTTP status and the first 500 characters of the error body, JSON or plain text, with the connection's key, its named keys, bound secrets and the headers a module signed replaced by `[redacted]`. For a built-in provider (OpenAI, Anthropic) `body` is the error message the provider client makes: the status and the provider's message, or the whole error body for Anthropic. The run timeline shows it to those who manage the service. The caller's `kernel.error` and answer are unchanged.
- A `call-operation@1` step without `stream` outputs `{ result, text }` when `result` is text or has a text field `text`, so a flow that ends on it answers with that text instead of the JSON of `result`.

### 2026-11-06: a streamed descriptor step answers with its text

- A `call-operation@1` step with `stream: true` now outputs `{ result, text }`, and a flow that ends on it answers with `text` instead of the JSON of `result`. Deltas reach `/v1/chat/completions` only with `genai_stream: "live"`; without it the text comes as one piece.

### 2026-11-06: any provider API by descriptor

- Descriptors gain the classes `issued` and `url`, per-step `credential` placements (`header`, `query`, `form`, `basic`), multipart `filenames`, `request.follow`, `until.fail`, the mapping functions `$dataUrl`, `$add`, `$sub`, `$mul` and `$coalesce`, several media types in one output, and `response.stream` (`sse`, `ndjson`, `lines`) with `resources`, `modules` and `websocket` steps (ADR 0049, [operations.md](operations.md)).
- `GET /v1/sessions?model=<service>` with an upgrade to WebSocket opens a live session on a service whose way of working is `live-session@1`. A request without an upgrade answers `426 upgrade_required`; `/v1/chat/completions` answers `400 live_only` for such a service. The close codes are 1000, 1001, 4001 (longest duration), 4002 (kind moved back to test) and 1011.
- `/v1/chat/completions` with `stream: true` streams the deltas of a `call-operation@1` step with `stream: true`.
- `PUT /operator/model-endpoints/{id}/processor-record` takes `providerState: { allowed, retention: { days, note } }`; `GET /operator/processor-records` shows it. `allowedHosts` on a model connection is set by operators only.
- `PUT /operator/operation-descriptors/{id}` takes `modules: { <name>: <base64 WebAssembly> }`; the answer lists `modules: [{ name, sha256 }]`. A fixture may carry `at` and `session`.
- A provider object that cannot be deleted becomes the audit action `platform.provider-object.incident` (rejected) in the tenant's log.
- Usage totals carry `units` for open units wherever usage is returned.
- A caller can send audio and images to a service that lists the media type in `spec.input.accepts` (`audio/*` is not a valid entry; name each type, such as `audio/wav` or `image/png`). `/v1/chat/completions` takes `input_audio` (`{ data, format }`, `wav` or `mp3`) and `image_url` with a base64 data URL in the last user message; `GET /v1/models` shows the accepted types as `_media: { accepts, max_bytes, max_count }`. Errors: `400 invalid_documents`, `400 documents_not_accepted`, `413 document_too_large`, `415 unsupported_document_type`. In a step flow the files are `{{input.files.0}}`, `{{input.files.1}}` and so on, media references that a `call-operation@1` step passes as a descriptor's `media` input. The consent rule is unchanged.
- A descriptor is refused at load when a mapped request field, nested ones included, has no class in `wire.request`, or when an `opaque` request field is filled from input instead of an earlier step.

### 2026-11-05: descriptors from primitives and media input with consent

- Operation descriptors may be a list of `steps` with `bind`, `until`, `finally`, request encodings `multipart`, `form`, `binary`, `text` and `ndjson`, answer encodings `binary`, `text` and `ndjson`, classified query parameters and headers, open usage units, `errors` and `checks` (ADR 0049, [operations.md](operations.md)). One-request descriptors and their fixtures are read unchanged; a fixture may record `steps: [{ step, request, response }]`.
- An answer whose content type is not the one its descriptor declares fails the call. This includes a JSON answer sent as `text/plain`.
- Image, audio and file input to a descriptor call is let through when the service's confirmed risk assessment records it, `spec.riskConfirmation.unmaskedInput: [{ mediaType, reason }]`, and otherwise refused as before (#326). `kernel.gate.call` adds `mediaInput` with each input's type, size and SHA-256.
- A price may name any unit a descriptor names, such as `page`, besides the eight built-in units; a unit name is lowercase letters, digits and hyphens. `GET /operator/apis` lists such units in `units`.

### 2026-11-05: embedders, rerankers and prices per unit

- Embedding models are models in the model catalogue with `apis: { embed: openai/embeddings@1 }` and `embed: { dimensions, maxBatch? }`; the embedding catalogue and the schemas `Embedding` and `EmbeddingEndpoint` are gone. A reranker on an engine with an API is a model with `apis: { rerank: … }` and `rerank: { onFailure }`, such as the bundled descriptor `compatible/rerank@1`; the earlier built-in rerank descriptor is removed. Ids do not change, and neither model is listed in `GET /models` as a chat model.
- The descriptor `openai/embed@1` is `openai/embeddings@1`; the old id is still read, and a model bound to it moves to the new one.
- `PUT /operator/models/{id}/price` takes `{ <kind>: { <unit>: <kroner per unit> } }` with the units `input-token`, `output-token`, `cached-input-token`, `audio-second`, `image`, `video-second`, `character` and `request`. `{ inputPerThousand, outputPerThousand }` is still accepted and holds for every kind the model binds. The answer adds `prices`, and keeps `inputPerThousand` and `outputPerThousand` as the per-1,000-token view. A unit not in the list answers `400`.
- `GET /operator/apis` adds `units`, the units each API reports.
- `GET /operator/processor-records` adds `typedCalls`: `warn` or `enforce`, what a typed chat or decide call does on a connection without a processor record (`GENAI_PROCESSOR_RECORDS`).

### 2026-11-05: connections serve many APIs

- A model connection (`model-endpoint`) takes `baseURL`, `auth`, `families: { <family>: <base> }` and `discovery: [<rule>]`, and no longer `protocol` or `options`. A base is a path under `baseURL` or a full URL. `POST /operator/model-endpoints` takes the new shape, and `PUT /operator/model-endpoints/{id}` (operators, audited, `change-reason`) edits a connection in place; a `PUT` without `discovery` keeps the stored rules. A family no API is in answers `400` (`errors[0].path: "families.<family>"`).
- A model binds one API per kind: `apis: { <kind>: <API id> }`, such as `{ chat: openai/responses@1, decide: openai/decide@1 }`. It replaces `operations`, `descriptors` and `options.api` in the catalogue, `PUT /operator/models/{id}` and `PATCH /operator/models/{id}`, where `operations` now answers `400`. A binding to an unknown API, an API of another kind, an API in a family the connection does not offer, or a `chat` API without a built-in implementation answers `422` (`errors[0].path: "apis.<kind>"`). `GET /operator/models` adds `apis` and keeps `operations`, the kinds it binds.
- `GET /operator/apis` (operators): every API a model can bind, `{ id, kind, family, source, status, summary?, models }`, with `source` one of `built-in`, `bundled` or `uploaded`.
- Each descriptor in `GET /operator/operation-kinds` and `GET /operator/operation-descriptors` names its `family` instead of `protocol`. A stored descriptor that names `protocol` is read with that protocol's family.
- Stored connections, models, processor records and classifications move to the new shape once at start; see [Model providers](../providers.md). Model ids do not change.

### 2026-11-04: fixtures recorded from tries

- `PUT /operator/operation-descriptors/{id}` takes 0 to 20 fixtures; `fixtures` may be left out. An upload without fixtures stays in review, and `POST /operator/operation-descriptors/{id}/status` with `described` answers `422` (`errors[0].path: "fixtures"`) until it has fixtures that pass `operation@1`.
- `POST /operator/operations/{descriptor}/try` also answers `exchange`: `{ deployment, input, request: { method, path, query?, body }, response: { status, body }, result, usage, dropped }`, with the input masked and media still encoded. The field is additive.
- `POST /operator/operation-descriptors/{id}/fixtures` with `{ task, name, exchange }` and `change-reason` (operators, test only, audited) records a try as a fixture of an upload in review. It answers `201` (`step: "fixture-recorded"`), `403` outside test, `409` for a bundled descriptor or a described upload, and `422` when the task is not a finished try of the descriptor, the exchange is not the one it answered, the name is taken, or `operation@1` fails.
- `GET /operator/operation-descriptors/{id}` adds `usedBy: [{ tenant, service, version }]`, the published services whose step flows call the descriptor, and `input`, its typed input shape.
- Each descriptor in `GET /operator/operation-kinds` adds `protocol`.

### 2026-11-04: media output from operations

- A descriptor marks an output field as media (`{ media: <type/subtype> }`). The gate counts its bytes (`mediaBytes` in `kernel.gate.call`), refuses it whole over the cap for its type (`refusal: "media"`), and keeps it as a blob of the run; the run result, later steps and the timeline hold a reference, never the bytes. Which types are kept and their caps are deployment configuration (`GENAI_MEDIA_OUTPUT_TYPES`, `GENAI_MEDIA_OUTPUT_MAX_BYTES`), see [Operations](operations.md).
- `POST /v1/chat/completions` answers with `attachments: [{ type, id, mediaType, bytes, sha256, step?, url }]` next to `citations` when steps of the run made media; a stream sends them in one frame before `finish_reason: "stop"`. The field is additive; OpenAI clients ignore it.
- `GET /v1/tasks/{task}/media/{id}` serves the bytes, with the media type as `content-type`, to a caller that may read the run (`404` otherwise, `401` without credentials). It is part of the `openai` channel.
- A step-flow step notice carries `media: [{ id, mediaType, bytes }]`, and the task timeline lists media under the step and the answer.

### 2026-11-04: trusted Entra logins create organisation-wide keys

- `POST /tenants/{tenant}/api-keys` answers `201` for an operator who is also one of the organisation's own people, such as a trusted Entra login in the platform organisation ([ADR 0033](../adr/0033-locked-test-environment.md)), as `POST /tenants/{tenant}/services/{service}/api-keys` already did. It used to answer `403`. An operator acting as an operator in the tenant still gets `403`.

### 2026-11-04: operators upload operation descriptors

- `PUT /operator/operation-descriptors/{id}` (operators, audited, `change-reason`): uploads a descriptor with 1 to 20 recorded fixtures, at most 512 KiB. The loader rules and `operation@1` run first; a failure answers `422` with every reason. It answers `201` (`step: "uploaded"`) or `200` (`step: "replaced"`, while still in review), and `409` for a bundled id or an upload that is already described.
- `POST /operator/operation-descriptors/{id}/status` with `{ "status": "review" | "described" }` and `DELETE /operator/operation-descriptors/{id}` (operators, audited, `change-reason`).
- `GET /operator/operation-descriptors` and `GET /operator/operation-descriptors/{id}`: bundled and uploaded descriptors with `source`, `status`, `fixtures` and `contract`.
- An uploaded descriptor's kind counts as a known operation kind at once, in `PATCH /operator/models/{id}`, `GET /operator/operation-kinds` and the raw and described tiers, without a restart.

### 2026-11-04: new operation kinds from a descriptor, and the last checks on call-operation

- A catalogue model's `operations` may list `chat`, `decide` or any kind a registered descriptor defines; any other kind is refused in the catalogue and in `PATCH /operator/models/{id}` (`422`, `errors[0].path: "operations"`). `GET /models` lists every kind a model offers.
- A service may name a model used only for an operation kind: `spec.model.operations: { <kind>: <model> }`. The model must offer the kind and lie within the service's residency; a `call-operation@1` step without `params.model` uses it for its descriptor's kind before the main model.
- Publishing a service with a `call-operation` step answers `422` unless it has the `pii-before-model` guardrail, and when the descriptor's kind is `decide` (served only through `purpose-check`).
- A draft (builder, playground, skill test, assistant) cannot run a `call-operation` step; the step fails as refused.
- Image, audio and file input to a descriptor call is always refused. The processor record no longer has `acceptsUnmaskedInput` or `unmaskedInputReason`; a `PUT` with either answers `400`.
- `GET /operator/operation-kinds` lists `chat`, `decide`, `embed` and `rerank` always, with `builtIn: true` and `typed: "production"`, and says `governs: "descriptor-calls"`: maturity governs descriptor calls only.

### 2026-11-03: the described tier, maturity per kind and processor records

- A step flow may use the block `call-operation@1` with `params: { descriptor, model? }` and the descriptor's typed input as the step `input`; `model` is one of the service's models and defaults to its main model. The step answers `{ result }`. Publishing a service whose flow (or a subflow it reaches) has such a step answers `422` unless the descriptor is reviewed (`status` `described` or `typed`, not `review`), its operation kind is `production` in this environment, the model is one of the service's, within the service's residency, and its endpoint has a processor record. The same refusals hold when the step runs, so a kind moved back to test or a removed processor record stops the service at the next call; `kernel.gate.call` names `port: "described"` and the refusal (`maturity`, `processor`, `media`).
- `GET /operator/operation-kinds` and `POST /operator/operation-kinds/{kind}/maturity` with `{ "maturity": "test" | "production" }` (operators, audited, `change-reason`): one operator moves a kind to production or back to test.
- `GET /operator/processor-records`, and `GET`, `PUT` and `DELETE /operator/model-endpoints/{id}/processor-record` (operators, audited, `change-reason` on writes): `{ agreement, subProcessors: [{ name, location }], retention: { days, note? }, acceptsUnmaskedInput, unmaskedInputReason? }`. `acceptsUnmaskedInput: true` needs a reason and lets image, audio and file input through to a described operation on that endpoint; text is still masked. (Removed 2026-11-04.)
- An operation descriptor may have `status: described`: reviewed, served to services through `call-operation@1`, without types of Genki's own.

### 2026-11-03: operation descriptors

- `POST /operator/operations/{descriptor}/try` (operators, test only, audited admin task with `change-reason`): calls a descriptor on a catalogue model with synthetic data, masked and metered. See [operations.md](operations.md).
- A model in the model catalogue may take `descriptors: { "decide": "<descriptor id>" }`, and an embedder in the embedding catalogue `descriptors: { "embed": "<descriptor id>" }`, to run that operation through the descriptor executor instead of the hand-written adapter. `GET /operator/models` shows `descriptors` when set. A catalogue that names an unknown descriptor, one in review, or one for another operation or protocol is refused.

### 2026-11-03: decisions on the governed gate

- A service definition takes `spec.decidesAboutPeople` (boolean). With it, publishing and `POST /definitions/validate` answer `422` unless `spec.riskClass` is `high`, the `human-approval` guardrail is set, and `pii-out-of-log` is not set, so the model input is kept for review.
- The guardrail `purpose-check` asks a decision model whether the input is within the service's purpose: `{ "model", "threshold"?: 0.8, "uncertain"?: "person" | "allow", "refusal"?: "person" | "allow", "message"? }`. Publishing answers `422` when the model does not offer the `decide` operation or runs outside the service's residency. A refusal or an answer below the threshold interrupts the run for a person (`id: "purpose-review"`, resume with `{ "within": true | false }`); it is never turned into a refusal.
- `GET /operator/models` lists `operations` per model, and `PATCH /operator/models/{id}` takes `operations: ["chat", "decide"]`. Without a value a model offers `chat` only.
- `GET /tenants/{tenant}/tasks/{task}/timeline` shows each decision as a step of type `decision`.

### 2026-11-03: usage from an AI gateway

Only when an AI gateway is configured (`GATEWAY_USAGE_URL` with `GATEWAY_USAGE_CREDENTIAL` or `GATEWAY_USAGE_APP_*`, see [gateway.md](gateway.md)); without one every answer is as before.

- `totals`, `daily[].usage` on `GET /tenants/{tenant}/usage`, `usageThisMonth` on `GET /tenants/{tenant}/overview` and each `usage` on `GET /operator/usage` are the sum of genki's own usage and the gateway's. Each gains `bySource: [{ "source": "genki", "usage" }, { "source": "gateway", "usage" }]`.
- `byModel` rows gain `source`, `genki` or `gateway`. The gateway's rows also come as `bySubject`: the owner (`subject`, or `null` for a key without one), `usage` in kroner, the amount the gateway charged as `cost: { currency, micros }`, and the latest `rate` used with its `rateDay`. A gateway amount with no rate counts as unpriced, never as 0 kr.
- `byService`, `byProject`, `testing`, `ingestion` and `daily[].byService`/`daily[].byModel` stay genki's own: the gateway cannot see services, projects or test runs.
- `GET /operator/usage/unassigned` lists this month's gateway rows that belong to no tenant. Operators only.

### 2026-10-30: the portal's test runs are eval runs

- `POST /tenants/{tenant}/services/{id}/eval-runs` starts an eval run. Its `status` is `running`, `waiting-for-scores`, `completed`, `failed` or `interrupted` (was `queued`, `running`, `succeeded`, `failed`), and a draft that cannot run answers `422`.
- `GET /tenants/{tenant}/services/{id}/eval-runs` lists eval runs with `metrics`, `judges` and `incomplete`; runs from before are no longer listed.
- An eval run's `provenance.services` names the service it tested, `<tenant>/<service>@<version>#<config hash>`.

### 2026-10-30: case types judged as evaluators

- The `contract` evaluator is version 2: it scores an exact case's text (`exact-text`, 0 when the case has no text) and counts an empty answer as a refusal on a must_reject case.
- `judge:criteria` scores criteria cases. A run's provenance names it with its version and model, `judge:criteria@<version>+<model>`; labels and calibration are kept under `judge:criteria`.
- The eval capability (`platform.eval.run`) takes `avoidAsJudge`, models the run's judges must not share a family with; a portal test run's judge also avoids the service's own models.

### 2026-10-30: judges that answer later (evaluator@2)

- Registering an evaluator plug-in under `evaluator@1` answers `400`; one stored under it judges nothing until it is registered again under `evaluator@2`.
- Every score in an eval run has a `state`: `scored`, `not-applicable`, `pending`, `failed` or `missing`. A run stored before reads with the state its value implies.
- `GET /eval-tasks/{task}` can answer `waiting-for-scores` with how many scores are pending, and an eval run has `incomplete`, naming each judge with missing or failed scores.
- A gate fails when its metric has missing or failed scores in its split, in the run or, for a no-regression gate, in its baseline.

### 2026-10-26: rights stay within their scope

- Saving or attaching an API key policy answers `403` when the policy's scopes need a right the person lacks: `admin` needs all five rights, `ingest` needs `manage-datasets`. API keys, machine clients and operators are unchanged.
- `POST /tenants/{tenant}/import` needs `spec.riskConfirmation` for limited and high risk services, like `POST /definitions`, also on a dry run. The stored `by` and `at` are the importing person and the time of import.
- `POST /tenants/{tenant}/tool-connections` stores `writes: false` unless an operator registers it. Write operations are switched on by an operator decision.
- Token counts and cost are left out without `view-usage`:
  - `GET /tenants/{tenant}/overview`: `usageThisMonth` and the `usage` of each recent task.
  - `GET /tenants/{tenant}/tasks` and `GET /tenants/{tenant}/tasks/{task}`: `usage`.
  - `GET /tenants/{tenant}/tasks/{task}/timeline`: `inputTokens`, `outputTokens`, `costOre`, `costMicroNok`, `priced`, the token and cost fields of `stats`, and the tokens of each step. The person who started the task still sees them.
  - Batch runs (`GET /tenants/{tenant}/services/{id}/batch-runs`, a run and its export) and project runs: `tokens`, `costMicroNok`, `cap`, `perItem` and `costApproval`, and the token and cost columns of the export. The person who started the run still sees them.
  - Project subscriptions: `spentThisMonth`.
  - Eval runs: `cost` and `tokens`.
  - Trigger runs: `usage` and `costMicroNok`.
  - Pipeline executions: `report.usage`.

### 2026-10-16: tenant secrets are bound to hosts

- A tenant secret is used only for the hosts it is set for. `PUT /tenants/{tenant}/secrets/{name}` takes `allowedHosts`, required for a new secret. `PUT /tenants/{tenant}/secrets/{name}/hosts` changes them and needs `manage-services`. See [access.md](access.md#tenant-secrets).
- `GET /tenants/{tenant}/building-blocks/secrets` lists `allowedHosts` for each secret.
- Registering a tool connection whose secret is not set for its addresses answers `400`.

### 2026-10-12: one consistent API

Changes a client may notice. The rules behind them are in the sections above; tests in `apps/api/src/api-consistency.test.ts`, `admin-tasks.test.ts` and `openapi/coverage.test.ts` check every route against them.

Change reason

- Every audited write requires `change-reason` (at least 10 characters). These accepted none before and stored a fixed text: service drafts, batch-run start, cancel and retry, risk confirmations, skill create, save, copy, import, attachments and fixes, dataset uploads, enrichment apply and revert, connector sync and credentials, block register, adopt, approval request, withdraw and settings, engine-switch start, retry and cancel, test case candidates, plug-in contract-test reruns. Operator plug-in writes now need 10 characters, not just any text.
- Proposal decisions, operator proposal decision and status, engine-switch activate and rollback, and operator block, skill-share and onboarding decisions read the reason from the header only. A `reason` in the body is ignored, except on `POST /operator/tenants/{tenant}/content-reason`.
- Review edits and approve (`/tenants/{tenant}/tasks/{task}/review/*`), `POST /operator/quality/matrix/runs`, `POST /tenants/{tenant}/clients/{id}/webhook/test` and batch-run start, cancel and retry are audited admin tasks: they need `change-reason` and answer with a `genai-task` header. Without a reason, the webhook test sends nothing.
- `/openapi.json` marks `change-reason` as a required header on every audited write.

Status codes

- A tenant the caller cannot reach answers `404`, never `403`, on every tenant route. This changed for proposals, skills, skill tools, building blocks, step-flow blocks, risk confirmations, the definition template, assistant turns, connectors, private networks, tool connections, tenant secrets, definitions, timeline, settings, pins, export, import and audit. At the time an operator without a support session got `404` too; since 2026-11-25 operators reach every tenant (ADR 0072). Building-block rights are checked on the acting principal.
- `404` instead of `400` or `403`: `DELETE /tenants/{tenant}/clients/{id}` for an unknown client; revoke or rotate of an unknown key, and rotate of a revoked key; execute and delete of an unknown pipeline.
- A concurrent review edit answers `409`, not `500`. A refused risk confirmation answers `400` or `403` problem+json, not `500`. `POST /tenants/{tenant}/eval-runs` with missing fields answers `400`, not `500`. `POST /mock/dev-login` for an unknown person answers `404`, not `500`.
- Creating a pipeline answers `201`, like creating a dataset.

Error bodies

- Every error outside `/v1`, A2A and MCP is `application/problem+json`. Changed: config routes (gates, guardrail rules, test sets, datasets, catalogue, pipelines) sent `application/json`; step-flow blocks 401 and 404; playground 502 (was `{ status: "unavailable" }`, now a problem with `type: urn:genai:problem:playground-unavailable`, `setup`, `code`); skill publish 422 (still carries `ok: false` and `requirements`); `/models` (was `{ error }`); `/api/tools/call` and `/api/tools/openapi.json` (one shape that keeps `error`, with a numeric `status` instead of `"error"`); unknown `/api/*` paths (still `error: "API endpoint not found"`).
- Titles and details are translated by `Accept-Language` everywhere, including the tenant-gate refusals and engine-switch refusals.

Lists

- These answer `{ "data": [...] }` instead of a bare array: `GET /tenants/{tenant}/test-sets`, `/tenants/{tenant}/eval-runs`, `/tenants/{tenant}/feedback`, `/tenants/{tenant}/definitions`, `/tenants/{tenant}/audit`, `/operator/tenants`, `/settings`, `/settings/defaults`, `/settings/defaults/{key}/changelog`.

Other

- Service eval runs no longer show the lease fields `owner` and `heartbeatAt`.
- `GET /tenants/{tenant}/eval-runs/{runId}` finds both kinds of run and tells them apart with `kind` (`service` or `kernel`); see [work.md](work.md).
- `GET /eval-tasks/{task}` answers the same from every instance, except `waiting-for-scores`, which only the instance running the eval knows.
- `GET /operator/tasks?status=` filters on every task status; an unknown status answers `400`.
- `GET /operator/tracing` no longer has the always-empty `tenants` member.
- Pipeline `/versions` marks the version that removed the pipeline with `deleted: true`.
- `PUT /tenants/{tenant}/secrets/{name}` is open to `register-building-blocks` as well as `manage-services`, like the admin action.
- `GET /tenants/{tenant}/datasets/{id}/uploads` needs only membership, like reading the dataset; changing uploads still needs `manage-datasets`.
- The hooks reference matches the responses: the tenant hook `PUT` answers without `changedBy` and `changedAt`, a hook test includes `payload`, and built-ins include `description` and `configSchema`.

## Areas

| Tag                      | Guide                          |
| ------------------------ | ------------------------------ |
| Frontend                 | [frontend.md](frontend.md)     |
| Services and definitions | [services.md](services.md)     |
| Datasets and knowledge   | [datasets.md](datasets.md)     |
| Access and extensions    | [access.md](access.md)         |
| Work and quality         | [work.md](work.md)             |
| Operations               | [operations.md](operations.md) |
| Platform                 | [platform.md](platform.md)     |

To build a frontend for end users, read [Build a frontend](../build-a-frontend.md) and the [Frontend contract](../frontend-contract.md) first.
