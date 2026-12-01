# 0077 One upload intake, two destinations, and kept documents per user

Status: accepted, 2026-11-30 (not built)

Left: projects as a third destination ([#1172](https://github.com/digdir/genki/issues/1172)), rules on sensitivity labels ([#36](https://github.com/digdir/genki/issues/36)), and a way for an outside system to pass its user's own token. This record decides the shape every upload path takes and the boundary kept documents need. The issues that build it are listed under Consequences.

## Context

genki has four upload paths today, each with its own limits and its own reader:

- documents attached to a question, when a service sets `knowledge.runtimeDocuments` and accepts text types in `input.accepts` (`apps/api/src/runtime-documents.ts`, at most 2 MB and 5 files by `documentLimits` in `packages/adapter-openai/src/documents.ts`), stored under `run-documents/<service>/conversations/c-<conversation>/`;
- images and audio, and files for a step flow (`_media` and `_files` in `packages/adapter-openai/src/app.ts`);
- dataset uploads in the portal (`apps/api/src/dataset-uploads.ts`), for people with Administrere datasett.

None of them reads PDF or Word in a chat, and none keeps a user's own documents. Users who work with internal documents need both ([kunnskapsassistenten#10](https://github.com/digdir/kunnskapsassistenten/issues/10)). genki keeps organisations apart (ADR 0022) and conversations apart per login (`owner_hash` in `packages/providers-postgres/src/conversations.ts`; test "hides threads from other users, other keys and other tenants with the same 404"). Keeping documents per user puts a boundary inside an organisation that nothing else needs yet.

## Decision

### One block, two destinations

- **Upload is one building block with one intake and two destinations:** **this conversation**, and **kept** («Dine dokumenter»). Projects come later as a third destination, through the same intake.
- **One intake.** Every destination takes files through the same allowed types, size and count, the upload policy from #36, and one reader. It replaces the limits and readers of the four paths above ([#796](https://github.com/digdir/genki/issues/796)).
- **Three layers.**
  - A setting in the service definition, with which the service owner switches each destination on per service. Its name and shape are decided in #1170 and #1169. It is added beside `knowledge.runtimeDocuments`, which is dropped in a later release (expand, then contract).
  - Platform work for intake, conversion, storage, search, retention and delete.
  - UI blocks that only get data and send events (ADR 0053): the Chat block's attachments (its `attachments` switch, planned in `packages/ui-blocks/src/builder/catalogue.ts`) for this conversation, and the Documents block's `OwnDocuments` («Dine dokumenter») for kept. A block offers a destination only when the service has it on.
- **The place decides for the user.** A file dropped in the chat belongs to that conversation. A file added under «Dine dokumenter» is kept. No question at upload asks where a file goes. Saving a chat file to «Dine dokumenter» later makes a kept copy of it as a new document ([#1171](https://github.com/digdir/genki/issues/1171)).

### Conversation files

- **A file that fits goes whole into the prompt.** A file that does not is chunked and searched in that conversation only, and the user is told that the file is searched rather than read whole. A file is never cut short. How much fits is decided in [#1170](https://github.com/digdir/genki/issues/1170).
- **A conversation file belongs to its conversation,** and so to the conversation's owner, as today, also when a confined API key names its user in `x-user-id` (`ownerOf` in `packages/conversations/src/routes.ts`).
- **It lasts as long as its conversation,** by ADR 0011's rules, unchanged: deleted with the conversation, and otherwise once the service's retention period has passed since upload. Its chunks go with it.

### Kept documents

- **Kept documents are private to the user in that organisation.** The same person in another organisation has other kept documents. No colleague and no organisation admin reads them through genki. An admin may delete them (retention, below).
- **Only a person genki verified from their own login has kept documents:** an employee or citizen principal from a login genki verified itself, through the hosted assistant's session or a bearer token. An API key and a Maskinporten client have none, and a confined API key that names a user in `x-user-id` gets no kept documents either: genki does not verify that name. Such a key keeps conversation files.
- **The user id is a random id from a table.** The first time a login (organisation, issuer, subject) keeps a file, genki gives it a random UUID and stores the link in a table on the platform server, with row-level security on the tenant (ADR 0022). The id is never a name, an email, an identity number or the login's subject, so a path or a log line that holds it names nobody.
- **The user comes only from the verified principal.** Every route, job and read function that reaches a kept document takes the organisation and the user from the verified principal, through that table, never from a path, a body, a header or a document id. A document id from a request is looked up only inside the caller's own scope, and another user's document answers the same 404 as one that does not exist, as conversations already do.

### Storage

- **Kept files** are stored at `users/<user-id>/<document-id>/<file>` in the organisation's own root of the blob store, where every path already sits under its tenant (`BlobStore` in `packages/port-blob`). Projects later get `projects/<project-id>/<document-id>/<file>`. `<document-id>` is random, and `<file>` is the file's name cleaned as `safeName` in `apps/api/src/runtime-documents.ts` does today. The path is built only from genki's own ids and that cleaned last segment.
- **Conversation files keep today's path,** `run-documents/<service>/conversations/c-<conversation>/<uuid>/<file>`, so `deleteConversationDocuments` and the nightly `purgeRunDocuments` keep working.
- **A file's name can name a person.** It is kept with its document and deleted with it, and never written to logs, job data or the audit log.

### Conversion

- **PDF and Word are converted by a worker job, `upload.convert`, never by the API.** The API stores the file and sends the job; the chat shows that the file is being read, and the question waits for it. PDF goes to Docling when the worker has `DOCLING_URL`, else to the text layer, and Word to mammoth, as `knowledge.convert` reads them (ADR 0042). Plain text, Markdown, CSV and JSON are read at intake, with no job.
- **The API never gets Docling's key.** Only the worker holds it (ADR 0042), since a caller with the key can make the Docling host fetch any address.
- **`upload.convert` has its own queue,** taken ahead of ingestion's convert jobs and never moved to the night window, so a chat file does not wait behind a dataset's backlog.
- **Uploads keep room in the one Docling.** A replica converts one file at a time, and a dataset's file can hold one for up to 5 hours 50 minutes (ADR 0042), so going first in the queue does not free a busy replica. Ingestion's convert jobs therefore take a few replicas fewer than the replica limit (`KNOWLEDGE_CONVERT_CONCURRENCY`, which the template sets from `doclingMaxReplicas` today), and `upload.convert` runs at most that many at once. How many is set in #796, once the wait for that room is measured: a busy replica answers 503 and the client tries a new connection, so how fast an upload finds a free one is not known yet.
- **Private uploads share no cache.** Conversation files and kept documents neither read nor write the shared content caches: stored conversions, cached vectors, and the converters' native output in Blob storage by file sha256 (ADR 0042). Each document's text and vectors are stored with it and deleted with it, so a delete removes all of it, and no answer comes faster because someone else holds the same file.

### Search

- **One private space per organisation on the knowledge server** holds the chunks of every kept document and of every conversation file too big for the prompt. Each chunk carries its scope: `user:<user-id>` or `conversation:<conversation-id>`, later `project:<project-id>`. The worker writes it with the writer role, and the API reads it with the reader role, as for datasets (ADR 0042).
- **The API reads it only through a read function of its own.** Like the dataset read functions, it first refuses every scope that is not in a session setting the connection sets once per transaction (`app.scopes`, beside `app.datasets`). The connection takes the scopes from the verified principal: the user's own `user:` scope, and a `conversation:` scope only after the conversation route has found the conversation owned by the caller. A scope from a request is never passed through.
- **A user's set is searched exactly.** It is small next to a dataset, so the search ranks every matching chunk, as filtered searches of up to 250,000 chunks already are (ADR 0042), and needs no vector index per user.

### Retention

- **A kept document lasts until the user deletes it,** or until it has not been used for an organisation setting, proposed `uploads.keptIdleDays` at 365 days. Reading it into a turn or opening it restarts its clock. The nightly retention job deletes the expired ones, in the order below. A service's retention class (ADR 0011) does not fit, since every service of the organisation that has kept on can use the same kept documents.
- **A user who leaves the organisation.** genki gets no event when a person leaves: the Altinn people list is read only on request, and organisations on Entra groups have none (ADR 0060). The idle clock removes kept documents once the person stops using them. When they must go at once, an organisation admin deletes one person's kept documents, with a change reason, through the audited admin path (ADR 0010), without reading them.

### Delete

- **One order for a kept document or a searched conversation file, whoever deletes it:** the user, an admin, the retention job, or a conversation's delete.
  1. The document's row is marked `deleting`, and it leaves the user's list. Steps 2 to 4 run as a job, sent with step 1 and tried again until they are done.
  2. Its chunks leave the private space, so search stops finding it.
  3. Its files leave the blob store: the upload and its converted text.
  4. Its row is deleted, and the audit event is written.

  A delete stopped halfway leaves a `deleting` row, which the job's next try or the nightly retention job finds and finishes. Stray files are possible only while that row exists.

- **The audit log records** each kept document added and deleted, and each admin delete with its reason: the document id, its scope (the random user id or the conversation id), media type, size, and who (the user, an admin, or the retention job). Never the file name, its text or its sha256: a name can name a person, and a hash tells whether someone holds a known file.

### Encrypted and labelled files

- **A file that cannot be opened without a password is refused** before conversion, with its own reason, `encrypted`, and problem type `urn:genai:problem:upload-encrypted`, and the user is told to remove the password and upload it again. A PDF encrypted only to stop printing or copying opens without a password and is taken. Where the check runs is decided in #796.
- **Sensitivity labels are not read yet.** The upload policy (#36) leaves room for rules on labels: allow, refuse, or keep but never send to a model.

## The tenancy and security invariants

Each invariant in `.github/review-security.md`, and how this decision answers it:

| Invariant                                                                    | Answer                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only operators change what a service is shared with                          | Unchanged. The destinations are switched on in the service definition, published as any definition is; sharing is not touched.                                                                                                                                                                                                                     |
| Only operators change the limits Digdir sets for an organisation             | `uploads.keptIdleDays` and the intake's limits are tenant settings written through `SettingsRegistry` with the writer. Which of them are `operatorOnly` is #36's decision; none is written any other way.                                                                                                                                          |
| A key or client gets only the rights it was granted                          | No grant reaches a kept document: they exist only for a person's own login. An API key, also one that names a user in `x-user-id`, and a Maskinporten client have none.                                                                                                                                                                            |
| The host frames a block only with `sandbox="allow-scripts"`                  | Not touched. Upload is drawn by the Chat and Documents blocks in the host, not by a code block.                                                                                                                                                                                                                                                    |
| The host speaks to a code block only over the channel its runtime hands over | Not touched, as above.                                                                                                                                                                                                                                                                                                                             |
| The block origin answers only on its own host and sets no cookie             | Not touched, as above.                                                                                                                                                                                                                                                                                                                             |
| A code block gets only its declared reads                                    | No read this decision adds is a field a code block can declare.                                                                                                                                                                                                                                                                                    |
| The API never runs a bundle                                                  | Not touched: uploads are stored as bytes and converted by the worker, never run.                                                                                                                                                                                                                                                                   |
| Only operators share a code block with everyone                              | Not touched.                                                                                                                                                                                                                                                                                                                                       |
| Every route that reads tenant data checks the tenant on that route           | Every upload route, job and read function takes the tenant and the user from the verified principal on that path, and answers 404 for another organisation's or another user's document. The private read function refuses any scope its connection did not set from the principal, so the check holds on every path into the space, not only one. |

The "Check in particular" list in the same file: the tenant comes from the verified token on every path; text from a document is never used to build a query, path or command, since storage paths are built from genki's ids and the cleaned file name, and the read function takes its scopes from the connection, not from the request.

## Why

How twelve products and public-sector assistants handle uploads, with their sources, is in [the research on issue 1168](https://github.com/digdir/genki/issues/1168#issuecomment-7280297745). The points below cite what this decision leans on.

- **Automatic, by place, is what others do.** ChatGPT Enterprise puts up to 110k tokens of uploads in context and sends the rest to search ([OpenAI](https://help.openai.com/en/articles/10029836-optimizing-file-uploads-in-chatgpt-enterprise)); Claude Projects switches to search near the context limit ([Anthropic](https://support.claude.com/en/articles/11473015-retrieval-augmented-generation-rag-for-projects)); l'Assistant inlines small conversation files and searches the rest ([attachments.md](https://github.com/suitenumerique/conversations/blob/main/docs/attachments.md)). LibreChat moved its menu of destinations to a legacy option ([LibreChat](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/file_config)). So the place decides, and the user is never asked about context or vectors.
- **Never cut short.** Copilot Studio silently discards an Office file's text once it passes 30,000 characters ([Microsoft](https://learn.microsoft.com/en-us/microsoft-copilot-studio/image-input-analysis)), and LibreChat drops text past its token limit without a warning ([LibreChat](https://www.librechat.ai/docs/features/upload_as_text)): an answer that misses half a file without saying so. Eneo refuses instead ([eneo-ai/eneo](https://github.com/eneo-ai/eneo)), which leaves the user stuck. Searching the rest of the file in that conversation, and saying so, answers and is honest.
- **Kept per user, projects apart.** ChatGPT keeps a user's files in a Library of their own, and ChatGPT, Claude, Onyx and l'Assistant give projects files of their own ([OpenAI](https://help.openai.com/en/articles/10169521-using-projects-in-chatgpt)). A project is a later scope, not a folder of the user's.
- **A random id, not a hash.** The conversations' owner hash is unkeyed, so anyone who knows a login's subject could confirm whose folder it is. A keyed hash needs a secret that can never be rotated, as `KNOWLEDGE_ID_KEY` is, and a lost key loses every folder. A table costs one row per user, and erasing that row leaves nothing that points to the person.
- **One space per organisation, not a partition per user.** Each partition has its own vector index, and making one is DDL only the worker's owner role may run (ADR 0042): thousands of users would mean thousands of partitions and indexes. One space for every organisation was turned down too: the organisation boundary would then also rest on one filter, and deleting an organisation's uploads would be a scan, not a drop. Within the organisation, the boundary is the read function's scope check, the pattern `app.datasets` already holds for datasets.
- **The worker converts.** The API calling Docling would need Docling's key, which lets its holder make the host fetch any address (ADR 0042), and would have to redo the worker's retries and its handling of lost tasks. Reading the text layer at once and replacing it with Docling later was turned down: two conversions per file, answers that change between turns, and tables read poorly until Docling is done (on 11 Kudos files the text layer found 0 of 167 table cells, Docling 100, ADR 0042). The cost is a wait: Docling converted about 2.2 seconds a page with 4 CPUs (ADR 0042), plus its start from zero replicas, which is not measured.
- **Room in one Docling, not an app of its own yet.** Keeping a few replicas from ingestion is a setting, and makes the nights' conversions only that much slower. A Docling app only for uploads would never wait for a dataset's file, and a file that kills replicas out of memory (issue 922) could not reach it, but it is one more app, key and alert to deploy and watch. Reading the text layer while Docling is busy was turned down for the reason above.
- **No shared caches.** ADR 0042 shares stored conversions and vectors across organisations and keeps a conversion while any record uses it, and hides cache hits from organisations because a hit tells whether anyone holds an exact file. For private files that would leave text behind after a delete, and a user waiting in the chat would see from the speed that someone else has the file. A cache per organisation leaks the same between colleagues. Converting a file once per document is the price.
- **An idle clock for kept documents.** Redbox deleted files 30 days after their last use ([i-dot-ai/redbox](https://github.com/i-dot-ai/redbox)), l'Assistant stops indexing a conversation's files after 30 idle days ([attachments.md](https://github.com/suitenumerique/conversations/blob/main/docs/attachments.md)), and OpenAI's vector stores expire from their last activity ([OpenAI](https://developers.openai.com/api/docs/guides/retrieval)). A clock fixed from upload, as ChatGPT Enterprise's Library follows the workspace's retention ([OpenAI](https://help.openai.com/en/articles/20001052)), would take away a document in daily use. No limit would keep personal data with no end.
- **No sync when a user leaves.** genki cannot see it reliably (ADR 0060), and deleting on a missing Altinn entry would work only for Altinn organisations and only when the list is read. Handing the documents to the organisation would break "private to the user" after the fact.
- **Hide, index, files, row.** Search stops before anything else goes, and the row goes last, so a delete stopped halfway leaves something the next try finds. l'Assistant deletes in the same order, and accepts stray storage over rows it cannot delete ([attachments.md](https://github.com/suitenumerique/conversations/blob/main/docs/attachments.md)). Deleting the row first would leave chunks and files nothing points to, still found by search until a cleanup.
- **An error of its own for passwords.** Docling answers a PDF that needs a password with the same failure as a broken file (ADR 0042), so without a check of its own the user would not know what to fix. Copilot Studio refuses encrypted and labelled files with a message ([Microsoft](https://learn.microsoft.com/en-us/microsoft-copilot-studio/image-input-analysis)), and Microsoft Purview lets labels decide what Copilot may summarise ([Microsoft](https://learn.microsoft.com/en-us/purview/ai-m365-copilot-considerations)). Labels differ per organisation, so their rules wait for #36's policy.
- **Logins only.** The issue that asked for this decision fails it if any path to a kept document takes the user from anything but the verified principal. A user named by a key's caller is that caller's word, so anyone holding the key could read any user's kept documents by sending their id. Anthropic's Files API warns the same way never to accept file ids from end users, since its files are not scoped to one ([Anthropic](https://platform.claude.com/docs/en/build-with-claude/files)).

## Consequences

- **Nothing of this is built.** The issues that build it:
  - [#796](https://github.com/digdir/genki/issues/796): the one intake, its reader and the encrypted-file refusal;
  - [#1170](https://github.com/digdir/genki/issues/1170): the service setting for conversation files, the prompt budget and the conversation's search;
  - [#1169](https://github.com/digdir/genki/issues/1169): kept documents: the user table, storage, the private space and its read function, retention, the admin delete, the delete order and the audit events;
  - [#1171](https://github.com/digdir/genki/issues/1171): «Dine dokumenter» in the hosted assistant, and saving a chat file;
  - [#1172](https://github.com/digdir/genki/issues/1172): projects as the third destination.
- **Each rule gets its test, named for it,** when it is built, for example "answers 404 for another user's kept document in the same organisation", "gives an API key that names a user in x-user-id no kept documents", "the private read function refuses a scope its connection did not set", "a private upload neither reads nor writes the shared conversion cache", "deletes a kept document's chunks before its files, and its row last" and "refuses a file that needs a password with its own reason". When #1169 is built, its boundary test becomes an invariant in `.github/review-security.md`.
- **Kept documents need the knowledge server** in every environment where a service switches them on, and the reader role's grants on the new read function.
- **Every private upload is converted and embedded on its own,** at the cost of Docling time and embedding calls a shared cache would have saved, and ingestion converts with a few Docling replicas fewer, so `upload.convert` always has room.
- **Open, with who decides:**
  - Whether an operator's content reads (ADR 0072) reach kept documents: Digdir's platform owner, with Digdir's personvernombud, before #1169 is built.
  - The default of `uploads.keptIdleDays`: 365 days is a proposal, to be confirmed with the personvernombud, as ADR 0011's retention periods must be.
  - Which of the five rights deletes another person's kept documents: decided in #1169.
  - Whether uploads need a Docling app of their own after all, if the wait for the kept room is too long or a dataset's file that kills replicas reaches uploads: Digdir's platform owner, from the wait measured in #796.
- [docs/security](../security/README.md) names the per-user boundary, and its [assurance case](../security/assurance-case.md#known-gaps) lists it as not built.
