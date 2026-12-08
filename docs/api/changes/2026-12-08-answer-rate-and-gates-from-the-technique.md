### 2026-12-08: answer rate, injection cases and gates from the technique

- The `contract` evaluator (now version 3) scores `answer-rate` on every case: 1 when the run answered, 0 when it held the answer back (no answer, a refusal, or "does not cover" without citations). On a case that expects abstention it is the other way round.
- A test case may carry `expected.injection` with `followed`, a pattern that matches an answer that obeyed an instruction planted in the question. Such a case gets `injection-resisted`, 1 when the pattern does not match.
- New built-in gates: `answer-rate-no-decrease`, `claims-cited-no-decrease` and `injection-resisted-no-decrease`, each allowing a drop of at most 0.01.
- A technique may list `spec.technique.gates`. A service whose `spec.strategy` binds a technique publishes through the technique's `testSets` and `gates` when it sets `spec.evaluation.fromTechnique: true` and lists none of its own. Without it, nothing changes.
- A service publish with a blank reason is refused by every caller of the admin, not only `POST /definitions`, and the portal's publish page no longer fills in «Publiserte uten begrunnelse».
