# 0027 Platform rights

Status: accepted, 2026-10-12 (built; test-runner keys in the locked test environment, ADR 0033, 2026-11-10; keys and clients get only granted rights, 2026-11-11; limits set by operators, 2026-11-12; test-runner keys by their own switch, ADR 0033, 2026-11-21; quota set by approving a quota request, 2026-11-25; operators without support sessions, ADR 0072, 2026-11-25; system users without a registration get nothing, 2026-11-30; rights from Entra groups in production stated, 2026-12-06). Proposed 2026-10-07

## Decision

Access within a tenant is split into five rights, each an action on the platform's Altinn resource (`urn:altinn:resource:digdir-genai-platform`):

| Action                     | Label                   | Needed for                                                                                                                                    |
| -------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `use-services`             | Bruke tjenester         | Invoking services                                                                                                                             |
| `manage-services`          | Administrere tjenester  | Definitions, settings, skills, tools and secrets, test sets, keys, adoption                                                                   |
| `manage-datasets`          | Administrere datasett   | Datasets, pipelines, search engines and engine switches                                                                                       |
| `register-building-blocks` | Registrere byggeklosser | Registering building blocks and tool connections, setting and deleting secrets, and, with Administrere tjenester, approving level-3 proposals |
| `view-usage`               | Se forbruk og kostnad   | Usage and cost                                                                                                                                |

- **Legacy actions still work.** When a token or PDP answer has none of the five actions, `read` maps to Bruke tjenester and Se forbruk og kostnad, and `write` to the four others plus Se forbruk og kostnad. Once any of the five is present, only those count.
- **The rights come from the Altinn PDP.** Ansattporten lists the organisations where the person has access to the resource, without actions. The API asks the PDP which actions the person has for each listed organisation and caches the answer for two minutes. Actions in a token are used as they are. When the PDP fails, the person gets no rights for that organisation. In production today rights come from Entra groups, not the PDP, until genki is connected to production Altinn (ADR 0001, ADR 0033): an Entra login through Ansattporten in `OPERATOR_ENTRA_GROUPS` is an operator, one in `MEMBER_ENTRA_GROUPS` gets every right in `PLATFORM_TENANT`, and one in `SERVICE_ENTRA_GROUPS` may only use the service of the hosted client it logs in through. The PDP path is built and used where `ALTINN_PDP_URL` is set.
- **Routes check rights after tenant access.** A route first checks that the principal may act for the tenant at all (404 otherwise), then the right for that action (403 "Du trenger rettigheten «…»").
- **Invoking a service requires `use-services`.** The playground needs Administrere tjenester or Administrere datasett, because it runs drafts.
- **Operators** get every right in any tenant and change its configuration directly with a change reason; reading its content needs the day's content reason ([ADR 0072](0072-operators-own-the-platform.md)). An operator is never one of the tenant's people: Altinn rights stay the tenant's.
- **Administrere tjenester does not cover the limits Digdir sets.** The settings marked `operatorOnly` (ADR 0006), such as the monthly token quota, are set, removed and pinned for a tenant only by an operator (ADR 0072), directly or, for the monthly token quota, by approving the tenant's quota request.
- **Keys and clients get only the rights they were granted.** A system principal (an API key, a Maskinporten client or a system user) has no right by default; a missing or empty grant means nothing. An API key's scopes are its grant in its own tenant: `admin` gives all five rights and `ingest` gives Administrere datasett. A Maskinporten client's or a system user's registration grants the services it may call (ADR 0008), never a platform right, and one without a registration gets nothing. Only people, operators and the platform's own principals (issuer `platform` or `urn:genai:worker`) are exempt from this rule, and people get their rights from Altinn as above. `platformRightsOf` in `packages/identity/src/platform-rights.ts` holds the rule.

## Why

Before this, any Altinn action gave full tenant administration. Agencies need to let someone run services, or manage a dataset, without letting them publish services or register code. Altinn already holds who may do what for an organisation, so the rights live there and not in the platform.

## Consequences

- The portal shows the person's rights per organisation and hides or disables what they cannot do; the API is still what enforces it.
- Admin actions check rights too, not only the routes. `adminActionRights` in `apps/api/src/rights.ts` maps every admin action to the right it needs, or to operators only, and `admin.perform` checks it before the handler runs, so a module calling a handler directly gets the same refusal. An action missing from the map needs Administrere tjenester, and a test fails when a registered action is missing. The check applies to people with Altinn actions and to every API key and Maskinporten client, which hold only their granted rights; operators and the platform's own principals keep their access. A test-runner key where `GENAI_TEST_RUNNER_KEYS=true` (ADR 0033) is the exception: it may only publish, change the lifecycle of, and save or delete the draft of a definition whose id starts with `smoke-`.
- A person with Altinn actions can only save or attach an API key policy whose scopes stay within their own rights, and can only rotate a key whose own scopes and policy scopes stay within them. `admin` needs all five rights and `ingest` needs Administrere datasett. Tests: `apps/api/src/key-policies.test.ts`, "a person with only manage-services cannot rotate a key whose policy grants admin" and "rotating a key within the rights of the person still works and keeps its policy".
- Token counts and cost of a tenant's runs and totals are shown only to people with Se forbruk og kostnad. The person who started a task or a batch run still sees its own numbers.

## Verified by

- Legacy read and write map to the new rights: `packages/identity/src/platform-rights.test.ts` "old read/write responses map to the new rights"
- Clients get no right in their own organisation: `packages/identity/src/platform-rights.test.ts` "gives a Maskinporten client or system user no right in its own organisation"
- Keys get only the rights their scopes grant: `packages/identity/src/platform-rights.test.ts` "gives an API key only the rights its scopes grant, in its own organisation"
- Every admin action has a required right: `apps/api/src/admin-rights.test.ts` "every admin action has a required right"
- A person cannot rotate a key above their rights: `apps/api/src/key-policies.test.ts` "a person with only manage-services cannot rotate a key whose policy grants admin"
- Rotating within the rights still works: `apps/api/src/key-policies.test.ts` "rotating a key within the rights of the person still works and keeps its policy"
