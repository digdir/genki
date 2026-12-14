### 2026-12-10: deep research can read one organisation at a time

- The seeded `deep-research` technique has a third preset, `per-entity` («Per virksomhet», 12 kr, 285 s), and three settings: `perEntity` (default `false`), `maxEntities` (1 to 20, default 12) and `excerptsPerEntity` (1 to 20, default 8). The other presets run as before.
- `GET /tenants/{tenant}/step-flows/blocks` lists a new block, `entity-table@1`: one table row per named entity from a loop over them, with a `note` on what was not stated, not found, not read or cut.
- `scope@1` takes the params `perEntity` and `maxEntities`. `cell-check@1` takes an optional input `carry`, returned unchanged. `research-figure@1` takes `title` as a string or `{ nb, en }`, and a param `per` (`documents`, the default, or `organisations`).
