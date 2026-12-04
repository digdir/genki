### 2026-12-04: figures in the playground

- `POST /tenants/{tenant}/playground/runs` and `POST /tenants/{tenant}/playground/runs/stream`: a result whose tools gave data to show carries `figures`, the same `AnswerFigure` shape and limit of 5 as `POST /v1/chat/completions`, on `compare` too. Left out when there are none (ADR 0085).
