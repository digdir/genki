### 2026-12-09: the documents frame lists the values the dataset did not know

- A step flow's `genai_step` frame with `stage: "documents"` may carry `unmatched`: the values the user asked for that the dataset did not know, at most 20 values of 100 characters each. Left out when there are none.
- Those values were searched without that filter, so `filters` on the same frame does not bound every listed document when `unmatched` is present.
