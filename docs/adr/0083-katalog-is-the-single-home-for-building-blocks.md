# 0083 Katalog is the single home for building blocks

Status: accepted, 2026-12-06 (built; the only Katalog since 2026-12-09, when `serviceV4` was removed). Proposed 2026-12-04

Left: shared services in Katalog, copying, sharing, withdrawing and deleting a building block from Katalog, and rolling back a version. These wait for API endpoints; the portal hides them against a real API. Techniques moved to ADR 0084, 2026-12-04.

Builds on ADR 0031, ADR 0050 and the Katalog v3. Where a building block is made stays ADR 0050's; this record says where people find, read, change and try one.

## Context

Building blocks are spread over the portal. Knowledge lives under Kunnskap (`#/datasets`), shared services under Delte tjenester (`#/shared-services`), tools, triggers, step flows and rules under Utvikler, and models and work instructions in Katalog v3. Each has its own page shape, so a person who knows one block does not know where to look for the next, and the playground only tries a model with optional knowledge, not a service.

## Decision

- **One home.** Katalog (`#/building-blocks`) lists every building block: models, tools, knowledge, work instructions and rules. Shared services join when Katalog reads them from the API; until then they stay on Delte tjenester. The front page asks "Hva vil du gjøre?" with one card per goal, then lists the most used items; `?view=all` lists everything with type chips.
- **Old routes redirect.** `#/datasets` goes to `#/building-blocks?goal=knowledge`, and `#/datasets/<id>` to `#/building-blocks/knowledge/<id>`. The old kind lists go to Katalog filtered on their type (`#/building-blocks/models` and `model` to `?view=all&type=model`, `models/in-use` to the same with `&inuse=1`, `tool` to `type=tool`, `guardrail` and `judge` to `type=rule`), and an old detail's `versions` or `used-by` tab to the item's Katalog page. The work instruction list `#/building-blocks/skill` is not redirected. Pages Katalog cannot replace yet stay where they are: `#/shared-services`, `#/datasets/new`, `#/developer/*`, registering a tool and techniques.
- **One detail page.** Every item has the same page: a header with kind, owner, status, facts and the main action («Bruk», «Be om godkjenning»), a main column with what the item is made of, and a rail with where it is used, its history and who can use it. Knowledge shows its documents and ingestion runs; a model has a short try box.
- **A change is a version.** «Endre» on a card opens it in place; «Lagre som ny versjon» asks what changed and sends it as the change reason. Against a real API this is `PUT .../building-blocks/{kind}/{id}/settings` with only the settings the schema has.
- **Prøveområde** (`#/playground`) tries models, knowledge and services side by side with the same metrics. «Frontend» (`#/playground/frontend`) tries a layout without a service and makes a new service from it. A service can be loaded from its test edition or the edition in use, and overrides there (model, knowledge and instructions, the ones the playground API applies to a service) change only the try, until «Lagre som endring i testutgaven» saves them to the draft with a reason.
- **No flag since 2026-12-09.** Katalog, Prøveområde and the new service page were behind the self-service flag `serviceV4` (which implied `serviceV3`) until both were removed with the old pages. `techniques` is a separate flag (ADR 0084); with it off, or for a service bound to no technique, «Slik svarer tjenesten» stays as in v3.
- **No faked actions.** Against a real API an action without an endpoint is hidden, never simulated.

## Why

A single page shape lets a person learn the catalogue once. Redirects keep links and bookmarks working while the old pages are retired. We first shipped it behind a flag so people could compare, then removed the flag and the old pages once the new pages had every function the old ones had.

## Consequences

- New building block kinds get a Katalog detail page, not a page of their own.
- Old Katalog screens the new one has no page for yet (Delte tjenester, new tool, new instruction, new dataset, the work instruction tabs, search engines) stay reachable from Katalog.
- What is hidden against a real API (copy, share, withdraw, delete for blocks, rollback, access changes, operations tables, test sets) needs endpoints before it can show.

## Verified by

- Old kind lists go to Katalog filtered on their type: `apps/portal/src/screens/catalogue-v4/catalogue-v4.test.tsx` "sends an old kind list to the new Katalog filtered on its type"
- Old pages redirect to Katalog: `apps/portal/src/screens/catalogue-v4/catalogue-v4.test.tsx` "sends the old knowledge and shared service pages to Katalog"
- A changed setting is saved as a new version with a reason: `apps/portal/src/screens/catalogue-v4/catalogue-v4.test.tsx` "saves a changed setting as a new version with the reason given"
- Settings changes are versioned: `apps/api/src/building-blocks.test.ts` "settings changes are versioned and report affected services"
