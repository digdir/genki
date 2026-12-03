### 2026-12-03: only registration types that work

- Registering a building block (`POST /tenants/{tenant}/building-blocks`, its manifest preview and its contract tests) takes `type` as `mcp`, `openapi` or `a2a`. `extension_point` and `skill_package`, which only ever answered 501, are refused as invalid input, and `extensionPoint` is gone.
