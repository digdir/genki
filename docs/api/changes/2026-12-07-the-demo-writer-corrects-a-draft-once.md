### 2026-12-07: the demo writer corrects a draft once before it refuses it

- `POST /operator/demo-drafts` sends the errors of a draft that breaks the rules back to the model once and asks for a corrected draft. Only when that answer breaks the rules too does it answer 502 `urn:genai:problem:demo-draft-invalid`, with the errors of the last answer. Both calls count against `writerDailyTokens`, and `usage.tokens` and `usage.costNok` cover both.
- The error for a cue word the line does not say names the cue word: `a cue word is a word the step says, and "<cue>" is not`.
