### 2026-11-29: look editions of built-in blocks

- `GET /v1/models/{id}/interface` adds `looks`, null without one: `blocks`, the look variables and the `nb` and `en` words of every built-in edition the layout pins, keyed by the built-in block it draws, and `css`, the path of their stylesheet ([ADR 0067](../../adr/0067-interface-blocks-are-block-definitions.md)).
- `GET /tenants/{tenant}/blocks` adds `builtIn` to the summary of a built-in edition, the block it draws, so a look edition with its own id matches its block.
- `GET /tenants/{tenant}/blocks/{publisher}/{id}` adds `lookManifest` for a built-in block: the variables its CSS reads with their token type and default, and the text keys an edition may set.
- New: `GET /v1/looks/{sha256}.css`, public and immutable, the stylesheet of a service's look editions named by the SHA-256 of its bytes; 404 for any other name.
- A `Block` takes `spec.look` on a `built-in` block: declared `--genai-<block>-*` variables set to Designsystemet tokens, refused with 422 otherwise, and `spec.texts` on a built-in block holds only the block's own keys. An organisation now publishes its own built-in block, private or for the organisation; one shared with everyone answers 403 `urn:genai:problem:share-operator-only` with the path `spec.sharing`, and one in the platform's organisation with `spec.tier`, as before.
