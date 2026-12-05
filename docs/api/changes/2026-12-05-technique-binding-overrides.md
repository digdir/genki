### 2026-12-05: what a technique binding may change

- A step-flow binding to a technique (service `spec.strategy.config` or a variant's `strategy.config` or `overrides`) takes three new optional keys besides `flow`, `preset` and `fills`:
  - `serviceInstructions`: the service's text, added after the technique's own instructions on every `agent@2` step and given to the answer writer.
  - `answer`: `maxTokens`, `citeBy` (`document` or `excerpt`), `sayWhenCut` and `budget` (`searches`, `reads`, `readChars`, `seconds`) for every `agent@2` step, within the technique's new `spec.technique.limits`. A setting the limits leave out cannot be changed; a number may not go above its limit.
  - `models`: model per role (`synthesis`, `planner`, `judge`, `verifier`) over the preset's. Each must be a model the service names (primary, fallback, a role or the model of a variant that is not an external agent) and must run within the service's residency; the variant then gets it as a grant.
- Publishing a service refuses an `answer` setting outside the limits, a `models` role the service does not name or that runs outside its residency, and any binding key on a step flow that is not a technique.
- `POST /tenants/{tenant}/techniques/{id}/compile` takes `serviceInstructions`, `answer` and `models` and shows them in `config`, `agents` and `models`; 422 when an answer setting is outside the limits. Technique summaries show `limits` when the technique has them.
- `ka-svar` and `sparring` now cite by excerpt, and declare limits up to 12,000 answer tokens, 100 searches, 50 reads, 150,000 read characters and 200 seconds.
