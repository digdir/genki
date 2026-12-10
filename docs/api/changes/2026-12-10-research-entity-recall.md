### 2026-12-10: research test sets can expect entities

- `expected.research` takes an optional `entities` list (one to twenty, each a `name` with optional `aliases`, `notFound` and `note`), on `POST /tenants/{tenant}/test-sets`, `PUT /tenants/{tenant}/test-sets/{id}` and in `GET` answers.
- `gold` and `keyFacts` are now optional on `expected.research`. A research expectation needs gold documents with key facts, or entities, or `scope.orgs`.
- The `research` evaluator also scores `research.entity-recall`: the share of the expected entities the answer covers, with an entity marked `notFound` covered by saying the figure was not found. It is left out when the case names no entities.
- New built-in gate: `research-entity-recall` (no decrease).
