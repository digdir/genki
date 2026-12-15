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
- `GET /tenants/{tenant}/eval-runs/{runId}` finds both kinds of run and tells them apart with `kind` (`service` or `kernel`); see [work.md](../work.md).
- `GET /eval-tasks/{task}` answers the same from every instance, except `waiting-for-scores`, which only the instance running the eval knows.
- `GET /operator/tasks?status=` filters on every task status; an unknown status answers `400`.
- `GET /operator/tracing` no longer has the always-empty `tenants` member.
- Pipeline `/versions` marks the version that removed the pipeline with `deleted: true`.
- `PUT /tenants/{tenant}/secrets/{name}` is open to `register-building-blocks` as well as `manage-services`, like the admin action.
- `GET /tenants/{tenant}/datasets/{id}/uploads` needs only membership, like reading the dataset; changing uploads still needs `manage-datasets`.
- The hooks reference matches the responses: the tenant hook `PUT` answers without `changedBy` and `changedAt`, a hook test includes `payload`, and built-ins include `description` and `configSchema`.
