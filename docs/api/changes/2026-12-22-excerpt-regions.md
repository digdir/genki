### 2026-12-22: where a cited excerpt is on its PDF's pages

- `sources[].excerpts[]` on `/v1` answers, streams and stored turns has a new optional `regions`: a list of `{ page, box, start, end }`, with `box` as `[x0, y0, x1, y1]` fractions of the page from its top left and `start` and `end` as the span of the excerpt's `text` in Unicode code points. It is present beside a PDF `url` when the index knows the places, and absent on answers stored before this release (ADR 0095).
- A field is added. A frontend that does not read it shows what it showed before, and the release before this one runs beside it during a deploy.
