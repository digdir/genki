# 0093 The documents a filter keeps, and leaving some out

Status: proposed, 2026-12-11 (partly built: `GET /api/documents` and `genai_left_out`; the list in the hosted assistant is not built yet)

## Context

A filter narrows a question to a set of documents, but a person cannot see which, and cannot take out one the filter keeps that should not be read. Issue #1593 asks for both in the filter's «Dokumentene som blir med». The owner of the issue decided three open questions: the question carries the filter as today plus the ids of the documents taken out; the list always shows, also with no filter, 25 at a time with a search; and when the filter changes, a document taken out stays out while the new filter still keeps it.

## Decision

- **The route.** `GET /api/documents?tenant=&dataset-config-key=&filter=&q=&limit=&offset=` lists a page of the documents `filter` keeps, in the order of their ids: `id`, `title`, `url`, and in `fields` only the dataset's declared filter fields, with `total` when the index counts them. `filter` has the shape `/api/facets` takes. `q` keeps the documents whose title or a value of a declared filter field other than the document id (`doc_num`) holds it, ignoring case and surrounding spaces, at most 200 characters; a stored field the dataset does not declare is never searched or returned. `limit` is 1 to 100 (`maxDocumentsPage` in `@genai/contracts`), and `offset` a multiple of it, at most 100000. A dataset whose index cannot list or search answers `501 documents_not_supported`.
- **Dataset scoping.** The route resolves and refuses a dataset as `/api/facets` does: `403 dataset_not_authorized` for one the caller may not read and for one that does not exist. Among people, the list goes to those who may open a document's file, as [the 2026-12-04 API change](../api/changes/2026-12-04-use-services-reads-no-definitions-datasets-or-run-logs.md) set it: a dataset or service manager (`manage-datasets` or `manage-services`), and a login through a frontend registered for the organisation with the `facets` channel, whatever its rights, so a hosted app's readers see their sources. Anyone else gets `403 forbidden`; API keys and clients keep their access. A guest of a hosted app reaches none of it (`401`), and the route counts against the tenant call limit.
- **The question carries the filter and the ids taken out.** `/v1/chat/completions` takes `genai_left_out` beside `filters`, not inside it. It names documents of the dataset `tenant` and `dataset_config_key` name, or of every dataset of the service when the question names none. A list of kept ids is not sent.
- **One limit everywhere.** A left-out list is at most 500 different ids (`maxLeftOut`), each 1 to 200 characters once trimmed (`maxLeftOutId`) and not blank; ids are trimmed, and an id given twice counts once. One function, `leftOutList` in `@genai/contracts`, reads it for `/v1` (`400 invalid_left_out`), the playground run and the batch estimate (`400` with the path `leftOut`), and inside the run itself, so a `leftOut` that comes in the arguments of MCP, REST tools or A2A is applied like the `/v1` one, and one past the limits fails the run before it searches.
- **How a run leaves them out.** `withLeftOutDocuments` wraps every service strategy and keeps the list in the task's state (`left-out-documents`), so a resumed run leaves the same documents out. Every knowledge port it opens for a dataset drops the documents' hits, fetched chunks, ranges and listed documents. Where the dataset declares `doc_num` as a `multiselect` filter and its engine filters by one, searches and facet counts also get a `not` clause on `doc_num` beside the caller's own filter; elsewhere facet counts stay the engine's, and so does a listing's total. The ids only narrow. The wrapper passes the options a strategy opens a port with (guards, residency, media) on unchanged.
- **The list always shows** (not built yet). A frontend shows the documents the filter keeps, 25 at a time with a search, also when nothing is chosen.
- **What was taken out follows the filter** (not built yet). When the filter changes, a document taken out stays out while the new filter keeps it and is forgotten when it no longer does. Another collection or another thread forgets them all.

## Why

The ids taken out are few and bounded, while the documents a filter keeps can be thousands and change with the index, so the question keeps the filter it already sends and adds a short list. A list kept on the server would need a store and a lifetime per thread for something the person changes with one tick. Doing it as a port wrapper beside `withDocumentScope` covers every strategy and step flow without changes to them. Giving the list to those who may open a document's file keeps the rule for dataset contents (ADR 0036) with the exception for registered frontends that [the 2026-12-04 API change](../api/changes/2026-12-04-use-services-reads-no-definitions-datasets-or-run-logs.md) added for a document's file: a member who may only use services does not browse a collection's documents in the portal or through the API, while a reader of a registered frontend sees the documents behind its answers.

## Consequences

- A frontend registered for the organisation gets the list for every person who signs in through it, if it has the `facets` channel; its guests, and every login through one without that channel, get `401`. Any other client a person uses gets it only for a dataset or service manager; anyone else gets `403 forbidden` and keeps the filter without the list.
- A refine turn rewrites the previous answer from the excerpts it cited, which the server reads from the stored conversation, and searches nothing, so a document taken out after that answer can still be in the refined one.
- Facet counts narrow only where `doc_num` is a declared `multiselect` filter, so on another dataset the counts beside the list include the documents taken out.
- Not built yet: the list and the ticks in the hosted assistant and the builder's preview.

## Verified by

- The route lists a page with only declared fields: `packages/adapter-rest/src/rest.test.ts` "lists a page of the documents of a dataset with id, title, url, their declared filter fields and the total"
- `q` searches only titles and declared fields: `packages/adapter-rest/src/rest.test.ts` "searches q only in the title and the declared filter fields, never in a stored field the dataset does not declare"
- The knowledge database lists in id order: `packages/providers-pgvector/src/read-functions.test.ts` "a document listing comes in the order of the ids, however the documents were stored"
- `q` never matches the document id: `packages/providers-pgvector/src/read-functions.test.ts` "a document listing's query never matches the document id (doc_num), even where the dataset declares it as a filter and stores it"
- Datasets are refused as on `/api/facets`: `packages/adapter-rest/src/rest.test.ts` "refuses a dataset the caller cannot see, or one that does not exist, with the same answer as /api/facets"
- The list goes to managers and to logins through a registered frontend: `apps/api/src/composition.test.ts` "lists a dataset's documents to a dataset or service manager and to a login through a frontend registered for the organisation with the list's channel, whatever its rights, and to no other member"
- Guests reach no list: `apps/api/src/app-guests.test.ts` "refuses a guest the datasets, their facets, their document lists and their original files, even when its app has the facets channel"
- One limit for every path: `packages/contracts/src/left-out.test.ts` "refuses a blank id, one of whitespace only, one longer than ${maxLeftOutId} characters and one that is not text"
- The playground refuses a bad list as one error at `leftOut`: `apps/api/src/playground.test.ts` "refuses more than ${maxLeftOut} left-out documents, an empty or blank one, one that is not text and a list that is not one, in the playground before any search, as one error at leftOut"
- `/v1` refuses a list past the limits: `packages/adapter-openai/src/frontend-contract.test.ts` "answers 400 invalid_left_out to %s"
- A run refuses a list past the limits from any path: `packages/composition/src/left-out.test.ts` "fails the run before any search when its left-out list is past the limits"
- A resumed run leaves the same documents out: `packages/composition/src/left-out.test.ts` "leaves the documents a question names out of every dataset search, also after the run resumes"
- Guards and residency reach the port: `packages/composition/src/left-out.test.ts` "passes a guard and the service residency a strategy opens a port with on to the run, with a left-out list, also after it resumes"
- The ids narrow a caller's own filter on the id field: `packages/port-knowledge/src/leave-out.test.ts` "keeps the caller's own filter on the id field and narrows it"
- A step flow leaves them out too: `apps/api/src/playground.test.ts` "leaves the documents the reader took out of the filter's selection out of every search of a step flow too"
- An ask leaves them out of searches and sources: `apps/api/src/composition.test.ts` "leaves the documents a person took out of the filter's selection out of every search of an ask and out of its sources"
