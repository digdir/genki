# Make your data usable in genki

For organisations that publish data and want genki services to read it. It says which formats genki reads today, how to shape your data so answers can cite it, and how to add the source in genki yourself.

genki reads a source into a **document collection** (a dataset in the API). A service then searches the collection and cites what it finds. A collection is filled by a **pipeline**, which reads one source.

## What genki reads

| You publish                                       | genki reads it as               | How                                                                                                          |
| ------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Web pages, PDF and Word files on a public website | One document per page or file   | A `website` source, from an XML sitemap                                                                      |
| Records in a table                                | One document per row            | A `parquet` source: a fixed https address, several files, Hugging Face or a file you upload                  |
| Files you have yourself                           | One document per file           | An `upload` source: PDF, Word (`.docx`), text, Markdown, HTML or XHTML                                       |
| A search you run yourself                         | Hits, searched live, not copied | A dataset searched at your endpoint ([API](api/datasets.md#a-dataset-searched-at-an-organisations-endpoint)) |

genki also has sources for a database, an Episerver site and a folder on genki's own servers. They are not added in the portal, and this guide does not cover them: ask the genki team.

What genki does not read today:

- **JSON and CSV files.** An uploaded file of either kind is skipped as `unsupported_type`, and so is one on a website, unless the server sends it as `text/plain`: then it is read as plain text, with no rows or fields. Publish the same records as Parquet instead.
- **A plain list of URLs, an RSS or Atom feed, or a data catalogue.** A website source reads only a sitemap. There is no data.norge.no source: each source is added on its own.
- **Older Office files.** `.doc`, `.xls`, `.xlsx`, `.ppt`, `.pptx`, `.odt` and `.ods` links in a sitemap are skipped, and so are images, video, sound and zip files.

### Figures that must add up

A collection is for text a service quotes. A model must not add up numbers it reads in text. Figures people ask to sum, compare or group, such as spending per agency and year, reach a service through a **numbers tool**: genki keeps a copy of the source, and the tool filters and sums the rows itself and cites the source and period in every answer ([ADR 0082](adr/0082-numbers-tools-over-synced-open-data.md)). Each numbers tool is built in genki's code for one source; the state accounts and Stortinget's cases are examples. An organisation cannot add one from the portal. If your data is figures, ask the genki team.

## Web pages: publish a sitemap

genki reads the pages a sitemap lists. Any XML file in sitemap format works, at any https address: a `<urlset>` with a `<url><loc>` per page, or a `<sitemapindex>` that lists other sitemaps.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://www.example.no/veiledning/del-1</loc>
    <lastmod>2026-11-30</lastmod>
  </url>
  <url>
    <loc>https://www.example.no/filer/rapport-2025.pdf</loc>
    <lastmod>2026-06-01</lastmod>
  </url>
</urlset>
```

- **Give every entry a `lastmod`, and change it when the page changes.** On genki's own search engine, genki then downloads a page only when its `lastmod` moved, and checks it again after 7 days. A page without `lastmod` is downloaded on every run.
- **List PDF and Word files in the sitemap too.** They are converted to text: a PDF with its pages, so a citation can point at a page, and a Word file in sections, cited by its heading. A PDF with no text layer (a scan) gives no text at first.
- **Use real heading tags** (`h1` to `h6`). On genki's own search engine a page is cut into sections at its `h1` to `h3` headings, deeper headings stay in their section, and each section is found with its heading path. A page without heading tags is cut by size.
- **Keep the limits in mind.** At most 1,000 sitemaps, 5 levels deep, each at most 50 MB, and 100,000 pages after the include and exclude rules. Requests go only to the sitemap's host (and `baseUrl`'s), at public addresses.
- **Pace.** genki asks each host for at most one page a second, or slower when your `robots.txt` gives a `Crawl-delay` (at most 60 seconds). A `429` or `503` with `Retry-After` makes it wait.
- **Fields from the page.** A pipeline can keep your `<meta name="…" content="…">` tags, labels the page prints next to a value, or the text of a CSS selector as fields on each document, so a service can filter on them ([Meta tags as fields](api/datasets.md#meta-tags-as-fields)). This is set in the API, not in the portal.

A page that genki has read keeps the address the sitemap lists, and that is the link a service's answer opens.

## Records: publish Parquet

A Parquet file is read as one document per row. You choose which columns are the id, the title and the text, and which become fields to filter on ([Parquet pipelines](api/datasets.md#parquet-pipelines), [ADR 0039](adr/0039-parquet-sources.md)).

- **Where the file can be.** One public https address (`url`), several files of one table (`urls` with a `table` name), a file on Hugging Face (`huggingface`), or a `.parquet` file uploaded to the collection (`upload`, at most 50 MB).
- **Keep the address fixed** and replace the file in place when the data changes. A scheduled run reads it again: a changed row is read again, an unchanged one is not, and a row gone from the table is deleted after two complete runs without it.
- **A stable id column.** The document id comes from the id column, so it must not change between versions of the file, and must be unique: a repeated id in a table of several files fails the run.
- **A title column and one or more text columns** (at most 20). The text columns are joined into the document's text.
- **A `url` column**, when each row has a page of its own, so an answer can link to it.
- **Fields.** Up to 30 more columns become fields, which a collection can declare as filters. A list column stays a list.
- **Limits.** 50,000 rows by default, at most 200,000 per pipeline. A row whose record is over 1 MiB is skipped as `too_large`. Pages compressed with LZ4 or LZO fail the run; Snappy, gzip, Brotli, ZSTD and uncompressed pages are read.

A mapping names the columns: `id`, `title` and `text` are required, `url` is optional, and `metadata` lists the columns kept as fields, each by its own name or renamed with `{ "column": "...", "as": "..." }`.

### Planned example: KI Norge's guidance

KI Norge plans to publish its guidance as `https://ki.norge.no/data/veiledninger.parquet`, one row per guidance page. **The file is not published yet**, so no genki collection reads it. Its columns are `id`, `url`, `type`, `veiledning`, `del_nr`, `del`, `steg_nr`, `forrige`, `neste`, `tittel`, `ingress`, `tekst` (Markdown), `sprak` (`nb` or `nn`), `publisert` and `endret`. A pipeline for it would take this source:

```json
{
  "kind": "parquet",
  "url": "https://ki.norge.no/data/veiledninger.parquet",
  "mapping": {
    "fields": {
      "id": "id",
      "title": "tittel",
      "url": "url",
      "text": ["ingress", "tekst"],
      "metadata": ["veiledning", "del", "steg_nr", "sprak", "endret"]
    }
  }
}
```

Each page is then one document with its lead and text, linked to its page on ki.norge.no, and a service can filter on the guide, part, step number, language and last change.

## Add the source in genki

### Who may do it

Creating and changing collections, pipelines and uploads needs the right **Administrere dokumentsamlinger** (`manage-datasets`; «Administrere datasett» in Altinn). The general manager has it from the start and gives it to others in Altinn ([Giving people access](giving-access.md)). An API key with the scope `ingest` holds the same right in its own organisation. Every change needs a reason, which is saved in the change log.

### In the portal: a website or files

1. Open **Dokumentsamlinger** and press **Ny dokumentsamling**.
2. Fill in **Navn**.
3. Under **Hvor kommer dokumentene fra?**, choose:
   - **Nettsted**, and give the sitemap's address in **Adresse til nettstedskartet**. **Ta med bare disse stiene** and **Utelat disse stiene** narrow it, one path per line.
   - **Last opp filer**, and pick the files: PDF, Word (docx), text, Markdown, HTML or XHTML, at most 50 MB each.
4. Under **Hvor ofte skal det leses inn på nytt?**, choose **Hver natt**, **Hver uke** or **Bare når jeg ber om det**.
5. Under **Hvem kan søke i dokumentsamlingen?**, choose your own organisation or **Alle virksomheter på genki**.
6. Fill in **Begrunnelse** and press **Lag dokumentsamlingen og les inn**. The portal creates the collection on genki's own search engine, adds the pipeline, uploads the files and starts the first run.

The portal has no Parquet choice: a Parquet source is added through the API. The portal's form also offers a search endpoint you run yourself, and Kudos.

### Through the API: any source, Parquet included

The [datasets guide](api/datasets.md#typical-sequence-create-a-dataset-and-fill-it) has every route and answer. In short, with a person's Ansattporten token or an API key with the scope `ingest`, and a `change-reason` header on each write:

1. `GET /tenants/{tenant}/knowledge/endpoints`: the search engines your organisation may use.
2. `POST /tenants/{tenant}/datasets` with `id`, `name`, `description` and `index.endpoint`.
3. For an uploaded file: `POST /tenants/{tenant}/datasets/{id}/uploads`.
4. `POST /tenants/{tenant}/datasets/{id}/pipelines` with `id`, `name`, `source` (as in the examples above) and `schedule` (`daily`, `weekly` or `none`).
5. `POST .../pipelines/{pipeline}/execute`: starts the first run, which goes on in the background.

### See that the first run worked

- **In the portal**, open the collection. When the run is done, the page says **Innlesingen er ferdig**. The **Innlesinger** tab shows the run while it is going and how many documents are read in so far; a failed run says **Innlesingen feilet** there, and the tab lists the files it could not read under **Hvorfor den ikke ble lest**, such as an unsupported file type. The **Innhold** tab lists the documents in the collection. **Les inn på nytt** starts a run by hand.
- **Through the API**, `GET .../pipelines/{pipeline}/executions` gives each run's `status` and its `report`: how many documents were new, changed, stored and skipped. `GET /tenants/{tenant}/datasets/{id}/documents` lists the documents, and `?status=failed` the ones that were not read, with the reason.

On genki's own search engine, a run that leaves the collection with nothing to search ends as failed. Then check the reasons it gives, fix the source, and run it again.

When the collection has documents, a service that names it in its definition can search and cite it.
