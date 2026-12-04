# Curated list sources

A curated list source is a dataset filled from a reviewed list kept in this repository, not from a search or a crawl: a person approves each line in a pull request, and a dev script turns the list into files that an `upload` pipeline reads. It suits a source whose texts are open but whose selection matters. The files are HTML with real headings, so the pipeline's `parts-section` chunking cuts them by section from their conversion parts ([ADR 0055](adr/0055-conversion-parts.md), "Formats"), and their meta tags become the documents' fields ([Meta tags as fields](api/datasets.md#meta-tags-as-fields)). The first one is Digdir's `eu-documents`, EU acts and Commission documents from CELLAR (issue [#1283](https://github.com/digdir/genki/issues/1283)).

## The parts

| Part                                                                                                                           | For `eu-documents`                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| The list: one line per document, with its id, short name, type, licence and why                                                | `scripts/eu-documents/list.yaml`                                                                            |
| A dev script that fetches each line's text and writes one XHTML file per document or part                                      | `scripts/eu-documents.ts`, run with `npm run eu-documents -- --out <dir>`                                   |
| The rules for headings, names, versions and refusals, as tested functions                                                      | `scripts/eu-documents.test.ts`                                                                              |
| The dataset, in Digdir's organisation and searchable by every organisation, with its filters and the credit in its description | `scripts/eu-documents/dataset.json`, the body of `POST /tenants/991825827/datasets`                         |
| The pipeline: an `upload` source that keeps the files' meta tags, chunked by section                                           | `scripts/eu-documents/pipeline.json`, the body of `POST /tenants/991825827/datasets/eu-documents/pipelines` |

The dataset belongs to an organisation, not to the platform, because only the organisation that owns a dataset can upload its files: a dataset in the platform catalogue (`apps/api/config/local/knowledge.yaml`) has no uploads. Its `searchScope: all` lets every organisation search it, as they search Kudos, while its files, pipeline and runs stay with Digdir.

## Creating the dataset

Once per environment, a person in Digdir with `manage-datasets` creates the dataset and its pipeline from the two request files, each with a `change-reason` header: `POST /tenants/991825827/datasets` with `scripts/eu-documents/dataset.json`, then `POST /tenants/991825827/datasets/eu-documents/pipelines` with `scripts/eu-documents/pipeline.json`. The portal has no field for the pipeline's `meta` list, so the pipeline is created through the API. A change to either file is made the same way, with `PUT`.

## Adding or changing a line

1. Edit the list in a pull request; its review approves the line. Each line needs its id, short name, type, licence and a why; the script refuses the whole list otherwise, and refuses an id listed twice.
2. Run the script. It prints the name of every file it wrote, and refuses a line it cannot read as the list says.
3. Upload exactly the files it printed to the dataset: in the portal, the dataset's uploads, or `POST /tenants/{tenant}/datasets/{id}/uploads` with the files in the field `files`. A file's name holds the short name and the id, never a date, so a file of the same name replaces the last one and stays the same document. A file whose bytes have not changed is the same as before.
4. Delete from the dataset every file the script did not print: a file whose line left the list, or one uploaded by hand. Only the script's files belong in the dataset, so it holds what the reviewed list says and nothing else.
5. Run the pipeline, if the upload did not start a run.

Each file must stay under the upload cap of 50 MB; the script refuses to write one that is larger.

## The EU documents

- **Where the texts come from.** CELLAR, the Publications Office's store behind EUR-Lex, with no key or login: metadata by SPARQL at `https://publications.europa.eu/webapi/rdf/sparql` (ELI, date, English title, consolidated versions, amending acts), the text as XHTML from `http://publications.europa.eu/resource/celex/<CELEX>` by content negotiation. A document CELLAR serves as several files (it answers 300 with a list) is read file by file, in CELLAR's order; the list names each file under `files`, and the script refuses the line when CELLAR serves another number of files. The script waits a second between requests.
- **Acts.** Each recital block (recitals joined up to 4,000 characters), article and annex is an `h2` with CELLAR's id (`<h2 id="art_26">Article 26: Obligations of deployers of high-risk AI systems</h2>`), its paragraphs as body. There is no `h1`: the official title is a line of text, so a chunk's context line is the file's name and the article, «AI Act 32024R1689 > Article 26: Obligations of deployers of high-risk AI systems».
- **File names.** The short name, the part's name when there is one, and the CELEX, as the upload keeps a name (letters, digits and hyphens): `AI-Act-32024R1689.xhtml`. The upload makes a name with spaces or brackets into such a name, so the script writes it that way and the names it prints are the ones in the dataset.
- **Amended acts.** An act that another act amends is read only in its latest consolidated version in force (dated no later than the day of the run), and the script refuses the act rather than read it as adopted when that version is missing, cannot be read or has no articles, so no replaced article reads as current. It is two files: `AI-Act-32024R1689.xhtml` with the articles and annexes as amended, carrying `consolidated_to` and linked to the consolidated text on EUR-Lex, and `AI-Act-recitals-32024R1689.xhtml` with the recitals of the act as adopted (a consolidated text has none, and recitals are never amended), linked to the act as adopted. An act nothing amends is one file, read as adopted and linked to its ELI page.
- **Commission communications and staff working documents.** One file per file CELLAR serves, named from the list. Word's heading styles become headings one level down (`Heading1` is `h2`). A file's title page and table of contents are left out when it has headings of its own. Each file links to the document's CELEX page on EUR-Lex.
- **Fields and links.** Every file carries `celex`, `eli`, `document_type`, `consolidated_to` (an amended act's articles) and `licence` as meta tags, and the EUR-Lex page of the text it was read from as its canonical link. The pipeline keeps the five as fields, and the catalogue entry filters on `celex` and `document_type`. A source's link opens the page at its top; the article is named by the chunk's heading path.
- **The same bytes on a re-run.** Nothing in a file depends on the day of the run but the version it reads, so a re-run with nothing changed in CELLAR writes the same files.
- **Licence and credit.** Every file says, in its text: «© European Union, https://eur-lex.europa.eu/», that it was converted for search, that only the text in the Official Journal is authentic, and its licence from the list. The dataset's description says the same.
- **Language.** The texts are English, and the dataset stems words as English (`textSearchConfig: english`). Norwegian questions find them by the embeddings.
- **Refresh.** By hand: when the list changes, and when an act in it is amended. How often, and who keeps the list, is for the team to decide (issue [#1283](https://github.com/digdir/genki/issues/1283)).
