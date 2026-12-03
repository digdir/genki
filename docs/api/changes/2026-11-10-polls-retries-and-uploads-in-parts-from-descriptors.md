### 2026-11-10: polls, retries and uploads in parts from descriptors

- A descriptor's `until` takes `after`, the wait an answer asks for, from a field or a declared header; an error rule takes `retry: true`, which retries its status within the step's `retry`; a step takes `parts: { of, bytes, most }`, which sends a media input in byte ranges and binds the answers as lists (ADR 0049, [operations.md](../operations.md)). Descriptors without them load and run as before.
