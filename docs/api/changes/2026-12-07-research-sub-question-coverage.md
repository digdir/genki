### 2026-12-07: coverage of each sub-question in deep research

- A step flow whose repeat searches until the sub-questions are covered sends a `genai_step` frame with `stage: "coverage"` after each round: `label`, and `coverage`, at most 12 entries, each with `question` (at most 300 characters), `status` (`covered` with two or more documents behind it, `thin` with one, `missing` with none) and `documents`.
