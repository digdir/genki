# 0008 Principal model and the API-key bridge

Status: accepted, 2026-10-12 (built; Entra logins in the locked test environment are tenant principals, ADR 0033, 2026-11-03; test-runner keys in the locked test environment, ADR 0033, 2026-11-10; Maskinporten clients get no platform right, 2026-11-11; Ansattporten logins only from registered or trusted clients, 2026-11-12; test-runner keys by their own switch, ADR 0033, 2026-11-21; vendor clients and system users registered like other clients, 2026-11-30; operators by Entra group, as built, 2026-12-06). Proposed 2026-10-06. Amended 2026-10-12: the legacy key flag is removed.

## Decision

- Every caller becomes a `Principal` with a kind, issuer, subject and tenant. The tenant is an organisation number.
- Per issuer:
  - **Ansattporten:** subject is a pseudonymous id. The national identity number is kept only in an identity table, never in events. Tenant is the organisation the person chose, from the Altinn rights in the token. The token's `client_id` must be a client a tenant registered, which confines the login to that client's service and tenant, or one of the platform's own clients in `EMPLOYEE_CLIENT_IDS`. A token from any other client, or without `client_id`, is refused.
  - **Maskinporten:** subject is the client id. Tenant is the consumer organisation; a supplier organisation is recorded separately.
  - **Systembruker:** subject is the system user id. Tenant is the customer organisation.
  - **Entra ID:** Digdir operators only, with roles. Never a tenant principal, except that a trusted Entra login through Ansattporten in one of the configured Entra groups is an employee of `PLATFORM_TENANT`, with or without lockdown (ADR 0033). Operators are recognised by Entra group (`OPERATOR_ENTRA_GROUPS`, ADR 0035), and as Ansattporten employees listed in `OPERATOR_SUBJECTS` who log in through `OPERATOR_CLIENT_IDS`.
- Managed identities are used for platform-internal calls (Key Vault, Blob, Postgres) and are never a principal on the API.
- API keys that work like headless-rag's, so KA could switch without changing how it authenticates (same header, same SHA-256 digest):
  - Every key has a tenant. A key without a tenant is rejected.
  - Key grants are a **ceiling**: effective access is the key's grants intersected with the service's grants. An empty grant list means nothing (skill-graph grants are the exception, ADR 0017); `*` means everything in the key's tenant.
  - A key bound to a service is confined to that service and tenant.
  - Key scopes are enforced, all of them.
  - A key never reaches the definition, platform and operator routes, except a test-runner key where `GENAI_TEST_RUNNER_KEYS=true` (ADR 0033): in its own tenant it reads as a principal with every platform right, changes only `smoke-` definitions, and reads an allowlist of `GET /operator` routes with platform configuration or health as a read-only operator, some of which list every tenant. The grant is set only on creation by an operator acting in the platform organisation, with an expiry of at most 90 days and a rate limit, and ignored where the switch is off.
  - There are no legacy keys. Since the headless-rag import was removed on 2026-10-09, nothing issues them, so the flag and its "empty grants mean everything" default are gone. Stored keys that relied on that default were given explicit `*` grants. The local development keys are ordinary keys: `DEV_API_KEY` has `*` grants, and `DEV_SERVICE_API_KEY` is bound to one service (`DEV_SERVICE_API_KEY_SERVICE`, default `kunnskapsassistenten`).
- The `X-User-Id` header is accepted only from keys bound to a service, and only for conversation ownership. Without it, the key owns the conversation itself.
- A Maskinporten client, or a system user, gets only what its registration grants: the services it may call. The organisation the client acts for registers it under Integrasjoner by its Maskinporten client id: for a vendor's client that is the vendor's client id, and for a system user it is the client id of the vendor system behind it, registered by the customer organisation. A client that is not registered, or whose registration was not looked up, gets nothing and answers 403 `urn:genai:problem:client-not-registered` on the client routes (`/v1`, `/models`, `/api/tools`, `/api/mcp`, `/a2a`, `/api/datasets`, `/api/facets`, `/api/conversations`). It holds no platform right (ADR 0027) in its organisation, so the organisation's routes (`/tenants/{tenant}/...`) and the evaluation routes outside them (`/eval-runs/*`, `/eval-tasks/*`, `/testcase-candidates/*`) answer 403 `urn:genai:problem:client-scope`, and an admin action or a definition publish answers 403 for the missing right. Routes under another organisation still answer 404.

## Why

The plan described identity three ways, called the key ceiling a floor, and kept a fail-open default from headless-rag. Once no client needed legacy keys, keeping the flag only kept the fail-open path alive.

## Consequences

- KA switches by changing its base URL, key, tool name and agent id. Existing conversations need an owner mapping when KA moves to Ansattporten.

## Verified by

- Employee tokens need a client_id: `packages/identity/src/verify.test.ts` "refuses an employee token without client_id"
- Grants are a ceiling and empty means nothing: `packages/identity/src/bridge.test.ts` "treats grants as a ceiling, and an empty grant list as nothing"
- An unregistered client is refused: `apps/api/src/maskinporten-clients.test.ts` "refuses an unregistered client of the organisation with client-not-registered"
- X-User-Id scopes conversations per end user: `apps/api/src/frontend-contract.test.ts` "keeps /v1 conversations per X-User-Id so each end user lists only their own"
- Test-runner keys need their grant: `apps/api/src/internal-services.test.ts` "cannot be run by an API key without the test-runner grant"
