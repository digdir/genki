### 2026-11-18: an outdated published version is named in the playground

- `POST /tenants/{tenant}/playground/runs` (and `/stream`) answers a published version that no longer fits the platform with `422` `urn:genai:problem:definition-outdated`, adding `service`, `version` and `latestVersion`. It was `about:blank` with the raw validation errors, which are still in `errors`.
