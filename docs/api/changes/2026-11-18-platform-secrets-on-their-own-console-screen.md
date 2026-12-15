### 2026-11-18: platform secrets on their own console screen

- `GET /operator/secrets` lists the platform secrets for operators: each name, whether a value is stored, when it last changed (from the audit log) and the platform catalog entries that name it, such as a connection. Never a value.
- `PUT /operator/secrets/{name}` now refuses a name longer than 63 characters, an empty value, a value over 16 384 characters (`400`) and a body over 64 KiB (`413`). The console's Platform secrets screen sets and replaces values with it.
