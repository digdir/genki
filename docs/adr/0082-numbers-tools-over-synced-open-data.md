# 0082 Numbers tools over synced open data

Status: proposed, 2026-12-03 (built for the state accounts, `state-accounts@1`)

Left: the net-budgeted agencies' files (`statsregnskapet_SRS_aar_*`), data.stortinget.no and Doffin, which can follow the pattern later. DFØ's written answer on the licence (below).

## Context

People ask what the state spent: "how much did an agency spend on consultants in 2024 compared with 2023?", "what did the agencies under a ministry spend in 2025?", "what was appropriated on a post against what was spent?". Documents say why money was spent, but they do not hold comparable figures, and a model must not add up numbers from text.

DFØ publishes the state accounts as open files at `https://statsregnskapet.dfo.no/nedlasting/`, with no API and no login:

- `statsregnskapet_aar_{2014..}.zip`, one CSV a year. The 2024 file is 131.5 MB, 278,750 rows, latin1, `;` between quoted fields, a decimal comma and 28 columns. A row is one month, one agency (org number), one chapter and post, one account type (artskonto, with kontogruppe and kontoklasse above it) and an amount. There are no projects, contracts or suppliers.
- `bevilgninger_full_historikk.zip`, Stortinget's appropriations from 2014: 55,617 rows, one per decision on a post (the saldert budget, each Prop., the amount carried in, the amount that may be carried out).
- Column descriptions: `statsregnskapet_beskrivelse_av_kolonner.csv` and `bevilgninger_beskrivelse_av_kolonner.csv`.

The worker already downloads the yearly files each night to map agencies to ministries (ADR 0058), keeping only that map.

## Decision

### The pattern for numbers tools

A source of open figures reaches services through a built-in tool, built this way:

1. **A stored copy synced by the worker.** The worker reads the source on one replica under a leader lease and keeps every row. A failed, short or changed-layout read leaves what is stored as it was.
2. **Fixed filters and a lookup of codes.** The tool takes named filters with fixed shapes, groups by at most one of them, and offers an action that turns words into codes. No free SQL, and nothing the model sends becomes SQL.
3. **Sums done by the tool.** The tool adds the numbers, exactly, and the model never does.
4. **Source, period and credit in every answer,** with a line to cite it by and whether the figures are preliminary; an answer with figures also gives the filters and codes it used.
5. **Open data any service may grant.** The tool knows no service; a service grants it in `spec.tools`.

A later source (data.stortinget.no, Doffin) follows this and decides its own store by its own shape.

### Where the rows live

In platform tables in the platform database, beside `currency_rates`, added in `packages/providers-postgres/src/schema.ts` with `create table if not exists` (expand, then contract):

- `state_accounts_rows`: one row per row of a yearly file: `year`, `period` (YYYYMM), `agency`, `agency_ministry` (`Fagdepartement_Virksomhet_id`), `budget_ministry` (`Fagdepartement_id`), `chapter`, `post` (six digits, as DFØ's `Post_id`; both stored as numbers and given back with their leading zeros, so chapter 20 is `0020` and its post 1 is `002001`), `artskonto`, `kontogruppe`, `kontoklasse` and `amount` as `numeric(18, 3)`. Indexed by year with agency, with chapter and post, with each ministry.
- `state_accounts_codes`: the names of each year's codes (agency, both ministries, chapter, post, artskonto, kontogruppe, kontoklasse).
- `state_accounts_years`: per year, the last period, when it was read, the sha256 of the zip, the row count and whether it is final.
- `state_appropriations`: one row per row of the appropriations file, and `state_appropriations_read` with its hash and read time.

The data is open and the same for every organisation, so the tables have no tenant column and no row-level security, like `currency_rates`. The isolation test lists them as platform-wide. For 2014 to 2025 they hold about 3.3 million rows, measured at 369 MB with four indexes. Amounts are exact decimals end to end: Postgres `numeric`, and thousandths of a krone as `bigint` in TypeScript (`packages/composition/src/state-accounts-store.ts`). Without Postgres, the runtime keeps them in memory (`MemoryStateAccounts`).

### The sync

`syncAccountRows` (`packages/composition/src/state-accounts-rows.ts`) runs in the worker's state register job (ADR 0058), after the ministry map, every night:

- **Which years.** Every year from 2014 to the latest month's year that is not final. A year is final once a read made on or after 1 May (UTC) the year after, of a file that has December, is stored, since DFØ confirms December at the end of April. Until then it is read every night and marked preliminary.
- **A changed file.** A year is replaced when its zip's sha256 differs from the stored one, not only when its last month changed, so DFØ's later corrections are kept. The same file only moves the read time, and makes the year final after 1 May when it has December.
- **One transaction.** A year's rows are deleted and inserted in one transaction under an advisory lock, streamed from the zip in batches of 2,000. The row check runs inside it, so a read that fails stops before commit and leaves the stored rows:
  - a failed download, a zip that fails its checksum or is cut short;
  - a changed layout: a column the reader needs is missing;
  - a bad row: a period outside the year, an amount that does not parse;
  - a short read: fewer rows than 90 % of the stored year's, or a last period before the stored one.
- **One year at a time.** A year whose read fails stays as stored, and the other years and the appropriations are still read; the night then counts as failed.
- **The appropriations.** The whole file is read each night and swapped in one transaction only when its hash changed. The same short and layout rules apply.
- **At worker start.** One replica under the lease `genai-worker-state-register` reads every year the store lacks, and the appropriations when none are stored, so a new deploy fills the tables without waiting for the night. During a deploy the replica being replaced still holds the lease, so the new one tries again every 5 minutes, 12 times. A read at start, the first read on a new database included, does not count toward stale.
- **Stale.** The status is kept as the configuration entry `state-accounts-sync` (`rows`). After two failed nights in a row the worker logs `state accounts stale` with `lastGood`, `failedNights` and `error`, and the `worker-jobs` alert fires, as for the register. On a night the register read fails (ADR 0058), the rows are not read and the night does not count here: the register's own stale alert covers it.

### The tool

`state-accounts@1` (`packages/composition/src/state-accounts-tool.ts`) is registered next to `state-organisation@1` and granted in `spec.tools`. A service that does not grant it is not offered it. It has three actions:

- **sum** gives the amount for a year (`year`) or a span of years or months (`from`, `to`) with fixed filters: `agency` (org numbers), `agency_ministry`, `budget_ministry` (two-digit codes), `chapter`, `post`, `artskonto`, `kontogruppe`. It groups by at most one of them, or by year or month (`group_by`), the largest first, 20 by default and at most 50. Expenses (chapters below 3000) and income (chapters from 3000) are two numbers; income is shown positive, though the file books it negative. Rows without a chapter, the capital accounts, are left out and the answer says how many. A sum runs under a 10-second statement timeout.
- **codes** finds chapters, posts, account types, agencies and ministries by word or code in one year, so the model turns "consultants" into artskonto 670 to 673 and names the codes it used.
- **budget** gives, for a year and a chapter, post or budget ministry, each post's saldert budget, each change with its decision text, the amount carried in, the total, what was spent (every agency that booked on the post), the total minus spent, and the amount DFØ gives as may be carried out. It refuses an agency filter, since the appropriations have no agency, and every answer carries a line, in bokmål and English, that spending over or under the appropriation is not a verdict: extra income, carry-overs and authorisations can allow more. DFØ's carried-out amount is not the total minus spent. For chapter 1540 post 23 in 2024, 48.65 MNOK was left and 67.625 MNOK may be carried out, because extra income on chapter 4540 post 03 may be added under the merinntektsfullmakt. The tool shows DFØ's figure and does not compute it.

Two ministries, both from that year's own columns: `agency_ministry` is the ministry the booking agency belonged to, and `budget_ministry` the ministry whose chapter paid. They differ: in 2024 NAV, under AID, booked 27.3 billion kroner on BFD's chapter 2530. Agency names go through `state-organisation@1`'s `find`, so both tools agree on org numbers.

Every answer carries the source (`Statsregnskapet (DFØ)`), the period, a cite line in bokmål and English, the NLOD credit to DFØ with links to the licence and statsregnskapet.dfo.no, and `preliminary` with a note for a year that is not final. A sum and a budget also carry the filters they applied and the codes they used, with their names (`codes_used`). A span that starts after the last stored month, or ends at a month after it, is refused too; a whole year that is not final gives what is stored so far. A year that is not stored is refused as "no data", never answered with 0 kr. An unknown filter or field is refused by the tool's strict input. Names are untrusted data for the model.

The tool's text for the model is in English, like `state-organisation@1`; the cite and credit lines are in bokmål and English inside the answer. No i18n catalogue text was added.

### The licence

DFØ's page on the monthly reports says NLOD, without a version (https://www.dfo.no/fagomrader/statlig-regnskap/rapportering-til-statsregnskapet/manedlige-rapporter-fra-statsregnskapet). DFØ's entry on data.norge.no says NLOD 2.0 (https://data.norge.no/datasets/66f4c82a-6692-3207-8958-9d563db1c137). statsregnskapet.dfo.no states none. The tool credits DFØ under NLOD 2.0. DFØ's state accounts team is asked in writing to confirm that NLOD 2.0 covers the zip files, the appropriations file included. Their answer is not in yet; it is written here when it comes, and issue 1284 stays open until then.

## Why

- **Rows, not chunks.** The figures are numbers to filter and add. Embedding them as text would let a model add numbers it read, which is the thing to avoid.
- **A platform table rather than configuration entries.** ADR 0058 kept the ministry map in configuration entries, which are append-only JSON documents, one per version. That suits a small map. Three million typed rows do not fit: a preliminary year re-read every night would add a whole copy each time, and every sum would parse the whole document. Postgres is already the platform's store, so no dependency is added (ADR 0076).
- **Not Parquet in blob storage.** Measured on 2026-12-03 with 2024's file copied to 12 years: Parquet takes 1.7 MB a year, but a sum read 81 to 100 ms per year per call, against 2 to 120 ms in Postgres for the same questions (one agency's account group, the state by ministry, one agency over 12 years), and writing it needs a new package. Another source that is searched as text may still choose Parquet for the existing Parquet ingestion (ADR 0039); these rows are never searched.
- **Not the knowledge database.** Its server is off by default and holds tenants' search data; these rows are platform data the tool reads.
- **Keep every row rather than pre-grouped sums.** Grouping saves 2 % of the rows and loses the month and the lookup by any field.
- **Hash rather than last month.** A year closed in December is still corrected by DFØ until the end of April; comparing periods alone kept the first December read.
- **No pairing of expense and income chapters by number.** Chapter + 3000 is the income chapter for most chapters, but in 2024 the names differ in 9 of 148 such pairs, and 5 of them are unrelated (2680 Etterlatte against 5680 Statnett SF). The model asks for the income chapter itself.

## Consequences

- The worker downloads each open year a second time each night (the ministry map reads its own copy); closed years are not read again once final.
- A fill at start downloads every yearly zip (3.7 MB for 2024) and inserts about 3.3 million rows; until a year is stored, the tool answers "no data" for it.
- The net-budgeted agencies' files (`statsregnskapet_SRS_aar_*`) are not read, so their own accounts are not in the sums.
- The accounts are not broken down by project, contract or supplier: "what did ID-porten cost" is answered only when a chapter or post is named for it; otherwise the tool's description tells the model to say so.
- The tool is described in `docs/bring-your-own-logic.md`, and ADR 0058's Consequences point here.
