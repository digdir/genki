# Architecture decisions

Each record says whether it is built, and names what is missing if not. Numbers that are not listed (0009, 0012 to 0014, 0016, 0018 and 0019) were withdrawn or merged into other records before the repository was published. 0056 and 0074 were never used on main.

A record's `Status:` line starts with `proposed`, `accepted`, `superseded` or `withdrawn` (a superseded record names the record that replaced it, with a link), then the date, then in brackets how much is built, starting with a build state such as `built`, `partly built` or `not built`. The table under Records is built from each record's heading and the first clause of that bracket: change the record's `Status:` line and run `npm run adr:index`, never the table. `npm run adr:check` fails while the table is not what the records give.

## Verified by

A record names the tests that prove its claims in a `## Verified by` section at the end, one line per claim:

```markdown
## Verified by

- Strangers are refused: `apps/api/src/rights.test.ts` "refuses a caller from another tenant"
```

The claim in a few words, a colon, the test file in backticks, then the exact title of an `it`, `test` or `describe` in that file in double quotes. `npm run adr:check` runs in CI and in `npm run verify` and fails when:

- a named file does not exist, or has no test with that title that CI always runs: a test that is `.skip` or `.todo`, conditional (`.skipIf`, `.runIf`), or inside such a `describe` does not count,
- two records share a number (gaps are fine),
- a link points at a record that does not exist, or a `Status:` line has another value,
- an accepted record added or changed in the pull request has no `## Verified by`,
- the table under Records is not what the records give (`npm run adr:index` writes it; `npm run adr:index -- --check` only checks it).

It also prints a note, and does not fail, for each record that names a file the change edits while the record itself is left alone. Update the record, or say in the pull request why it still holds. The note covers whole paths in backticks to files under `apps/`, `packages/`, `infra/`, `scripts/`, `docker/` and `.github/` (not Markdown or HTML), and folders only when written with a slash at the end. It comes when the file is deleted or moved, or at least 30 lines of it are added and removed together. A list in `scripts/adr-check.ts` leaves out the named files that are edited most often, so those never give a note. No note does not mean that no record is stale. In CI the change is compared with the base GitHub gives, which can be older than the main it is tested on, so a note there can come from main; `npm run verify` compares with the merge base.

Accepted records from before the rule are listed in [verified-by-baseline.txt](verified-by-baseline.txt). The list may only shrink: a record that gets the section, or is changed, leaves it. The check reads titles that are string literals, template strings (a `${...}` matches any text) and `it.each` tables (`%s` and `$name` match any text). A title built only from a variable or a function call cannot be matched; name another test, or give that one a literal title.

## Records

<!-- adr-index -->
<!-- prettier-ignore-start -->
| ADR | Title | Status |
| --- | --- | --- |
| [0001](0001-foundations.md) | Foundations | Accepted, partly built |
| [0002](0002-paradigm-neutral-kernel.md) | A paradigm-neutral kernel | Accepted, built |
| [0003](0003-evaluation-is-part-of-the-platform.md) | Evaluation is part of the platform | Accepted, built |
| [0004](0004-service-capability-and-version.md) | Service, capability and version | Accepted, built |
| [0005](0005-definition-store-authority.md) | Definition store authority | Accepted, built |
| [0006](0006-configuration-layers.md) | Configuration layers and resolution | Accepted, built |
| [0007](0007-paradigm-neutral-service-definition.md) | Paradigm-neutral service definition | Accepted, built |
| [0008](0008-principal-model-and-api-key-bridge.md) | Principal model and the API-key bridge | Accepted, built |
| [0010](0010-admin-operations-and-audit.md) | Admin operations and audit | Accepted, built |
| [0011](0011-retention-erasure-and-archiving.md) | Retention, erasure and archiving | Accepted, built |
| [0015](0015-tenant-tools-and-secrets.md) | Tenant-provided tools and secrets | Accepted, built |
| [0017](0017-parity-scope-and-intentional-divergences.md) | Parity scope and intentional divergences | Accepted, built |
| [0020](0020-changes-made-by-ai.md) | Changes made by AI | Accepted, built |
| [0021](0021-model-access-through-protocol-adapters.md) | Model access through protocol adapters | Accepted, built |
| [0022](0022-tenant-isolation-in-postgres.md) | Tenant isolation in Postgres | Accepted, built |
| [0023](0023-extension-model.md) | Extension model | Accepted, partly built |
| [0024](0024-skills-as-a-definition-kind.md) | Skills as a definition kind | Accepted, built |
| [0025](0025-search-engine-switching.md) | Search engine switching | Accepted, built |
| [0026](0026-builder-assistant-and-proposals.md) | Builder assistant and proposals | Accepted, built |
| [0027](0027-platform-rights.md) | Platform rights | Accepted, built |
| [0028](0028-custom-logic-from-outside.md) | Custom logic comes from outside | Accepted, partly built |
| [0029](0029-language-instructions.md) | Language instructions | Accepted, built |
| [0030](0030-frontends-from-schemas.md) | Frontends from schemas | Accepted, partly built |
| [0031](0031-services-variants-and-ways-of-working.md) | Services, variants and ways of working | Accepted, partly built |
| [0032](0032-the-portal-is-one-client.md) | The portal is one client | Accepted, built |
| [0033](0033-locked-test-environment.md) | Locked test environment | Accepted, built |
| [0034](0034-tokens-in-the-browser.md) | Tokens in the browser | Accepted, built |
| [0035](0035-operator-login.md) | Operator login | Proposed, partly built |
| [0036](0036-delegating-platform-rights.md) | Delegating platform rights | Proposed, partly built |
| [0037](0037-simple-and-developer-view.md) | Owner pages and developer tools in the portal | Accepted, partly built |
| [0038](0038-ai-gateway.md) | The AI Gateway as a usage source, key issuer and model route | Proposed, partly built |
| [0039](0039-parquet-sources.md) | Parquet sources | Proposed, built |
| [0040](0040-evaluating-with-langfuse.md) | Evaluating with Langfuse | Accepted, partly built |
| [0041](0041-durable-jobs-on-pg-boss.md) | Durable jobs on pg-boss | Accepted, partly built |
| [0042](0042-the-knowledge-database.md) | The knowledge database | Proposed, partly built |
| [0043](0043-code-runs-in-agentctl.md) | Code runs in agentctl, not in the platform | Proposed, partly built |
| [0044](0044-stateless-openai-responses.md) | Stateless OpenAI Responses behind the model port | Accepted, built |
| [0045](0045-data-stays-in-the-eu-eea.md) | Data stays in the EU/EEA; the region is an operating detail | Proposed, partly built |
| [0046](0046-admin-mcp-for-coding-agents.md) | Coding agents work on genki through a local admin MCP server | Proposed, built |
| [0047](0047-one-governed-path-for-model-operations.md) | One governed path for model operations | Accepted, partly built |
| [0048](0048-connections-serve-many-apis.md) | Connections serve many APIs, models bind one per operation | Proposed, partly built |
| [0049](0049-any-provider-api-through-descriptors.md) | Any provider API through descriptors | Accepted, partly built |
| [0050](0050-building-blocks-are-made-where-they-are-found.md) | Building blocks are made where they are found | Accepted, partly built |
| [0051](0051-a-new-service-is-a-draft-on-the-server.md) | A new service is a draft on the server | Proposed, built |
| [0052](0052-answers-cite-excerpts.md) | Answers cite excerpts, not whole documents | Proposed, built and in use |
| [0053](0053-building-blocks-for-assistants.md) | Building blocks for assistants | Accepted, partly built |
| [0054](0054-an-assembly-draws-an-assistant-from-a-layout.md) | An assembly draws an assistant from a layout | Accepted, partly built |
| [0055](0055-conversion-parts.md) | Conversion parts | Proposed, partly built |
| [0057](0057-a-caller-stops-a-run-it-started.md) | A caller stops a run it started | Accepted, built |
| [0058](0058-the-states-organisation-as-a-synced-register.md) | The state's organisation as a synced register | Accepted, register built |
| [0059](0059-demos-are-records-in-the-api.md) | Demos are records in the API | Accepted, partly built |
| [0060](0060-people-and-service-access-from-altinn.md) | People and service access from Altinn | Proposed, built against the local fakes |
| [0061](0061-genki-hosts-a-services-assistant.md) | genki hosts a service's assistant | Accepted, partly built |
| [0062](0062-a-service-owner-adds-a-hostname.md) | A service owner adds a hostname | Proposed, partly built |
| [0063](0063-a-service-theme-from-designsystemet.md) | A service's theme comes from Designsystemet | Accepted, built |
| [0064](0064-a-hostname-chooses-the-service-environment.md) | A hostname chooses the service environment | Proposed, partly built |
| [0065](0065-assistant-layout-in-the-definition.md) | A service keeps its assistant layout in its definition | Proposed, partly built |
| [0066](0066-genki-serves-a-cited-remote-pdf.md) | genki serves a cited remote PDF from allowed origins | Accepted, built |
| [0067](0067-interface-blocks-are-block-definitions.md) | Interface blocks are Block definitions | Proposed, partly built |
| [0068](0068-layered-agent-prompt.md) | The agent prompt layers the owner on a platform base | Accepted, built |
| [0069](0069-code-blocks-run-in-a-sandboxed-frame.md) | Code blocks run in a sandboxed frame from a block origin | Accepted, built, not deployed |
| [0070](0070-versioned-content-master-keys.md) | Versioned content master keys | Proposed, built |
| [0071](0071-feature-flags.md) | Feature flags | Accepted, built |
| [0072](0072-operators-own-the-platform.md) | Operators own the platform | Proposed, built |
| [0073](0073-design-connector-for-claude.md) | Designers send designs from Claude through a connector | Proposed, built, behind `blockStudio` and `GENAI_PUBLIC_API_URL` |
| [0075](0075-live-co-editing-of-block-drafts.md) | People and Claude edit a block's working draft live | Accepted, partly built |
| [0076](0076-dependencies-earn-their-place.md) | Dependencies earn their place | Accepted, built |
| [0077](0077-one-upload-intake-two-destinations.md) | One upload intake, two destinations, and kept documents per user | Accepted, partly built |
| [0078](0078-one-verifier-at-the-end-of-an-agent-run.md) | One verifier at the end of an agent run, per claim, with an abstain policy | Accepted, built behind `verification: final` |
| [0079](0079-agentic-blocks-and-recipes-inside-a-service.md) | Agentic building blocks and recipes inside a service | Superseded, partly built |
| [0080](0080-run-toolbox-for-own-engines.md) | Run toolbox for own engines and external blocks | Accepted, not built |
| [0081](0081-a-project-goal-joins-the-answer-instructions.md) | A project's goal joins the answer instructions | Accepted, built |
| [0082](0082-numbers-tools-over-synced-open-data.md) | Numbers tools over synced open data | Accepted, built for the state accounts, `state-accounts@1`, and for Stortinget's cases and written questions, `stortinget@1` |
| [0083](0083-katalog-is-the-single-home-for-building-blocks.md) | Katalog is the single home for building blocks | Accepted, built |
| [0084](0084-techniques-are-step-flows-with-slots-and-presets.md) | Techniques are step flows with slots, presets and fixed guarantees | Proposed, partly built |
| [0085](0085-figures-come-from-a-tools-data.md) | Figures under an answer come from a tool's data | Accepted, built for `state-organisation@1` and `state-accounts@1` |
| [0086](0086-who-logs-in-to-a-hosted-app.md) | Who logs in to a hosted app | Accepted, built against the mock login and local fakes |
| [0087](0087-extracted-figures-with-cell-sources.md) | Extracted figures show the source of every cell | Accepted, built |
| [0088](0088-a-login-s-memory-in-a-service.md) | A login's memory in a service | Accepted, built |
| [0089](0089-plan-turns-and-refine.md) | Plan turns and refine: the user steers a long run before and after it | Proposed, built in the `sparring` technique, `plan@1`, `refine@1`, `plan-covered@1`, `scope@1` and the scope card, the first step of the `deep-research` technique, `/v1`, the stored conversation and the hosted assistant |
| [0090](0090-suggested-follow-up-questions.md) | Suggested follow-up questions after an answer | Proposed, built in the platform's strategy wrapper `withFollowUps`, `/v1`, `@genai/client` and the hosted assistant |
| [0091](0091-deep-research-per-question.md) | Chat modes per question, deep research first | Proposed, built in `/v1`, `@genai/client`, the hosted assistant and the API |
| [0092](0092-the-portal-previews-a-service-with-its-own-app.md) | The portal previews a service with its own app | Accepted, partly built |
| [0093](0093-documents-a-filter-keeps.md) | The documents a filter keeps, and leaving some out | Proposed, built |
| [0094](0094-dataset-licence-and-source-owner.md) | A dataset's licence and source owner | Proposed, built in the API, the catalog, `knowledge.yaml` and the portal's dataset settings |
| [0095](0095-a-cited-pdf-page-is-drawn-in-the-browser.md) | A cited PDF page is drawn in the browser, with the cited part's box | Proposed, built for datasets whose PDFs are converted with Docling |
<!-- prettier-ignore-end -->
