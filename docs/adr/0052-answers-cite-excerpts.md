# 0052 Answers cite excerpts, not whole documents

Status: proposed, 2026-11-03 (built and in use: prototype, agent loop and, since 2026-12-02, `rag-single-shot`; `@genai/client` passes the markers on, 2026-11-10; stored conversation turns keep the markers, 2026-11-12; the playground gives them, 2026-11-24; markers carry the cited sentences as a quote, 2026-11-24; `rag-single-shot` takes the same `citeBy`, 2026-12-02; strict answers as an opt-in, 2026-12-02)

Left: the `step-flow` strategy keeps numbering documents. A quote's position and page selectors wait for conversion parts (#638).

## Context

The agent loop numbers documents for the model: `numberByDocument` gives one `[N]` per document with all of its excerpts under it, and `chunkIdsToMarkers` folds a cited excerpt back into its document's number. So `[2]` means «somewhere in the second document». A reader gets a whole document, often 5 to 10 excerpts, to check one sentence, and a frontend cannot keep footnotes and excerpts one to one (issue #273).

## Decision

- **A service chooses what a marker points to,** with `spec.strategy.config.citeBy` in the `agent-loop` and `rag-single-shot` strategies: `document` (the default, as before) or `excerpt`. Nothing changes for a service that does not set it.
- **With `excerpt`, every excerpt in the context has its own number.** `numberByExcerpt` numbers the excerpts `[1]`, `[2]`, … with a document's excerpts next to each other, and the instruction tells the model to cite the excerpt a claim rests on, also when two excerpts come from the same document. Each excerpt is framed as untrusted data the way a document's text is (#280), carrying the id of the document it comes from.
- **Validation and backfill work per excerpt,** through the same index: a chunk id the model writes becomes the marker of that excerpt, an uncited answer is re-synthesised from what was read with excerpt numbers, and a marker that leads to no excerpt is removed from the answer (notice `answer-discarded`, reason `unknown-markers`). No marker the reader sees leads nowhere.
- **Every factual block gets its own marker (#1051).** Only cited excerpts are published, so a cited answer is also checked per block: a paragraph, list item or table row that is not a heading and has no valid `[N]` is a gap; a lead-in line ending in ':' is not a gap, but the lines before it in the same block can be. A page the answer names as «(s. P)», «(side P)» or «(sidene P–Q)» with no marker gets the `[N]` of the one read excerpt that covers page P (it starts on P, or spans it from `page` to `pageEnd`), from the documents its own block cites; in a block that cites nothing, only when the whole answer cites one document, written before the page («[12] (s. 25)»). The blocks still uncited then get one model call that may cite the numbered excerpts and the read excerpts the answer step never saw (up to twice `readChars`), numbered after every number the answer and its index already use. It adds plain markers only to those blocks; a reply that fails, or changes a block's words, keeps the answer as written, and a reply that puts a marker inside a word keeps that block as written. A new marker never reuses a number that quotes a sentence (#971): that excerpt gets a fresh number with no quote. A changed answer is sent again with notice `answer-discarded`, reason `uncited-blocks`. A block nothing read supports, or that the gap call left or could not cite, stays uncited and is counted. The instructions put a page after its `[N]` and never alone for a service that cites excerpts; a service that cites documents keeps the plain page rule.
- **The mapping is in the output.** The answer part's `meta` has `citations: [{ index, chunkId, document }]` and `citeBy: 'excerpt'`.
  - `/v1`: a top-level `markers: [{ marker, chunk_id, document }]` in marker order, with `marker` a string as written in the answer without brackets. `sources[]` stays one per cited document: `index` is its lowest marker, `markers` the markers that cite it, and `excerpts[].markers` the markers that cite each excerpt. With `sources: cited` (the default) the strategy publishes only the cited excerpts, in marker order, so a source's `excerpts` are the ones a marker leads to (#1002); an uncited answer and `sources: read` publish every excerpt read. The top-level `citations` (links people can open) is unchanged.
  - MCP: the same list as `structuredContent.markers`, declared in the output schema.
  - `@genai/client`: the same list as `markers` on the answer and on the `sources` stream event, as `{ marker, chunkId, documentId }`, and `markers` on each source and excerpt. The answer has no `markers` when the service cites documents.
  - A stored conversation turn keeps the mapping, and `GET /api/conversations/{id}` returns it on the message: a `/v1` turn keeps the top-level `markers` and the `markers` of each source and excerpt, a turn answered through MCP keeps `structuredContent.markers` as `markers`. A turn stored before this has no `markers` list and reads as it did.
  - The playground: the same list as `markers` on the run result of `POST /tenants/{tenant}/playground/runs` and `/stream`, left out when the service cites documents. The portal's try view turns it into the answer's `markers`.
- **A marker can name the sentences it rests on (#971).** Each excerpt the model reads has its sentences, headings, list items and table rows numbered `⟨1⟩ ⟨2⟩ …` (`packages/port-model/src/sentences.ts`: lines first, then `Intl.Segmenter('nb')`, with pieces cut at Norwegian abbreviations glued back). The model cites `[N:4]`, `[N:4-6]` or `[N:4, 9]`; the strategy turns each cited place into its own plain `[M]`, so the answer text keeps `[N]` only and no frontend's parsing changes. The cited sentences go on the citation as a W3C `TextQuoteSelector` (`exact`, and up to 32 characters of `prefix` and `suffix`), found word for word in the excerpt text as `sources[].excerpts[].text` gives it.
  - The model cannot point at words that are not there: an id the excerpt lacks, or one that cannot be read, keeps a plain excerpt citation and counts as a miss. A marker to no excerpt is dropped before renumbering. The run's notice `sentence-citations` gives `located` and `missed` places, the `cited` total, and `uncited`, the blocks left without a marker (#1051). With `strictAnswers` it also gives `claims` and `uncitedClaims`: the answer's sentences, list items and table rows that state something, and those without a valid `[N]` (`claimCoverage` in `packages/port-model/src/claim-coverage.ts`), and it is sent for an answer with no citation that is not a decline too.
  - It applies in `generate_response` and the citation backfill, only with `citeBy: excerpt`; a stream filter keeps `[N:4]` from the reader.
  - `markers[].quote` in `/v1`, MCP, the stored turn and the playground; `quote` on `@genai/client`'s marker. «Kilder» (`@genai/ui-blocks`) marks `exact` in the excerpt a footnote opens.
  - Waits for #638: a `TextPositionSelector` into today's chunk text would break when chunks are rebuilt from parts, so positions and the page place come from conversion parts there.
- **Strict answers are an opt-in (`strictAnswers: true` in the agent-loop strategy).** Without it, everything the strategy sends, its prompts and its notices are as before. With it:
  - An answer that cites nothing publishes no search sources, so every excerpt listed is one the answer cites. `sources: read` still publishes everything read, and sources an extra tool returns are listed as before.
  - Superscript footnotes the model writes itself (`¹`, `²³` after punctuation, or after a word and a space) are dropped before the citations are checked (`dropFootnoteMarks`), with notice `answer-discarded`, reason `dead-markers` and their `count`. `m²`, `10³` and `(a + b)²` stay.
  - When the call that wrote the answer stopped at the output cap (`synthesisMaxTokens`, by default 4,000 tokens), the answer ends with a line in its language that says it was cut, the answer part's `meta` has `truncated: true`, and the run has notice `answer-truncated` with `maxTokens`. The fallback answer when the loop runs out gets the same cap.
  - When the strategy writes the answer in a call of its own (after the gate, or as the fallback), notice `answer-written` follows that call, so the run timeline shows it as a step of its own. A `generate_response` tool call already is one.
- **Frontends number markers for the reader as they like.** The platform's markers are the numbers in the context; a frontend may show the cited excerpts as 1, 2, 3 in the order the answer first cites them.

## Why

A reader can check a sentence against the one passage it rests on, and a frontend can show exactly one excerpt per footnote and a footnote for every excerpt it shows.

Turned down:

- **The model copying the cited words after the marker,** checked word for word (#971). A model can change a digit or a word, which turns into a miss, and it writes more. Sentence ids are a closed set, need no loose matching, and mark whole sentences, not phrases.
- **Dotted markers such as `[1.2]`.** They keep the document visible in the marker, but every frontend's `[N]` parsing, the source-list filter and the marker validation would change, for no gain once the output maps each marker to its document.
- **Excerpt numbering for every service at once.** A frontend that reads `[N]` as document N would point footnotes at the wrong sources. Opting in lets a frontend move first.
- **Renumbering markers 1, 2, 3 in the platform.** Which numbers a reader sees is presentation, and it differs between frontends.

## Measured

A replay of the answer step, 2026-11-03.

**Sample.** 37 questions captured from the test environment that day, each with the excerpts of the documents its answer cited: 140 excerpts in 55 documents. 27 questions have a document with several excerpts. Each question was answered twice in each mode, with the platform's own prompt and citation code and one model (`gpt-5.6-terra`, at its default temperature): 74 answers per mode.

|                                                             |      By document |                         By excerpt |
| ----------------------------------------------------------- | ---------------: | ---------------------------------: |
| Markers in the answers                                      |              367 |                                360 |
| Markers that lead to exactly one excerpt                    |       136 (37 %) |                        360 (100 %) |
| Excerpts a marker leads to, mean and highest                |         2.75, 15 |                               1, 1 |
| The same, in the 27 questions with a multi-excerpt document | 13 % lead to one |                              100 % |
| Markers that lead nowhere, in other forms, or as chunk ids  |                0 |                                  0 |
| Answers that cite two excerpts of one document apart        |   (not possible) |                           33 of 54 |
| Answers with no citation                                    |                0 | 1, a refusal over a single excerpt |

Every number in a cited sentence is in the text the marker leads to: 276 of 276 by excerpt, and 305 of 305 by document, where that text is the whole document.

Not measured: the whole loop against live retrieval (search, reading, backfill), other models, and a service's own instructions. The replay also ran before #280 framed source text as untrusted data; both modes frame it now, so the comparison holds, but the absolute numbers were measured without the frame.

## Consequences

- **Migration note for frontends.** With `citeBy: excerpt`, several markers can lead to one source, and `sources[].index` is only the lowest of them. Resolve `[N]` through `markers` (`/v1`), `structuredContent.markers` (MCP) or `answer.markers` (`@genai/client`), never through `index` alone. `docs/frontend-contract.md` says so.
- A service turns it on with one line in its strategy config, after its frontend reads `markers`.
- Built for `rag-single-shot` (#1229): `citeBy: excerpt` numbers its context by excerpt with agent-loop's own `numberByExcerpt`, instruction, sentence-id filter and resolver, marks the answer part `citeBy: 'excerpt'`, drops a marker that names no excerpt (notice `answer-discarded`, reason `unknown-markers`), and publishes only the cited excerpts (every excerpt read when the answer cites nothing). Its default stays `document`. It has no gap call, no renumbering by published position, no `sources` setting and no `sentence-citations` notice. Tested in `packages/strategy-rag/src/rag.test.ts` ("rag-single-shot citing by excerpt") and, from the strategy through `/v1` and `@genai/client` to the drawn footnotes, `apps/api/src/rag-single-shot-footnotes.test.ts`.
- Not built: excerpt numbering in the `step-flow` strategy.
- The per-block check is tested in `packages/strategy-agent-loop/src/citation-gaps.test.ts`, with a replay of a real answer that named page 25 without a marker, and `linear-time.test.ts`. Not measured yet: whether faithfulness on KA's golden set returns to what it was when KA cited documents (#1051).
- The sentence quotes are tested in `packages/port-model/src/sentences.test.ts`, `packages/strategy-agent-loop/src/sentence-citations.test.ts` and `linear-time.test.ts`, the contract tests above, `apps/api/src/playground.test.ts`, `apps/portal/src/screens/services/blocks/draftApi.test.ts`, and in `@genai/ui-blocks` (`sources/sources.test.tsx`, `sources/excerpt-tool.test.tsx`, `answer/answer.test.tsx`) and `@genai/ui-assembly` (`assistant.test.tsx`, `api.test.ts`). Not measured yet: the share of citations that get a location, and whether the answer metrics hold, on a service's test set. A service's test-set run scores `claim-coverage` (`claims-cited`, the same sentence count) with no model call, counting markers only; whether a cited excerpt supports its sentence is judged by the opt-in `judge:claim-support` ([ADR 0003](0003-evaluation-is-part-of-the-platform.md)) and checked in the run by `verification: final` ([ADR 0078](0078-one-verifier-at-the-end-of-an-agent-run.md)). Strict answers are tested in `packages/strategy-agent-loop/src/answer-limits.test.ts`, and that a service without them streams, answers and prompts exactly as before in `default-output.test.ts`.
- The tests are `packages/strategy-agent-loop/src/excerpt-citations.test.ts`, `packages/adapter-openai/src/frontend-contract.test.ts` ("when the answer cites excerpts"), `packages/adapter-mcp/src/markers.test.ts`, `packages/client/src/client.test.ts` and, for stored turns, `packages/conversations/src/conversations.test.ts` and `packages/providers-postgres/src/tenancy.test.ts`.
