# 0094 A dataset's licence and source owner

Status: proposed, 2026-12-14 (built in the API, the catalog, `knowledge.yaml` and the portal's dataset settings; not deployed side by side with the release before it yet)

Left: showing the credit with sources in answers (#74); refusing ingestion without a reuse licence (#1307's rule, kept by hand); looking the owner's name up in Enhetsregisteret.

## Context

Whether a source may be read into genki depends on its licence, and the licence lived only in issue text. Nobody could see on a dataset whose content it is or under what terms. The cases met so far: CELLAR (CC BY 4.0), Stortinget and regjeringen.no (NLOD 2.0, regjeringen.no with a credit line it asks to be shown next to the content), Kudos (terms that call the documents open data but name no licence), and Datatilsynet, ki.norge.no, OECD and the EØS notes (unknown, asked).

## Decision

- **`licence` on the dataset entry,** in the knowledge catalog's dataset schema (`datasetLicence` in `packages/port-knowledge/src/catalog.ts`), with three states:
  - `licensed`: `url`, the licence's address (as DCAT-AP-NO's `dct:license`), and an optional `note`.
  - `terms`: `url`, the terms page, and a `note` on what the terms allow.
  - `unknown`: a `note`, such as who was asked and when; no `url`.
  - Any state may carry `credit`, the shape tool sources use (#758): `text.nb` required, `text.en` optional, and optional `licence` and `url` addresses.
- **`sourceOwner`:** `name`, and `orgNumber` for a Norwegian organisation, checked with the mod 11 rule (`orgNumberValid`, now in `@genai/contracts`).
- **Every writer meets the rules.** The catalog registry checks both fields on every publish (`#normalize`), so the dataset routes, the generic catalog routes, an engine switch and replay all refuse a wrong shape (on the catalog routes with the path `spec.licence...` or `spec.sourceOwner...`). The registry stores the checked value, trimmed. `null` clears either field. A save on the dataset routes that does not name them keeps them; a catalog route entry without them clears them.
- **The API names known licences.** `GET` of a dataset gives `licence.label` (CC BY 4.0, CC0 1.0, NLOD 2.0, MIT) when the status is `licensed` and the address is one genki knows, and none for any other address (ADR 0030: display text comes from the API).
- **Platform datasets take theirs from git.** The seven datasets in `apps/api/config/local/knowledge.yaml` carry `licence` and `sourceOwner`, kept in step with git like their other fields (ADR 0005). The console has no form for them.
- **The portal sets them** in a card «Lisens og kildeeier» after «Om dokumentsamlingen» on the dataset's Innstillinger tab, and shows them read only to a member who cannot edit the dataset.
- **Two releases, expand then contract.** The release before this one keeps a stored dataset field it does not know: it loads the entry, keeps the field through every save and leaves it out of the catalog it runs. Only after that release runs everywhere does this one write the fields, so an older replica during the deploy neither skips a dataset with a licence nor drops the licence on a rename. Later dataset fields reuse the same rule and need one release each.

## Why

- Three states instead of known or unknown: a source with terms but no named licence (Kudos) is neither, and folding it into either hides what was checked.
- A credit on the licence rather than in the description: regjeringen.no asks for a credit shown next to the content, and #74 will show it with sources. The EU and Stortinget credits stay in their descriptions too, as decided for #1283.
- `sourceOwner` rather than `publisher`: Katalog already shows «Utgiver» for the platform that publishes a building block, which is Digdir for these datasets.
- The checks in the registry rather than in the dataset routes: the portal creates datasets through the generic catalog route, and the console saves the whole entry there.
- One release with the field and a portal that writes it later was turned down: today's catalog skips an entry with an unknown key, so the dataset would disappear on an older replica, not just lose the field.

## Consequences

- A new dataset field ships in two releases: first the release that already keeps unknown fields (this rule is in place now), then the field.
- The licence is information, not a gate: nothing refuses ingestion or answers by it yet.
- An organisation's own dataset is seen by every organisation when opened to all, so the note's help text asks for no names of people.

## Verified by

- A stored entry with an unknown field still loads: `packages/composition/src/catalog-registry.test.ts` "a stored dataset entry with a field this version doesn't know still loads"
- An unknown key in knowledge.yaml still stops the start: `packages/composition/src/catalog-registry.test.ts` "an unknown dataset key in knowledge.yaml still fails at start"
- The three states and nothing else: `packages/port-knowledge/src/dataset-licence.test.ts` "a licence is licensed with an address, terms with an address and a note, or unknown with a note; anything else is refused"
- The credit: `packages/port-knowledge/src/dataset-licence.test.ts` "a credit needs bokmål text; English is optional"
- The organisation number: `packages/port-knowledge/src/dataset-licence.test.ts` "a source owner's organisation number must pass the mod 11 check"
- The known cases fit: `packages/port-knowledge/src/dataset-licence.test.ts` "every licence case from 1283, 1285, 1287, 1288, 1307, 1581, 1594 and 1595 can be written as its issue states it"
- A save keeps the licence: `apps/api/src/configurables.test.ts` "a dataset save that does not name the licence keeps the stored licence"
- null clears it: `apps/api/src/configurables.test.ts` "licence: null clears the stored licence"
- Every writer: `apps/api/src/configurables.test.ts` "the licence rules hold on the generic catalog routes too"
- The label: `apps/api/src/configurables.test.ts` "the API gives the label for a known licence address and none for another"
- Only a named licence gets one: `apps/api/src/configurables.test.ts` "only a named licence at an address genki knows gets a label"
- Stored trimmed: `apps/api/src/configurables.test.ts` "the generic catalog route stores the licence and source owner trimmed"
- Seeded from git: `apps/api/src/composition.test.ts` "a seeded dataset's licence comes from its git file"
- The portal card: `apps/portal/src/screens/datasets-live.test.tsx` "the licence card asks for the fields its state needs"
