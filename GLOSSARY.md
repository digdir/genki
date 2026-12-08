# genki

genki is a shared platform for generative AI services in the Norwegian public sector. This glossary defines the words genki uses, so code, docs and the portal mean the same thing by them. It starts with evaluation; other areas are added as their words are settled.

## Evaluation

**Eval run**:
One pass of a test set version through one service variant, where every case is answered as for any other caller and then scored.
_Avoid_: test run, dataset run

**Experiment**:
Two or more eval runs on the same test set version that differ in exactly one thing, such as the variant, the model or the prompt, so their scores can be compared. Langfuse uses the word for a single run; in genki that is an eval run.
_Avoid_: dataset run, sweep

**Split**:
One of three groups a test case belongs to: train (looked at freely while improving a service), validation (used to check a change and by publishing gates) or holdout.
_Avoid_: partition, fold

**Holdout**:
The split of a test set kept away from anything that tunes a service, so a score on it is not inflated by tuning.
_Avoid_: locked split

**Judge**:
A model that grades an answer to a test case and gives a verdict with a reason.
_Avoid_: evaluator (for the model-based kind), grader

**Calibration label**:
A person's own verdict on a test case, to the same question a judge answered about it, used to measure how far that judge can be trusted.
_Avoid_: annotation, human score

**Advisory**:
Said of a score or gate that is recorded and shown but cannot block a publish, such as a gate on a judge that is not yet calibrated, or any Langfuse judge's score.
_Avoid_: soft gate, warning

**Feedback**:
What an end user says about a real answer in daily use, such as thumbs up or down with a comment.
_Avoid_: annotation, label, rating (for a reviewer's verdict)

## Knowledge

**Knowledge database**:
Where the platform keeps the datasets it indexes itself: the source records, their converted text and the generations services search. It is kept apart from the platform's own data.
_Avoid_: vector store, search index

**Dataset**:
A set of documents that services search, shared with the organisations allowed to read it. A test set is something else: the cases an eval run answers.
_Avoid_: index, collection, corpus

**Source**:
A system a dataset's documents come from, such as Kudos, a folder or a CMS. A document's id names the source and its id there.
_Avoid_: origin, provider

**Pipeline**:
One source, its settings and its schedule, filling one dataset. A dataset can be filled by several pipelines.
_Avoid_: connector, feed, ingestion job

**Ingestion run**:
One run of one pipeline: its source is listed and compared with what the dataset holds from that pipeline, and what changed is converted and indexed. It is not an eval run.
_Avoid_: sync, crawl

**Document record**:
What the platform keeps about one source document in one dataset: the record as the source gave it, the pipelines that own it and what has been done with it.
_Avoid_: document metadata, source row

**Tombstone**:
What is left of a deleted document: a keyed hash of its id and the date, so an old citation can say it was withdrawn.
_Avoid_: deleted marker

**Withdrawal**:
Removing one document from a dataset on request, such as an erasure request: from every generation, the caches and their copies, leaving a tombstone like any deleted document and a log entry that keeps it out of later runs. A purge is something else: removing expired task content.
_Avoid_: takedown, purge

**Change brake**:
The stop on an ingestion run that would change, take over or delete an unusually large share of its pipeline's documents, until a person approves it.
_Avoid_: circuit breaker, safety limit

**Native output**:
What a converter itself returns for one file, such as a `DoclingDocument`, kept in Blob storage under the file's sha256 so its text can be derived again without converting.
_Avoid_: raw output, JSON dump

**Stored conversion**:
The text derived from one file's conversion, per page or as conversion parts, kept so that no file is converted twice by a converter its pipeline keeps: keyed by the file's sha256, the converter, its version and settings, and the derivation and its version.
_Avoid_: parse, extraction, cache (alone)

**Derivation**:
How the text the chunker reads is made from a native output or from another stored conversion, such as `docling-pages`, `docling-parts` or `text-layer-parts`. A new derivation needs no download and no converter call.
_Avoid_: post-processing, normalisation

**Conversion part**:
One piece of a stored conversion, in reading order: a heading, paragraph, list item, table, picture, caption, footnote or piece of furniture, with its place in each unit it covers (a box on a page or slide, or a locator into the source) and its span in the conversion's text. Shared by every document and dataset that holds the file (ADR 0055).
_Avoid_: block, element, document part, segment

**Furniture**:
The parts of a file that a reader sees but that carry nothing of their own, such as page headers and footers, page numbers and a site's menu. The converter marks them; a lone page number it leaves in the body counts as furniture too. Kept in the stored conversion so it can be drawn, never chunked or cited.
_Avoid_: boilerplate, chrome, artefact

**Kept conversion**:
A stored conversion from a converter a pipeline keeps, such as Docling, which is never converted again unless an upgrade is chosen, or it was cut short: a seeded Docling conversion the export stopped at its timeout is converted again by a replacement run. One from a converter the pipeline only accepts, such as the text layer, is replaced by a replacement run.
_Avoid_: final conversion, pinned conversion

**Replacement run**:
A run a pipeline's run sends for the files whose only conversion is one to be replaced, such as the text layer, or whose kept conversions are all cut short, converting them again in the night window. It is not the pipeline's open run, so the next run does not wait for it.
_Avoid_: upgrade, backfill

**Recipe**:
How documents become searchable: the converters accepted and how their text is derived, how text is cut into chunks and which search phrases are made, the embedding model, and how full text is indexed.
_Avoid_: pipeline, profile, configuration

**Generation**:
One complete searchable copy of a dataset, built with one recipe. Documents change inside it; a new generation is built only when the recipe changes or the dataset moves to another engine.
_Avoid_: version, snapshot, build, partition

**Active generation**:
The generation services search.
_Avoid_: live index, current version

**Candidate**:
A generation built beside the active one, which only people who manage the dataset in its own organisation can search, until it is activated or dropped.
_Avoid_: staging, shadow index

**Catch-up**:
Bringing a generation up to date with the document changes made after its data version: before a candidate serves, or just after a rollback.
_Avoid_: resync, backfill

**Data version**:
The highest point in a dataset's history of document changes below which a generation has every change, recorded with every result that read it, so that two results are compared only when both hold every change up to the same point. A service version is something else.
_Avoid_: index version, revision

**Frozen sample**:
A small dataset with fixed documents and test cases, where recipes are tried before a full candidate is built.
_Avoid_: dev index, mini dataset

**Heavy work**:
Work on the knowledge database big enough to slow search, such as building the index of a large generation. It runs only in the night window.
_Avoid_: batch job, maintenance

**Job**:
A piece of background work the platform keeps until it is done, and retries when it fails. A task is something else: the kernel's record of one call.
_Avoid_: task, message

## Services and how they work

**Technique**:
The steps a service follows to make its answer, which an organisation can copy, change one step at a time and bind a service to, shown as «Teknikk» ([ADR 0084](docs/adr/0084-techniques-are-step-flows-with-slots-and-presets.md)). The built-in strategies, such as `agent-loop`, are shown as techniques too, and step flows with `spec.listing` (old name `spec.recipe`) are techniques. Not the ingestion recipe above.
_Avoid_: way of working, arbeidsmåte, recipe, oppskrift, in text people read

**Step**:
One building block of a service's technique, such as search, the agent or the source check, stored in the service definition, shown as «Steg».
_Avoid_: byggekloss and building block in text people read, node; `kind: Block` is a design element

**Agent**:
The `agent@2` step in a technique, a model that picks its own tools in a loop (ADR 0084), or the built-in `agent-loop` technique, shown as «Agent (søker selv)» (ADR 0031). A service or a variant is never called an agent.
_Avoid_: calling a service or a variant an agent

**Source check**:
The step that checks each claim in an answer against what the run read, shown as «Kildesjekk».
_Avoid_: verifier, grounding gate, in text for owners

**Effort**:
The agent's preset for how much work it does per answer, `fast`, `deep` or `custom`, shown as «Innsats».
_Avoid_: mode

**Own engine**:
A team's own code that answers a whole turn behind its endpoint, the `engine@1` block or the `remote-agent` technique, shown as «Egen motor».
_Avoid_: remote agent, in text for owners

**Grant**:
What a service lets its blocks use: datasets, tools, skills and the models it names. A block can only narrow it.

**Run toolbox**:
The per-run MCP endpoint (`/mcp/run`) through which an own engine or an external block reaches the model gate, the caller's knowledge, granted tools and pinned skills ([ADR 0080](docs/adr/0080-run-toolbox-for-own-engines.md)).

**Run token**:
The opaque, short-lived token that opens the run toolbox for one run, stored only as a hash and revoked when the run ends.
_Avoid_: API key, access token

**Offer**:
One call the run toolbox allows in a run, such as `model.chat` or `tool.<name>`, computed from what the block uses and what the service grants.
