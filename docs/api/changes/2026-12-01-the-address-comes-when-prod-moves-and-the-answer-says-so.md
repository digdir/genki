### 2026-12-01: the address comes when prod moves, and the answer says so

- A service gets its address when the version prod runs moves to one with an assistant interface: at a publish, a promote and a rollback, not only at a publish (ADR 0062).
- New: `address` on the publish answer of a service and on the answer of an environment change that moved prod, `{ outcome: 'assigned', hostname, state }`, `{ outcome: 'skipped', reason }` with `no_zone`, `not_published`, `no_interface`, `had_address`, `has_hostname` or `operators_only`, or `{ outcome: 'failed' }`.
