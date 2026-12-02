### 2026-11-29: the assistant assembly for a frontend that runs elsewhere

- `GET /v1/models/{id}/interface` adds `assembly`: `{ version, script, styles }`, this deploy's assistant assembly. `script` and each entry of `styles` are `/v1/assembly/<sha256 of the bytes>.js` or `.css`. The field is left out where the API runs without a built assembly (`node scripts/assembly-build.ts`).
- New, public: `GET /v1/assembly/{sha256}.{js|css}` with `text/javascript` or `text/css`, `Cache-Control: public, max-age=31536000, immutable` and never compressed; `404` `urn:genai:problem:assembly-not-found` for any other name. Every assembly a deploy built stays servable (see [frontend.md](../frontend.md#genkis-assistant-in-a-frontend-of-your-own)).
