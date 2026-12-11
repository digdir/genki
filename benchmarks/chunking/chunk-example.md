# What a chunk looks like (one Kudos question)

**Question** (test case `ka-kudos-043`): _Hva er Riksrevisjonens mål med revisjonen av årsregnskapet til Nidaros Domkirkes Restaureringsarbeider for 2024?_

**Expected:** the annual report of Nidaros Domkirkes Restaureringsarbeider for 2024, page 56.

## 1. Today: a page chunk (`pages`)

One chunk per page, with the page's text as Docling gives it. Nothing says which report or year the page belongs to.

> **Page 56, 3,715 characters**
>
> \# Ledelsens, styrets og det overordnede departementets ansvar for årsregnskapet
>
> Ledelsen og styret er ansvarlige for å utarbeide årsregnskapet som gir et dekkende bilde i samsvar med regelverket for økonomistyring i staten. ...
>
> \# Riksrevisjonens oppgaver og plikter ved revisjon av årsregnskapsoppstillingene
>
> Vårt mål er å oppnå betryggende sikkerhet for at årsregnskapsoppstillingene som helhet ikke inneholder vesentlig feilinformasjon, ...

**What ranked first with pages: the same agency's report for 2019, page 30.**

The audit report (Riksrevisjonens beretning) is nearly the same text every year and for every state agency. A page from another year looks just as good to the search:

> \# Riksrevisjonens beretning
>
> \# Uttalelse om revisjonen av årsregnskapet
>
> \# Konklusjon
>
> Riksrevisjonen har revidert Nidaros domkirkes restaureringsarbeiders årsregnskap for 2019. ...

## 2. Recommended: a section chunk with a context line (`section-L3+ctx`)

A chunk starts at each heading of level 1 to 3 and holds what follows it, up to 4,000 characters. A longer section is cut at a part boundary. The first line names the report and where in it the chunk sits.

That line is embedded with the chunk, and it goes into the full-text search text too. The reader is shown the chunk without it.

> **Pages 55 to 56, first piece of the section, 3,370 characters**
>
> **Årsrapport Nidaros Domkirkes Restaureringsarbeider 2024 (KUD) > DEL VI - ÅRSREGNSKAP > Riksrevisjonens beretning**
>
> Riksrevisjonens beretning
>
> Konklusjon
>
> Riksrevisjonen har revidert årsregnskapsoppstillingene for Nidaros Domkirkes Restaureringsarbeider for regnskapsåret 1. januar - 31. desember 2024. ...
>
> Etter Riksrevisjonens mening oppfyller årsregnskapsoppstillingene gjeldende krav, ...
>
> _(the piece ends at the heading "Riksrevisjonens oppgaver og plikter ved revisjon av årsregnskapsoppstillingene"; "Vårt mål er ..." starts the next piece, which carries the same context line)_

With this chunking, the right report and section ranked first: the line says **2024** and **Riksrevisjonens beretning**, and the 2019 page does not.

## 3. Small chunk with a context line (`small-1000+ctx`)

The same line, with at most about 1,000 characters of text, and never across a heading. It is more precise, but there are 3 times as many chunks.

> **Årsrapport Nidaros Domkirkes Restaureringsarbeider 2024 (KUD) > DEL VI - ÅRSREGNSKAP > Riksrevisjonens beretning**
>
> Riksrevisjonens beretning
>
> Konklusjon
>
> Riksrevisjonen har revidert årsregnskapsoppstillingene for Nidaros Domkirkes Restaureringsarbeider for regnskapsåret 1. januar - 31. desember 2024. ...
>
> Oppstilling av bevilgnings- og artskontorapporteringen viser at 58 448 130 kroner er rapportert netto til bevilgningsregnskapet.

## Where the line comes from

| Part of the line                                              | Source                                          |
| ------------------------------------------------------------- | ----------------------------------------------- |
| Årsrapport Nidaros Domkirkes Restaureringsarbeider 2024 (KUD) | The document's title in Kudos                   |
| DEL VI - ÅRSREGNSKAP > Riksrevisjonens beretning              | The part's heading path, from `docling-parts` 3 |

No model writes anything, so the line costs nothing beyond the extra tokens it adds to the embedding.

## A flaw found while making this page

In the research script, the pieces of a cut section all carry the whole section's page range. A piece is then counted for pages it does not hold.

We checked it with each question's answer pattern against the exact chunk ranked first:

| Setup                       | Rank-1 hits with the answer pattern in that chunk |
| --------------------------- | ------------------------------------------------- |
| section-L3+ctx              | 20 of 20                                          |
| section-L3+ctx + Cohere Pro | 37 of 38                                          |

So the flaw does not drive the results. A real build should give each piece its own pages.
