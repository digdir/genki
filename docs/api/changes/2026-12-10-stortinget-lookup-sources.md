### 2026-12-10: answers from `stortinget@1` carry a lookup source with a link

- An agent-loop answer that uses `stortinget@1` now gets a source with `kind: "lookup"` for each call, as `state-accounts@1` and `state-organisation@1` give: the lookup's title, its Markdown text ending with the cite line and credit, `credit`, and a `url`. Before, such a source was the tool's raw JSON with no `url`.
- `url` is the case (`https://www.stortinget.no/no/Saker-og-publikasjoner/Saker/Sak/?p=<id>`) or the written question (`https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=<id>`) when the call gives one item, else `https://data.stortinget.no/`.
- No field is added or removed. The portal's playground now gives a source's `url` only when it is an http or https address, as `/v1` does.
