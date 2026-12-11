# 0085 Figures under an answer come from a tool's data

Status: accepted, 2026-12-06 (built for `state-organisation@1` and `state-accounts@1`; since 2026-12-05, issue 758, their register lookup is also a source, «Oppslag» in «Kilder», which the answer cites `[N]` as a tool source (ADR 0084): option B below is no longer turned down; the portal's playground and testutgave preview carry figures since 2026-12-04). Proposed 2026-12-04

Left: the step in «Fremgangsmåte» that links to a figure, figures from remote strategies, figures in A2A, MCP and REST (there the answer's «(figur N)» has nothing to point at), and colours per category in the chart.

## Context

A tool such as `state-organisation@1` or `state-accounts@1` returns exact data: the units under a ministry, or a sum split by post. Before this, the reader saw that data only as the model's prose copy, and the names, the figures, the date and the NLOD credit were there only if the model copied them right (#758). The design for «figur i svaret» draws the data itself under the answer, as a tree, a table or a bar chart, with its source and the line «Laget av dataene fra kilden, ikke skrevet av kunstig intelligens.» That line is true only if the figure never passes through the model.

## Decision

- A tool may return `figures` beside its `parts` and `sources` (`ToolResult.figures` in `packages/port-tools`). A figure (`Figure` in `packages/contracts/src/figures.ts`) has a `title`, a `table` (`columns` with `key`, `label` and `numeric`, and `rows` by column key), an optional `tree` (`root` and `items`), an optional `chart` (`bars` of `label` and `value`, and a `note`) and a `source` (`cite`, `credit`, `url`). Every text is given in bokmål and English as `{ nb, en }`, since a tool does not know the answer's language.
- The agent loop keeps the figures of the tools it calls, in call order, at most 5 an answer, and adds them to the run's result as one part of type `application/vnd.genai.figures+json`. The model gets the tool's text as before, plus one line that the data is shown as figure N and should be referred to as «(figur N)» without repeating its rows. The figure itself never passes through the model. An answer the verifier finds not covered, or a clarification question, gets no figures.
- `POST /tenants/{tenant}/playground/runs` and its stream give them as `figures` on each result, read with `figuresOf` as `/v1` does, so the portal's «Prøv» panel, Prøveområde and their compare columns draw them under the answer with the same `AnswerFigure`; a testutgave preview is a playground run, so it carries them too.
- `POST /v1/chat/completions` gives them as top-level `figures`, a streamed answer in a chunk of its own before `stop`, and a stored assistant message keeps them, so `GET /api/conversations/{id}` gives them back. `figureOf` reads a figure from the wire: unknown fields are dropped, a cell is text, a number or null, a source link is http or https only, and a figure has at most 500 rows.
- `state-organisation@1`'s `under` with a unit gives one figure: the units one level down as a tree and a table of name, abbreviation and org number. `state-accounts@1`'s `sum` with `group_by` gives one figure: the groups as a table in whole kroner, and as bars when the groups are all expenses or all income, never a mix. Other actions give none.
- The frontends draw a figure with Designsystemet's Card, Table, ToggleGroup and Dialog; the tree and the bars are their own markup, since Designsystemet has neither. Table is always one of the views, so the data can be read and copied.

## Why

- A figure made from the tool's data says exactly what the source says, with its credit, which NLOD 2.0 asks for wherever the data is shown.
- A structured part rather than HTML or Markdown from the model: the model cannot change the data, the client decides how to draw it, and a screen reader gets a real table.
- One generic shape rather than a card per register: the same frame shows a register's units, a sum by post or a later source's figures.
- Turned down: a Markdown table written by the model, which is the model's copy again. A source in «Kilder» for the register in place of a figure (option B in #758) was turned down too, since it shows the data as a text excerpt and gives no tree, table or chart. Amended 2026-12-05: a tool's result is a source like a document (ADR 0084), so the lookup is now that source beside the figure, cited `[N]` where a sentence uses its numbers; the figure shows the data, the footnote says where a sentence's number comes from (issue 758).

## Consequences

- A new tool that returns data worth seeing adds `figures`; the agent loop and the frontend contract need no change for it.
- Answers made before this release have no figures, and a stored message keeps the figures it had.
- The agent loop passes a tool's figures on, and a step flow a block's (`research-figure@1`, ADR 0087). A remote strategy gives none yet.
- Only `POST /v1/chat/completions`, the stored conversation and the playground carry figures. A2A, MCP and REST get the answer text only, so a «(figur N)» in it points at nothing until they carry them too.
- Numbers in a figure are display values: `state-accounts@1` rounds thousandths to whole kroner exactly, and the exact amounts stay in the tool's text to the model.

## Verified by

- A figure reads back as written: `packages/contracts/src/figures.test.ts` "reads a figure back as it was written"
- Rows and figures are capped: `packages/contracts/src/figures.test.ts` "caps the rows of a figure and the figures of an answer"
- A playground run answers with the figure: `apps/api/src/composition.test.ts` "a playground run of a service whose tool gives a figure answers with the figure"
