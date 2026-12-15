### 2026-12-06: a research scope keeps the question, and offers a short answer

- `ResearchScope` (in `plan.research` and `genai_plan.research`) has an optional `question`: the question the scope was drawn from, at most 2,000 characters. Send it back unchanged with `genai_plan`; the run searches with it first and the sub-questions after it, and `/v1` writes it into the checked question text (ADR 0089).
- `POST /v1/chat/completions`: `ResearchScope.format` (in `plan.research` of the answer) takes `answer` beside `answer-table` and `report`: a short answer from the best excerpts. `report` is a written report with a section per document; `answer-table` is the table as before.
- A run started from a plan (`genai_plan`) now gets follow-up questions when `genai_follow_ups` is true (ADR 0090). A turn that shows a plan card still gets none.
- A step flow's `genai_step` frame with `stage: "documents"` may carry `filters`: the filters the documents were found by, per dataset field id, each a list of at most 20 values (for example `{ "type": ["Evaluering"], "concerned_years": ["2022", "2023", "2024"] }`).
