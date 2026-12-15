# Conversion parts in the Docling export of KUDOS

The four scripts in the table read a sample of the Docling 2.123.1 export of KUDOS PDFs (`<2 hex>/<sha256>/docling.json`) and measure the facts ADR 0055 rests on. Each script sorts the export's files by path and then draws its sample with `random.sample` and a seed, so the same seed gives the same files. Run on 13 November 2026. `landing_pages.py` asks KUDOS itself for its file URLs (below). No document text is in this file.

| Script              | Files | Seed 7 pages | Seed 11 pages |
| :------------------ | ----: | -----------: | ------------: |
| `stats.py`          |   200 |       11,175 |        12,178 |
| `labels_footers.py` |   200 |       11,175 |        12,178 |
| `spans.py`          |   200 |       11,175 |        12,178 |
| `storage.py`        |   300 |       18,199 |     (not run) |

## Parts (`stats.py`)

Parts are the blocks `normalise.py` makes (`docling_blocks`, then `finish`).

| Measure                                      |  Seed 7 | Seed 11 |
| :------------------------------------------- | ------: | ------: |
| Parts                                        | 121,274 | 137,340 |
| Parts a page                                 |    10.9 |    11.3 |
| Parts crossing a page (more than one page)   |  1.64 % |  1.60 % |
| Parts marked furniture                       |  15.0 % |  17.4 % |
| Pages with a character outside the BMP       |  0.05 % |  0.16 % |
| Tables                                       |   3,160 |   3,338 |
| Tables with merged cells                     |  26.4 % |  26.3 % |
| Table HTML, share of the parts' JSON         |   7.1 % |   7.1 % |
| Parts' JSON, bytes a page                    |   5,896 |   6,252 |
| Pages with a printed label (first pass)      |  71.5 % |  67.8 % |
| Of those, label differs from the page number |  47.8 % |  55.6 % |

The 3,160 and 3,338 tables include 249 and 234 with the label `document_index`, a table of contents.

## Pages a part covers (`spans.py`)

Pages come from every `prov` entry of an item. `stats.py` and `storage.py` use the first only.

| Measure                                                       |          Seed 7 |         Seed 11 |
| :------------------------------------------------------------ | --------------: | --------------: |
| Parts on 1 page                                               |         119,284 |         135,145 |
| Parts on 2 pages                                              |           1,955 |           2,162 |
| Parts on 3 pages                                              |              31 |              28 |
| Parts on 4 pages                                              |               2 |               5 |
| Parts on 5 pages                                              |               2 |               0 |
| Parts on 3 or more pages, all with the label `text`           |              35 |              33 |
| Of those, with a page between that the part is not on         |              10 |              10 |
| Tables (label `table`)                                        |           2,913 |           3,107 |
| Tables on more than one page                                  |               0 |               0 |
| Tables followed directly by a table on the next page          |     191 (6.6 %) |     265 (8.5 %) |
| Of those, with the same number of columns                     |             145 |             219 |
| Pages where no part starts                                    |     856 (7.7 %) |     494 (4.1 %) |
| Body parts that start on an earlier page than the part before |   3, in 2 files |   4, in 2 files |
| Parts with the label `document_index`                         |             249 |             234 |
| Parts with a checkbox label                                   |             513 |             501 |
| Parts with the label `page_number` or `title`                 |               0 |               0 |
| Layers                                                        | body, furniture | body, furniture |

## Labels and footers (`labels_footers.py`)

A page's label is the first furniture text on it that reads as a page number (`12`, `s. 12`, `side 3 av 9`). The rule keeps it when the nearest labelled page before it or the nearest after it, each within 2 pages, has the same offset from the physical page number, and drops a label with no labelled page within 2 pages. A running title left in the body is text that is not furniture, repeats on 3 or more pages of a file (digits folded) and sits only in the top 10 % or only in the bottom 10 % of the page (the strict same-band rule). A contact line is body text in the bottom 15 % of a page with a phone number, an e-mail address or a word such as `telefon` or `saksbehandler`.

| Measure                                                   | Seed 7 | Seed 11 |
| :-------------------------------------------------------- | -----: | ------: |
| Pages with a printed label                                | 71.5 % |  67.8 % |
| Pages the label rule keeps a label for (coverage)         | 70.5 % |  66.2 % |
| Labels the rule keeps (agreement with a neighbour)        | 98.6 % |  97.6 % |
| Coverage when a lone number in the body counts too        | 73.7 % |  69.1 % |
| Pages with a running title left in the body (strict rule) |  4.8 % |   7.3 % |
| Files with one                                            |     36 |      36 |
| Files with a contact line in the bottom band              | 20.5 % |  24.5 % |
| Contact lines the same-band rule catches                  |   0/91 |   0/106 |
| Texts marked furniture                                    |  9.3 % |  11.4 % |

The second coverage row also reads a number in the body that sits in the top or bottom 8 % of a page with no furniture label, kept when an adjacent page has the same offset. That is close to `docling-parts`, which makes a lone number in the top or bottom 10 % furniture (ADR 0055) and reads labels from it. The script also prints the counts behind these shares, numbers in the body near the page edge, Roman numerals (none of the pages that have one get a label) and repeated text in the middle of the page.

## Storage (`storage.py`)

PostgreSQL 17.11 in a throwaway container, 300 files, seed 7: 18,199 pages and 201,078 parts. A keeps one row per page with the page's parts as a jsonb array; B keeps one row per part. Times are medians over 200 warm calls with random arguments, in ms. The stored record is the benchmark's (`genki.blocks/1`), not ADR 0055's: one region a part, on its first page, table HTML with merged cells repeated, no unit kind, labels null, and heading paths of one step. The sizes are lower bounds for the ADR's record.

| Measure                                          | A, a row a page |           B, a row a part |
| :----------------------------------------------- | --------------: | ------------------------: |
| Bytes a page (pglz)                              |           2,872 |                     6,238 |
| GB for 2.55 million pages                        |             7.3 |                      15.9 |
| GB for 3.14 million pages                        |             9.0 |                      19.6 |
| Bytes a page with lz4                            |           3,283 |                     6,300 |
| Read one page                                    |            0.18 |                      0.56 |
| Read `seq` ± 5                                   |            0.22 |                      0.19 |
| Read pages ± 1                                   |            0.27 |                      0.41 |
| Quote offset to part                             |            0.19 | 0.26 (0.17 with an index) |
| All body parts of a file                         |             3.5 |                       2.5 |
| All body parts of the largest file (8,496 parts) |              66 |                        43 |
| Count by kind over the sample                    |             173 |                        27 |
| Same, scaled to 2.55 million pages               |            24 s |                     3.8 s |
| Delete and write the largest file (medians, ms)  |          3 + 66 |                    5 + 69 |

Adding the number without a rewrite, tried by hand in a throwaway PostgreSQL 17 container on 16 November 2026: a table of 45,000 conversions with 60 pages each (202 MB), in one transaction with a 5-second lock timeout. `add column id bigint`, a sequence as its default, a unique index on it (12 ms) and `src_conversion_units` with its foreign key all ran, and the table kept its file node. A row inserted afterwards got a number; the earlier rows have none. `create unique index concurrently` in the transaction failed, as PostgreSQL documents.

## Landing pages behind KUDOS file URLs (`landing_pages.py`)

Run on 30 November 2026 (issue 631): 1,000 file URLs, 942 main files and 58 attachments, taken at random from 40 listing pages of 50 documents spread over all 924 pages of the KUDOS listing (seed 7). Only the first 2,048 bytes of each answer were read, and nothing was stored.

| Host that answered | Answer                          | Files | Redirected | `Content-Disposition` |
| ------------------ | ------------------------------- | ----: | ---------: | --------------------- |
| `kudos.dfo.no`     | PDF (`%PDF` in the first bytes) | 1,000 |          0 | `inline`: 1,000       |
| any                | landing page or other HTML      |     0 |          0 |                       |

No file URL answered with a landing page, and none was redirected; with the 300 of 300 of the first probe on 16 November 2026, 1,300 of 1,300. So a seeded file's link is the file URL KUDOS lists, and every PDF opens in the browser, where `#page=N` works. The fetch still follows `citation_pdf_url` if KUDOS ever answers with a landing page.

## How to run

```sh
python3 -I stats.py <export root> 200 7
python3 -I labels_footers.py <export root> 200 7
python3 -I spans.py <export root> 200 7
docker run -d --name parts-measure -e POSTGRES_PASSWORD=x -p <port>:5432 postgres:17
PARTS_DSN='host=127.0.0.1 port=<port> user=postgres password=x dbname=postgres' <python with psycopg> -I storage.py <export root> 300 7
docker rm -f parts-measure
```

Use seed 11 for the second sample. `storage.py` drops and creates its own tables, so run it only against a throwaway database.

```sh
python3 -I landing_pages.py 1000 7 > <scratch dir>/landing_pages.jsonl
```
