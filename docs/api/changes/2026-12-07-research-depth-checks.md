### 2026-12-07: research checks for depth

- `expected.research` takes optional `subQuestions` (at most six, each a `question` and a `pattern`) and `firstSearchThin`, on `POST /tenants/{tenant}/test-sets`, `PUT /tenants/{tenant}/test-sets/{id}` and in `GET` answers.
- The `research` evaluator (version 2) also scores `research.sub-question-coverage` (from the run's own plan coverage when it reports one, else the case's sub-questions a cited sentence or cited table cell answers) and `research.searched-again` (after a thin first search, the run searched again with new queries; a first search is thin when the case says so, when it found fewer than three documents, or when it found no gold document).
- New built-in gates: `research-sub-question-coverage` (no decrease) and `research-searched-again` (1).
