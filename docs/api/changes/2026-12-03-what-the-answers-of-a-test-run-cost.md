### 2026-12-03: what the answers of a test run cost

- A service's test runs (`GET /tenants/{tenant}/services/{service}/eval-runs` and `GET /tenants/{tenant}/eval-runs/{id}`) give `answerCost` beside `cost`: what the answers cost in micro-NOK, without the judge calls. Only with view-usage, like `cost`.
