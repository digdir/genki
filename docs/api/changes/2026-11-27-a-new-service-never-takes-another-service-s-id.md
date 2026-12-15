### 2026-11-27: a new service never takes another service's id

- `POST /definitions` takes an optional `newService: true` in its JSON body. The API then publishes only a version 1, and answers `409` `urn:genai:problem:service-id-taken` with the taken `id` when another service, archived ones too, already has the definition's id. A publish without it stays the next version of that id. A caller who cannot see an internal service with the id gets the `422` on `metadata.id` it got before, not the `409`.
- The admin MCP's `publish_definition` takes the same optional `newService` argument.
