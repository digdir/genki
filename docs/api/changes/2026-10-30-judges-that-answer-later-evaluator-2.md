### 2026-10-30: judges that answer later (evaluator@2)

- Registering an evaluator plug-in under `evaluator@1` answers `400`; one stored under it judges nothing until it is registered again under `evaluator@2`.
- Every score in an eval run has a `state`: `scored`, `not-applicable`, `pending`, `failed` or `missing`. A run stored before reads with the state its value implies.
- `GET /eval-tasks/{task}` can answer `waiting-for-scores` with how many scores are pending, and an eval run has `incomplete`, naming each judge with missing or failed scores.
- A gate fails when its metric has missing or failed scores in its split, in the run or, for a no-regression gate, in its baseline.
