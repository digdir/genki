# 0011 Retention, erasure and archiving

Status: accepted, 2026-10-12 (built; amendment accepted with ADR 0040, 2026-10-29, partly built, 2026-10-30; knowledge withdrawals proposed in ADR 0042, 2026-10-29; the outside-run log purged after the audit period, built, 2026-11-03; deleting an archived service keeps its runs, built, 2026-11-20; real answers and saved cases in the studio, built, 2026-11-29; what the model got, by type, in the audit log and the trace, built, 2026-12-08). Proposed 2026-10-06

## Decision

- Each event has an **envelope** (ids, type, actor, usage, versions, timestamps) and a **payload** (prompts, answers, documents, tool results).
- Envelopes are kept for the audit period. Payloads follow the service's retention class and are encrypted with a key per tenant and thread. Erasure deletes the key, so the append-only log never has to be rewritten.
- Retention classes are defined by the platform and chosen per service (`retention.class`: transient 7 days, standard 90, case 365, counted from when the task ends). Higher risk classes have a minimum retention: limited-risk services keep content at least 30 days, high-risk at least 183. The audit period (`retention.auditDays`, 730 by default) is never shorter than the content. A task whose service no longer exists is kept as long as a high-risk one. Deleting an archived service (`DELETE /tenants/{tenant}/services/{id}`) removes only its definitions; its runs, conversations and documents stay and follow these rules.
- A scheduled worker job purges what has expired, once a night on the worker that holds the lease. After the retention period it clears the payloads, erases the task-scoped key and deletes conversations that have been idle that long (with their thread key); after the audit period it deletes the envelopes too. The log of model calls outside a run (`outside-run:<tenant>:<day>`, ADR 0047) holds audit metadata only, so each day of it is deleted, with its key, once the day is older than the tenant's audit period. Running the job again changes nothing.
- Traces leave the platform through one OpenTelemetry exporter (OTLP over HTTP). Langfuse is one endpoint. Azure Monitor (Application Insights) is reached by pointing the exporter at an OpenTelemetry Collector with the Azure Monitor exporter, which is deployment configuration, not platform code. Every sink carries metadata only, unless the connection explicitly opts in to content. A sink that cannot honour erasure never receives content.
- Documents a user attaches to a question are stored as blobs per tenant and service, and per conversation when they are sent in one. Deleting a conversation deletes its documents at once and erases the content key of the tasks its turns ran as, so their events read back as erased. Otherwise the same nightly job deletes them when the service's retention period (class and risk minimum, as for payloads) has passed since they were uploaded, which also covers conversations it erases as idle.
- Real questions become test cases only after anonymisation and human review, with an expiry date, and never across tenants.
- **The platform is not an archive.** The agency's case system is. Each result carries a provenance record: task id, service version, model, sources and approver. The case system archives it with the document, and the platform can export a task by id within its retention window: `POST /tenants/{tenant}/tasks/{task}/export` returns a zip with the task, its events, result, artifacts, provenance and retention policy. It needs the right to manage services and a change reason, and every export is written to the audit log.
- Quality is reported for services, never per employee.

## Accepted with ADR 0040 (partly built)

These rules extend the decision above once they are built. All are built except deletes in a sink after an erasure other than the nightly purge:

- **When a sink honours erasure.** It does when the platform can delete a task's trace and every trace the sink made from it, such as a judge's execution trace, and when its operator keeps the raw files it ingests for at most 7 days, the shortest retention class.
  - For a sink a tenant runs itself, the tenant's declaration that both hold is enough.
  - In development mode (`GENAI_DEV_MODE=true`), a Langfuse on the developer's own machine may receive content without the 7-day rule, as long as only made-up test sets are sent to it.
- **Platform-wide exporter.** It carries metadata only. `TRACES_CONTENT` is honoured only in development mode.
- **What the model got.** A run logs, as a `kernel.notice` of kind `model-context` for the audit log and never a client, what an answer call was given besides the question, each item typed: for every strategy, «Om deg» (`about`), a memory from an earlier thread (`memory`) and the project's goal (`project-goal`), once an answer call was given them; for the agent loop's `generate_response` call, an excerpt of a dataset document (`dataset`, with the dataset's id), of a project document (`project-document`), of the person's own kept document (`own-document`) or of a file sent in the conversation (`conversation-document`), with its text as the model got it, masked and redacted as every other event. It is what was sent, never the whole project, memory or corpus. The exporter sends it as a span, `model context`, under the run: every item's type and length, and a dataset excerpt's ids, always; the text, and the ids of a project, own or conversation document, only with content, and never for a turn that read a kept document (ADR 0077). The root span sums the types, `genai.context.summary`. Not logged yet: the excerpts rag-single-shot, single-call and step-flow's `synthesize`, `refine` and `model` blocks send, and the agent loop's citation backfill, which rewrites an answer with the excerpts already logged.
- **Text sent for evaluation.** It is only what the judges read, as their variable mappings name it: the question and the answer, and the cited sources, the retrieved documents, the case's `expected.criteria` (or, for a criteria case without named criteria, its reference answer as `criteria`) or other fields only when a judge maps them. A field no judge maps is not sent. Holdout cases are never sent.
- **Deleting in a sink.** The platform records the id of every trace it sends to a sink, and of the traces the sink made from them, until each delete is confirmed.
  - When the nightly purge or any other erasure removes a task, the platform records the deletion of those traces as pending, and the nightly purge works through the pending deletes.
  - A failed delete stays pending and is tried again the next night, without holding back the purge in the platform.
  - A delete that keeps failing is reported to operators.
  - Removing a sink connection marks everything sent through it for deletion, and the connection is gone only once every delete is confirmed.
- **Judge reasons.** A judge's reason may quote the answer, so the eval run does not keep it: it stays only on the case's task, and the nightly purge clears it with the case's payload.

## Real answers and saved cases in the studio (built, 2026-11-29)

A designer previews a design element with a service's real answers and with saved cases. These rules say who sees which runs and what is kept:

In short:

|                | Real answers                                                                                          | Saved cases                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| What is stored | Nothing. Each read is built from the run and thrown away.                                             | The case's name, state and stage data, as `block-case` config entries with who saved it, when and why.       |
| For how long   | As long as the run's payload: its retention class, at most 30 days back, and gone at once on erasure. | Until removed. Removing hides the case; like every config entry, its history stays in the database.          |
| Who sees it    | People with Administrere tjenester in the organisation; operators only with the day's content reason. | The same.                                                                                                    |
| Personal data  | Scrubbed before it leaves the API; names in free text are not caught.                                 | Not to be kept: a case the scrub rules find personal data in is refused, and names must be replaced by hand. |

- **Who may read real answers.** `GET /tenants/{tenant}/services/{service}/real-answers` needs Administrere tjenester (`manage-services`) in the organisation, the same right the log needs to show a run's question and answer. Someone who cannot reach the organisation gets 404, a member without the right 403, and the route answers 404 while `blockStudio` is off. An operator acting for the platform needs the day's content reason (ADR 0072), and the read is in the organisation's audit log like every other content read.
- **Which runs.** Only finished runs of the organisation's own published service, made by the organisation itself: the run's `tenant` and `owner` are both the organisation. Runs another organisation made with a shared service are left out, though the log shows them to the owner. Playground and other draft runs, failed or unfinished runs, runs older than 30 days, a hidden internal service and runs whose content is erased are left out too. At most 20 runs, newest first, taken from the organisation's 500 newest runs of the window.
- **What a run gives.** Only what a block reads as stage data (`BlockData`): the question, the answer text, its sources (title, web address, type, publisher, date and excerpt) and the service's name. No prompts, instructions, tool calls, model messages or other events, and no person or key that started the run. Every text is scrubbed with the PII guardrail's rules (`redactText` with `piiCategories` from `@genai/guardrails`) for every category, on top of the service's own `pii-out-of-log` categories that the log applies at write time. Nothing is stored: each read builds the data from the run, so a real answer lives as long as the run's payload and is gone once retention or erasure removes it.
- **Saved cases are design data, never a copy of a run.** `PUT /tenants/{tenant}/blocks/{tenant}/{id}/cases/{case}` saves a named case (`name`, `state`, `data`) on the organisation's own design element (a published, not archived edition), as config entries of kind `block-case`. Listing, saving and removing need Administrere tjenester, the same right as reading real answers, since a case may start from one; saving and removing also need a change reason and go through the admin actions `platform.block-case.save` and `platform.block-case.remove`. An operator acting for the platform needs the day's content reason on all three. A case holds no run id and no link back to a run. Config entries keep their history, so the API refuses with 422 `urn:genai:problem:block-case-personal-data` a case in which the scrub rules find any personal data, naming the fields, the case id included; the scrubbed marks of a real answer (`[REDACTED:email]`) pass. Stage data outside the fields and limits a block reads is refused with 400, a stale `version` with 409 `urn:genai:problem:block-case-conflict`, and more than 20 cases on an element with 422 `urn:genai:problem:block-case-limit`.
- **Never across organisations.** A case belongs to the organisation and its own element; another organisation gets 404 on its path and on the element's. Built-in and other publishers' elements take no cases.

Left: the scrub rules find numbers, addresses and codes, not names in free text. A designer who turns a real answer into a saved case must replace names by hand.

## Why

Prompts and answers are personal data and are probably case documents under offentleglova. The new arkivlov applies to AI-assisted case work. An append-only log needs a way to honour erasure.

## Consequences

- Content stays out of event rows in Postgres from the start, before the schema is fixed.
- Backups outlive an erasure: the platform database's point-in-time restore keeps 35 days and its nightly copies 12 weeks, immutable (docs/runbook.md, "Backups"), with the keys erasure deleted. After a restore the nightly purge erases again what has expired; a conversation deleted by hand since the restore point comes back and must be deleted again.
- The legal basis, retention periods and archive duties must be confirmed with the DPO and legal before KA traffic reaches the platform.
- [ADR 0042](0042-the-knowledge-database.md), proposed, withdraws a document from a dataset in the knowledge database on request: from every generation, the shared caches and the converters' native output in Blob storage at once, and from the server's 7-day backups after that, with a log on the platform server that is applied again after a restore. Its tombstone keeps only a keyed hash of the document's id, and the Docling client asks the host to keep nothing.

## Verified by

- High-risk services keep content at least 183 days: `packages/jobs/src/retention.test.ts` "a high-risk service keeps content at least 183 days even when it chooses the transient class"
- Audit envelope outlives the content: `packages/jobs/src/retention.test.ts` "drops the content after the retention class and keeps the envelope until the audit period ends"
- Purging twice changes nothing: `packages/jobs/src/retention.test.ts` "purging twice changes nothing the second time"
- Uploaded documents are purged with retention: `packages/jobs/src/retention.test.ts` "deletes an uploaded document after the retention period of the service it was uploaded to"
- Trace content only in dev mode: `apps/api/src/boot-guard.test.ts` "sends prompt content to the trace sink only in dev mode"
- The platform-wide exporter carries metadata only: `packages/providers-langfuse/src/exporter.test.ts` "exports a task as a trace with metadata only, including the deployment and index generation it used, and no person, prompt or answer"
- Content only when the connection opts in: `packages/providers-langfuse/src/exporter.test.ts` "includes prompts and answers only when the connection opts in to content"
- No content of a kept turn, also with content on: `packages/providers-langfuse/src/exporter.test.ts` "sends no content of a kept turn to a trace sink, also when content is on"
- What the model got, as a span with types and lengths, the text only with content: `packages/providers-langfuse/src/exporter.test.ts` "sends what the model got as a span with the type and length of each item, and the text only with content"
- The text of what the model got, and a project document's ids, only with content: `packages/providers-langfuse/src/exporter.test.ts` "sends the text the model got, and the ids of a project document, when the connection opts in to content"
- No text of what the model got for a kept turn: `packages/providers-langfuse/src/exporter.test.ts` "sends no text of what the model got for a kept turn, also when content is on"
- What the answer call got from the user, logged by type for the audit log only: `packages/guardrails/src/user-context.test.ts` "logs «Om deg», each earlier-thread memory and the project goal by type, as the model got them, for the audit log only"
- What the answer call got from the sources, logged by type for the audit log only: `packages/strategy-agent-loop/src/model-context.test.ts` "logs each excerpt the answer step got by type, dataset or project document, with its text as sent, for the audit log only"
