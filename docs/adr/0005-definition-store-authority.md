# 0005 Definition store authority

Status: accepted, 2026-10-12 (built; seeded definitions follow git until someone else publishes, 2026-12-06; datasets in git follow it field by field, 2026-12-09). Proposed 2026-10-06

## Decision

- The database is authoritative for service definitions, test sets and settings. Published versions are immutable.
- Definitions kept in git, such as Digdir's own services, are applied through the same publish path as the portal: at startup each file that has no published version is published as the admin task `platform.service.publish` by `platform:seed` and audited in the tenant's log. A definition whose latest version `platform:seed` published and that differs from git gets the git file as its next version, by `platform:seed`, with the reason «follows the git file …»; for a service that goes where any publish goes (ADR 0004), so a `prod` pinned beside a test edition stays where it is. A definition anyone else published last is left alone and stays drifted. Git is a client, not a second source of truth, and `GET /operator/definitions/drift` reports each file as in sync, drifted (with the differing paths), not published, or missing from git.
- Platform datasets in the catalogue file (`knowledge.yaml`) follow the same rule field by field. Git gives a dataset its first version. A change through the API (`PUT /operator/datasets/{id}`, `PUT /operator/catalog/dataset/{id}` or an engine switch) stores the whole entry as before, audited as `platform.catalog.publish` with who and why, and records the fields that person set as a `dataset-edits` entry beside it. At every start those fields keep the person's value and every other field takes the value in git, so a git change to a field nobody edited reaches the dataset. Saving git's value hands the field back to git. An entry stored before the fields were recorded keeps every field it differs from git in until it is saved again. `GET /operator/definitions/drift` lists each dataset in git under `datasets` as in sync, drifted (each differing field with the git and the live value) or removed.
- **Platform wiring** (which plugins exist and how they are connected) is read once at boot and fails fast.
- **Definitions** are tenant data: validated at publish, loaded per invocation by version, and cached.
- A stored definition that no longer validates, for example after a plugin upgrade, is quarantined. Its services report `misconfigured`. It never stops the process for other tenants.

## Why

The plan said both "config is read once at boot" and "tenants edit config in the portal", and had git and a database overlay with no rule for which wins.

## Consequences

- One publish path for humans, git automation, the builder assistant and the optimiser.
- A redeploy never wipes or ignores portal changes.

## Verified by

- Git publishes a definition with no version as `platform:seed`: `apps/api/src/definition-sources.test.ts` "seeding publishes through the admin task as platform:seed and is audited in the tenant log"
- A seed-owned definition follows git: `apps/api/src/definition-sources.test.ts` "publishes the git definition as the next version when the seed published the latest and git has changed"
- A person's publish is kept and drifted: `apps/api/src/definition-sources.test.ts` "keeps a definition a person published since, and reports it as drifted"
- An operator's dataset text survives a restart: `apps/api/src/configurables.test.ts` "an operator's description survives a restart with an unchanged knowledge.yaml"
- A git change to an unedited dataset field arrives: `apps/api/src/configurables.test.ts` "a git change to a field nobody edited reaches the dataset at the next start"
- A person's dataset field is kept and drifted: `apps/api/src/configurables.test.ts` "a person's edit is kept when git changes the same field, and shows as drift"
- Saving git's value hands the field back: `apps/api/src/configurables.test.ts` "saving git's value hands the field back to git"
- An older entry keeps its differences: `packages/composition/src/catalog-registry.test.ts` "an entry stored before edits were recorded keeps every field it differs from git in"
