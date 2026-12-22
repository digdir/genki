# 0039 Parquet sources

Status: proposed, 2026-10-23 (built, 2026-11-03: single files and shards in #109, lookups in #119; codecs from node:zlib bounded by the declared page length, LZ4 and LZO refused, 2026-11-30; a file uploaded to the pipeline's own dataset as the table or a lookup, 2026-12-01; on the knowledge database, listed by row with the mapped row in its record, 2026-12-01; set up in the portal from the file's own columns, 2026-12-21)

## Context

Open data is increasingly published as Parquet: on Hugging Face, in national data portals and in research archives. genki can ingest websites, folders, uploads, Kudos, EPiServer exports and tables in a tenant's own Postgres database. Converting Parquet by hand loses types and has to be repeated when publishers update it. Many datasets split one table across multiple shard files, with layouts that change between revisions. Loading a whole file into memory also makes larger datasets expensive to ingest.

## Decision

A pipeline may read one file or a sharded table with source kind `parquet`. Existing single-file specifications remain valid:

```yaml
source:
  kind: parquet
  huggingface:
    dataset: kelkalot/every-ai-policy-ever
    file: data/definitions.parquet
  mapping:
    fields:
      id: id
      title: term
      text: [definition, english]
```

An https `url` is the other single-file form. Hugging Face revisions default to `main`. Single-file document ids remain exactly `documentId(origin + '#' + rowId)`, with the original URL or `hf://datasets/{dataset}/{file}` as origin, without the revision.

A sharded Hugging Face source uses a stable logical `table` name and `files`, either a glob or an explicit list:

```yaml
source:
  kind: parquet
  huggingface:
    dataset: owner/dataset
    table: default-train
    revision: main
    files: data/train-*.parquet
    # Alternatively: [data/train-00000.parquet, data/train-00001.parquet]
  maxBytes: 2147483648
  mapping:
    fields:
      id: id
      title: title
      text: [body]
    maxRows: 50000
```

For a non-Hugging Face table, specify URLs explicitly:

```yaml
source:
  kind: parquet
  table: policies-train
  urls:
    - https://data.example/train-00000.parquet
    - https://data.example/train-00001.parquet
  mapping:
    fields:
      id: id
      title: title
      text: [body]
```

Exactly one of `url`, `urls`, `huggingface` and `upload` is required (`upload` is described under [Uploaded files](#uploaded-files)). A top-level `table` is required only with `urls`. Sharded Hugging Face specs require `huggingface.table`. Use different table names for different configs or splits. Explicit lists have 1–1000 files. Glob syntax supports `*`, `?` and `**` with path matching; traversal paths are refused. Globs resolve through the [Hugging Face tree API](https://huggingface.co/docs/huggingface_hub/package_reference/hf_api#huggingface_hub.HfApi.list_repo_tree), recursively from their longest literal directory prefix. Pagination follows `Link: ...; rel="next"` only within that tree endpoint. Listing limits are 5 MiB per page, 100 pages and 1000 matched files. An empty match, malformed listing, invalid pagination or excess limit fails the run. File paths/URLs are deduplicated and sorted by code point before reading.

Sharded origins are `hf://datasets/{dataset}?table={table}` and `parquet://tables/{table}`. These origins never contain the resolved file list, glob or revision, so a row can move between shards or the glob can change without changing its document id. The `?table=` form cannot collide with a single-file Hugging Face path. A publisher must provide a unique nonempty row id across all selected shards. Duplicate ids among rows that pass the filters fail the entire run with the conflicting id and table in the existing execution failure message. Single-file duplicate behavior (first occurrence wins) and missing-id behavior (skip the row) are preserved.

Rows become documents through the database-style field mapping: `id`, `title`, `text`, optional `url`, `date`, `year`, metadata columns (optionally renamed with `as`), constants and equality filters (`eq`, `neq`, `in`, `not_in`, `is_null`, `not_null`). Lists stay lists. Titles are bold first lines of the embedded text. Mapped columns must exist in every visited shard. `mapping.maxRows` is a **total input row cap before filtering**, default 50,000 and maximum 200,000. Once reached, iteration stops and later shards are not fetched or validated. Deterministic file order makes this truncation repeatable for an unchanged layout; it does not promise the same subset after re-sharding when the cap truncates a table.

A mapping may join fields from up to three other Parquet files with `mapping.lookups`. Each lookup matches a column in the source (`on`) against a column in the lookup file (`key`), and stores the listed `fields` on each matching document, optionally renamed with `as`:

```yaml
source:
  kind: parquet
  huggingface:
    dataset: kelkalot/every-ai-policy-ever
    file: data/definitions.parquet
  mapping:
    fields:
      id: id
      title: term
      text: [definition, english]
      metadata: [record_id]
    lookups:
      - file: data/records.parquet
        key: id
        on: record_id
        fields: [jurisdiction, country, region, { column: safety_topics, as: topics }]
```

A lookup on a Hugging Face source names a `file` in the same dataset and is read at the same `revision`; it takes no dataset or revision of its own, so the two cannot drift apart by configuration. Any source may instead give an https `url`. Exactly one of `file` and `url` is required, and `file` requires a `huggingface` source. A moving revision such as `main` is resolved per download, so a publisher's commit between the lookup and the source download is visible; pin a commit hash as `revision` when that matters.

A lookup may also name a file uploaded to the pipeline's own dataset with `upload: { name }`, whatever the source's form; exactly one of `file`, `url` and `upload` is required.

Each lookup file is read once per run, before the first source file, through the same guarded fetch and private scratch file as a shard, and is removed before the next download, so still only one file occupies disk. Only the key and field columns are decoded, one row group at a time. The key map is held in memory and bounded by `maxRows` (default 200,000, maximum 1,000,000) and `maxMemoryBytes` (an estimate of the map's size, default 64 MiB, and at most 256 MiB for all of a mapping's lookups together); `maxBytes` caps the download as for shards. Exceeding a cap fails the run instead of truncating the map, because a truncated map would silently drop joins from arbitrary rows. Keys compare as trimmed text, so `5` and `"5"` match; an empty or list value never matches.

A source row whose key has no match gets none of the lookup's fields; the fields are absent, not null. The run report says, per lookup, how many rows and distinct keys the file had and how many documents matched or missed (`report.source.lookups`), so a wrong `on` column shows up as a run with no matches. A key that appears twice with identical field values is kept once. A key that appears twice with different values fails the run with the key and file: a join cannot know which value is right, and taking the first would attach whichever row the publisher happened to write first. Joined fields are stored and rendered like metadata columns: lists stay lists, and each field becomes a `- Label: value` line in the embedded text. Their names may not collide with metadata, constants, reserved fields or another lookup's fields. A lookup never changes document ids, which still come only from the source's origin and row id.

### Uploaded files

A pipeline may read a Parquet file that was uploaded to its own dataset, so the rows stay inside genki under the tenant's access rules and need not be published at a public https address first:

```yaml
source:
  kind: parquet
  upload:
    name: innspill.parquet
  mapping:
    fields:
      id: id
      title: title
      text: [summary]
      url: source_url
      metadata: [category, submitter, document_type, themes, sector]
```

`.parquet` is an upload type (`application/vnd.apache.parquet`), under the same 50 MB cap per file as other uploads. `name` is the file's name as the upload route keeps it: no folder, a letter or digit first, at most 200 characters before the lower-case `.parquet`. The run reads it from the blob store under the run's tenant and the pipeline's own dataset's upload folder only; the name is checked again when the file is read, so a stored spec that skipped validation cannot reach another folder, dataset or tenant. The file is copied into the same private scratch file as a download, under the same `maxBytes` and platform ceiling, decoded with the same page and row group limits, and removed before the next file, so still only one file occupies disk. The 50 MB cap should fit the tables this is for: a few hundred submissions with their text and derived fields come to a few megabytes compressed, by estimate rather than measurement. A larger table belongs at an https address or on Hugging Face, where `maxBytes` applies.

The origin is `upload://{tenant}/{dataset}/{name}`, without the file's hash or upload time. Uploading a changed file under the same name keeps every row's document id, so the next run updates those documents in place; a row the new file lacks is not in the next generation, and a file under another name is a new table. Every run reads the file whole, so the first run after an upload sees the new file: on another engine it writes a new generation, and on the knowledge database its listing compares each row with its record (below). The run report lists each uploaded file the run read, with its size, hash and upload time (`report.source.uploads`), so a reader sees which version a run used. A file that is gone (deleted, never uploaded, or under another name) fails the run with `the uploaded Parquet file is not in the dataset`, and a file over the ceiling fails it with the ceiling in bytes; both, and a column the file or a lookup lacks, are refusals, so on the knowledge database the run fails at once, without retries, and the message never names the file (issue 1752); the previous generation stays active, as with a failed shard. Deleting the file therefore does not remove its documents: they stay until the pipeline reads another file or is deleted. A platform without uploads refuses the pipeline before a run starts.

An upload pipeline on the same dataset leaves `.parquet` files out: they are tables for a parquet pipeline, not documents, so they are neither ingested nor listed as skipped, and the documents list never counts them as pending. Refusing the upload unless a parquet pipeline names it was rejected: a person usually uploads the file before writing the pipeline that maps it, and a pipeline can change its file later.

### On the knowledge database

A Parquet pipeline also fills a dataset on the knowledge database ([ADR 0042](0042-the-knowledge-database.md)), from every form above: `upload`, `url`, `urls` and `huggingface`, with lookups. Its run lists the table as a listed source: the `knowledge.ingest` job reads the file or shards once, through the same download, scratch file, limits, lookups and filters as a run on another engine, and lists each row that passes the filters as one document with the same id as above. A file that cannot be read, a failed shard, a duplicate id in a sharded table, a lookup over its caps or an upload that is gone fails the listing, which is then incomplete: it writes and deletes nothing, and the job fails like any listing that cannot be read. A row the table no longer holds is deleted after two complete listings in a row without it, like a folder file.

The record of each row keeps the mapped row as plain JSON: its id, origin, row id, title, the embedded text and the stored fields (metadata, joined fields, constants, `lastmod` and `year`, with lists kept as lists). Its metadata hash covers that whole mapped row, so a row whose text or any field changed is indexed again and an unchanged row is neither embedded nor written. A `knowledge.index` job builds the document from the record alone and never reads the file, so a table of 50,000 rows is read once per run, not once per row. The fields reach the stored document as on another engine, so a `multiselect` filter on a list column and `/api/facets` read each value.

The cost is in the knowledge database: a row's record holds its text and fields, about the decoded size of its mapped columns before the database compresses it, beside the chunks that hold the text again. Two caps bound it. A row whose record would be over 1 MiB keeps only its id and the start of its origin, row id and title (at most 2,000, 500 and 500 characters), and its document is skipped as `too_large`. A listing whose records add up to more than 256 MiB fails (`the Parquet listing holds more than 268435456 bytes of records`), since the listing job holds a run's listing in memory and writes its records in one transaction. Staging each row in Blob storage and indexing in batches per file were considered: staging adds a store and a cleanup to every listing for rows the database holds anyway, and batches per file would bypass the per-document records, change detection and deletes that every other source on the knowledge database shares. The run report on the knowledge database counts documents as for other listed sources; the lookup and upload facts that the report on another engine carries are not reported there yet.

Each visited shard downloads through the same guarded fetch as other public ingestion files: http/https only, private/reserved addresses refused, every redirect checked, at most five redirects, and a two-minute read timeout. Source specs require https. CDN redirects are allowed without a host allowlist. Tree pages also use the guard. Each connection is pinned to its validated DNS addresses while preserving the original hostname for HTTP Host, TLS SNI and certificate verification. Every redirect uses fresh validation and transport, preventing DNS rebinding between validation and connection. Cancellation propagates through fetch, download and file range reads.

Downloads stream with backpressure into a private file under `INGEST_WORKING_DIRECTORY` (composition option `ingestWorkingDirectory`, access option `workingDirectory`), defaulting to the OS temp directory. `INGEST_FOLDER_ROOT` is an input/read boundary for folder sources and is not reused as writable scratch space. Each run creates a unique directory with a mode-0600 file. The file handle closes and the directory is removed in `finally`, including early iteration exit, failure and abort. Shards download and decode sequentially; only one shard occupies disk per run.

`maxBytes` now caps disk consumption **per shard**, default **1 GiB**, maximum **20 GiB**, and never above the platform ceiling `INGEST_PARQUET_MAX_BYTES` (1 GiB unless an operator raises it); previously supplied smaller limits remain valid. Decoding is bounded too: a page may declare at most 64 MB uncompressed and a row group at most 128 MB, checked before and during decompression. An operator who raises the ceiling provisions writable ephemeral disk for it per concurrent Parquet run, plus other application scratch use. Mount scratch storage separately when the container's ephemeral storage budget is smaller, and size container storage requests/limits accordingly. OS termination, SIGKILL or a machine crash cannot execute `finally`; ephemeral volume lifecycle or operator cleanup handles abandoned directories. There is no persistent cache or resumption.

Decoding uses hyparquet (MIT), with Snappy from hyparquet and gzip, Brotli and ZSTD from `node:zlib`, without platform-specific native binaries. Each decompressor stops at the page's declared uncompressed length, so a page that inflates past it fails instead of filling memory. LZ4, LZ4_RAW and LZO pages are refused with a clear error; no source we read uses them. It remains in `@genai/providers-parquet`, behind the structural `ParquetReader`/`ParquetFile` interfaces in `@genai/ingest`. The API supplies a file-backed AsyncBuffer with `fs` byte-range reads. Hyparquet reads the footer, then the selected columns of **one row group at a time**, reusing metadata for that iteration. Memory is proportional to metadata, one decoded row group and ingestion concurrency, not the downloaded file. A row group or page over the decoding limits above fails the run instead of exhausting memory. Existing byte-array reader callers remain supported.

Any visited shard download, schema or decode failure, or duplicate id in a sharded table, throws from source iteration and fails the run. The existing generation writer only promotes after iteration completes, so previously active data remains active. Partial staged generations follow existing storage retention behavior. This is preferable to promoting an incomplete table that silently removes documents from failed shards.

### Set up from the file's own columns

The portal sets up a Parquet source from the file itself, not from column names typed by hand (issue 1441). `POST .../datasets/{dataset}/source-preview` takes a source as a pipeline names it, with or without its `mapping`, and reads the first file through the same download, egress guard, byte caps and reader as a run; an upload is read only from that dataset of the caller's own organisation. It answers with the footer's top-level columns and their types, the row count the footer declares, the first rows (5 by default, at most 20, long text cut short), and, with a mapping, the columns it names that the file lacks or the first rows as the documents they become, after the filter. It reads no lookup file, and it reads only the first file of a set of shards. Nothing is stored and it needs no change reason, since nothing changes. It is a read of content: an operator reading another organisation's source is recorded as a content read, as for its documents. A file the reader cannot decode is refused with the reader's own sentence (such as "The file is not a readable Parquet file") and without the decoder's words after it, a status from the server is given without the address it was sent on to, and a platform without Parquet sources, or without uploads for an upload, answers `409`.

The new-dataset form offers Parquet with three ways in: a Hugging Face file or shard pattern, an https URL, or a `.parquet` file uploaded to the dataset. Since the call reads from a dataset, the form creates the dataset (and uploads the file) when the columns are first read; a name or search scope changed after that is saved with the pipeline. An upload is read under the name the dataset stores it by, which may differ from the file's own name. The form offers only the columns the footer lists for `id`, `title`, `text`, `url`, `date`, `year` and metadata, shows the first rows as documents, and before it saves the pipeline it asks the call again with the mapping: a column the file lacks is refused by name and nothing is saved. Its labels, help texts and limits come from `ParquetMapping@v1` on `/schemas`, in bokmål and English ([ADR 0030](0030-frontends-from-schemas.md)). The dataset settings show the same column form for a saved Parquet pipeline once its columns are read, and keep what the form does not show: lookups, filter conditions, constants, the row cap and a metadata column's own name. A save that leaves the columns as they were sends the stored source unchanged. The place a saved source reads from is shown, not edited, there.

A whole first file is downloaded for a preview, up to the source's `maxBytes`, since the run's reader works on a scratch file (see below). Reading only the footer with range requests would be cheaper for a large file, but needs the guard on every range request; it is left until a large file makes the wait a problem.

## Why

An explicit logical table identity gives stable ids even when filenames, globs, revisions and shard counts change. Requiring the name avoids guessing configs/splits from layouts, and lets publishers use the same mechanism for multiple tables. A config/split convenience resolver is deferred; explicit lists and globs cover existing publishing layouts without another discovery protocol.

A local file provides a consistent downloaded snapshot, single-pass accounting, backpressure, cancellation and reliable per-shard cleanup while retaining the existing SSRF and redirect policy. Hyparquet's direct URL range reader was considered: it would require the guard on every HEAD/range/redirect, CDN range support and protection against the underlying remote file changing between ranges. A scratch file is simpler and works with hosts that do not support ranges, at the cost of downloading the whole selected shard before decoding any row.

Lookups make a related table usable as filters without converting either file, for example giving each definition its law's jurisdiction so one filter covers both kinds of document. A list of lookups costs nothing over a single object and avoids a breaking change when a table needs two joins; three is enough for the layouts we know. Reading the whole lookup file once into a bounded map is simpler and faster than per-row range lookups, and the caps make its memory explicit. Failing on caps and on conflicting duplicate keys is consistent with sharded tables, which fail on duplicate row ids rather than promote data that may be wrong. A general join between pipelines or datasets was rejected as out of scope: the lookup is part of one source's mapping and runs inside one ingestion run.

Rejected: DuckDB (native dependencies and an unnecessary SQL surface), converting to CSV (loses lists and types), retaining entire files in memory, deriving sharded ids from individual filenames, and promoting partial tables after a failed shard.
