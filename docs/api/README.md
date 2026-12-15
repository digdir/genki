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

The public `/v1` routes are what other systems build on, so CI refuses a breaking change to them unless an entry in [changes/](changes/) announces it. [openapi-v1.json](openapi-v1.json) is the `/v1` part of `/openapi.json`, written by `apps/api/src/openapi/public-api.test.ts` (refresh it with `npx vitest run apps/api/src/openapi/public-api.test.ts -u`). `npm run api:compat` compares it with the copy on `origin/main`, or the base of the pull request in CI. These are breaking:

- a removed path or method;
- a removed response field, a field that is no longer always present, or a removed success response;
- a new required request field, parameter or body;
- a narrowed type or enum: a request accepts less than before, or a response can send a type or value it could not before (such as `null`);
- a changed auth requirement: an open operation that starts to need a credential, the reverse, or another security scheme.

To announce one, add a file `changes/<date>-<slug>.md` that starts with `### <date>: <title>` and has a line naming the operation in backticks as the method and path, such as `` `POST /v1/chat/completions` ``. One file per change keeps pull requests from conflicting. Only lines added in the same change count. Changes outside `/v1` go in the same folder, but CI does not check them, nor path parameter schemas or `additionalProperties`. [changes/](changes/) holds every entry; `npm run api:changes` prints them newest first, the same day by file name.

`npm run definitions:compat` checks every YAML or JSON file in the repository that is a service, step flow, skill or block definition (seeds, examples and fixtures) against the current schema, including the strategy, tool and guardrail settings. Models, datasets, rerankers, tools and blocks are not looked up, since each environment has its own. Give it the path to a tenant export (`GET /tenants/{tenant}/export`) or a folder of definitions to check those instead.

### Answers match the description

`apps/api/src/openapi/described-fields.test.ts` boots the platform with a service, a dataset, a pipeline and a finished run, calls every tenant and operator GET, and checks each answer against its documented response with every object closed: a field, a status or a JSON content type the description leaves out fails, one line per gap naming the route, the field and what to change. Objects with `additionalProperties` stay open. Each route is also called without a credential and, on `/tenants`, as another organisation's person: it must refuse, with a status and body its description lists. Routes it cannot call with success yet are listed by name in the test, and the list must match what happened, so a route that starts answering comes off it. Request bodies, writes and `/v1` answers are not checked by it.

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
