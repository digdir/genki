# 0001 Foundations

Status: accepted, 2026-10-12 (partly built; hosting region left to operations, 2026-10-30; one environment, 2026-11-19; search no longer on Typesense, 2026-12-06). Proposed 2026-10-06

Not built yet: rights from production Altinn. There is one genki environment (decided 2026-11-11), on production Ansattporten with rights from Entra groups since 2026-11-26 (issue #464). It is deployed from `main` with the workflows in `.github/workflows`.

## Decision

- **Language:** TypeScript on Node 24, strict mode, npm workspaces.
- **Repo:** lives in the `digdir` organisation as open source.
- **Hosting:** Azure Container Apps in the EU/EEA, in a region operations chooses (ADR 0045), infrastructure in Bicep, deploys from GitHub Actions with OIDC.
- **Search:** behind a search port so the engine can be replaced. It started on the existing Typesense instance; search now runs on genki's own knowledge database (ADR 0042), and the Typesense engine was removed on 2026-11-26 (ADR 0025).
- **Identity:** Ansattporten for employees, Maskinporten for agency systems, Altinn Autorisasjon for access decisions (in production, rights come from Entra groups until Altinn is connected; ADR 0027), Entra ID for Digdir operators. An agency is a tenant, keyed on organisation number.
- **Order of work:** parity with digdir-headless-rag first, measured by its contract tests and golden sets, before any new features. Parity for the scope in ADR 0017 came first; new features followed from 2026-10-07.

## Why

- TypeScript had first-class SDKs for MCP, OpenAI and Typesense (the search engine at the start), and is the language the Kunnskapsassistenten frontend and most of the public sector already use.
- TypeScript widens the pool of people who can maintain the platform.
- The platform is hosted by Digdir and consumed by agencies, like Altinn, so it uses the national identity and authorisation solutions instead of its own.

## Verified by

- No Altinn rights outside dev mode unless configured: `apps/api/src/altinn-pdp.test.ts` "GENAI_MOCK_RIGHTS never replaces the real Altinn PDP outside dev mode"
- Rights can come from Entra groups instead of Altinn: `apps/api/src/altinn-pdp.test.ts` "asks no Altinn when Entra groups give the rights and ALTINN_PDP_URL is empty, and permits nothing through it"
- Entra logins are trusted only with a group set: `packages/composition/src/entra-groups.test.ts` "trusts no Entra login when no group is set"
- Parity scope is checked against the ADR 0017 table: `apps/parity/src/divergences.test.ts` "lists every row of the ADR table the harness checks, word for word"
