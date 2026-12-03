# Arbeidsmåter: a concept for workflows in Katalog

Status: concept; the v3 screens that build on it are opt-in behind the `serviceV3` and catalogue v3 flags; KA keeps its pinned agent-loop until the user switches it.

## Problem

Oppsett › «Arbeidsmåte» shows a sentence, a «Grundighet» number and four phase names (setup-how.tsx:105). The phases are display text (strategy-catalogue.ts:166, `pipeline`), not things you can open, measure or change. An AI engineer cannot see which phase lost the sources, change one phase's instructions, or compare two ways of working on the test set with only that changed. Workflows belong in Katalog (2026-12-01: recipes browse and create there, no tabs, ids behind «Avansert»).

## Inventory: what the API already gives

| Need                                                                                                                        | Status                            | Where                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------- |
| List ways of working, phases as text                                                                                        | API finnes                        | services.ts:2387, schema services.ts:197 (`pipeline`)                                    |
| Agent phase knobs: prompt sections role/reasoning/workflow/gate, model roles planner/judge/synthesis, budget, ablate stages | API finnes (as one config)        | strategy-agent-loop index.ts:139, :175, :180, :208; prompts.ts:4                         |
| Recipes (own + Digdir), one version, YAML, versions list                                                                    | API finnes                        | services.ts:2548, :3157; access.ts:2336, :2322                                           |
| Fork / save a recipe                                                                                                        | API finnes                        | POST /definitions (definitions.ts:221), as katalog-v3 SaveRecipe.tsx does                |
| Agent inside a recipe (so agent-loop can be forked)                                                                         | API finnes                        | step `params.agent` (strategy-step-flow runtime.ts:476; portal step-agent.tsx:85)        |
| Per-step settings with labels                                                                                               | API finnes                        | services.ts:2477 (`params` with x-label)                                                 |
| Test set run of a draft with an inline definition; case-by-case compare                                                     | API finnes                        | services.ts:1644 (`definition`), :1745; work.ts:1446 (case → task)                       |
| Run timeline: per step type, model, tokens, seconds, reads                                                                  | API finnes                        | platform.ts:463, schema :322                                                             |
| Cost per step                                                                                                               | API finnes                        | `costNok` on timeline steps (platform.ts, #1264)                                         |
| Phase per timeline step                                                                                                     | API finnes                        | `phase` and `phaseTitle` on timeline steps (platform.ts, #1264)                          |
| Phase → config keys and prompt section map                                                                                  | API finnes                        | `phases[]` with settings, instructions and models (services.ts `StrategyPhase`, #1266)   |
| Where sources are lost (found/shown/read)                                                                                   | API finnes, operators only        | work.ts:2204                                                                             |
| Cited sources per run (last stage of the funnel)                                                                            | API mangler                       | not in timeline or attribution                                                           |
| Measured results per phase over a test set run                                                                              | API mangler                       | must today fetch every case timeline                                                     |
| «Anbefalt» recipe                                                                                                           | API mangler                       | portal-only `recommended` (api/recipes.ts); the API never sends it                       |
| Cost estimate for a recipe on this service before running                                                                   | API mangler                       | no eval-run estimate; batch only (services.ts:2220)                                      |
| Share an own recipe with everyone                                                                                           | API mangler                       | operator-only shares (services.ts:3203); katalog-v3 says «kontakt Digdir» (Rail.tsx:277) |
| Logg filter «svar uten kilder», bad answer → test case                                                                      | filter mangler; candidates finnes | work.ts:953; work.ts:1808                                                                |
| genki-admin: describe_strategy, get_run, explain_run, evaluate_change (McNemar)                                             | finnes                            | admin-mcp tools.ts:431, :998, :1107, :1191                                               |

Two gaps in what is built: katalog-v3 `EntryDetail` uses `LinkTabs` (EntryDetail.tsx:249, :307), which breaks the no-tabs decision, and `recipeSourceOf` returns nothing for agent-loop services (test-edition.ts), so KA cannot be saved as a recipe.

## Concept

One model for both kinds: every built-in strategy shows in Katalog as a Digdir recipe (read-only), and every recipe has phases. For agent-loop the phases map to real knobs: «Planlegg» = planner model + `workflow` section; «Søk og les» = tools, `budget`, `search`; «Vurder grunnlaget» = judge model + `gate` section + sufficiency/grounding gates; «Svar» = synthesis model, `generationPrompt`, length, citing. For step flows a phase is a step (or a named group of steps).

### a) On the service: the «Arbeidsmåte» card

Same shape as the model card. Phase rows and «Grundighet» leave Oppsett; they live in the recipe.

```
┌ Arbeidsmåte ─────────────────────────────────────────────┐
│ Agent som søker selv · v3            [Anbefalt]          │
│ 0,42 kr per svar · målt på testsettet (40 spørsmål)      │
│ 34 av 40 bestått · 92 % med kilde                        │
│ [Bytt arbeidsmåte]   Åpne i Katalog ›                    │
└──────────────────────────────────────────────────────────┘
 not recommended:  [Endret fra anbefalt: 2 innstillinger]  [Bruk anbefalt]
 not measured:     ca. 0,30 kr per svar · anslått fra listepris
```

«Bytt arbeidsmåte» opens Katalog › Oppskrifter with `?service=<id>`: each card shows estimated cost for this service and «Anbefalt». Picking one never publishes: it writes to the testutgave and offers «Sammenlign på testsettet» with the price on the button.

### b) In Katalog: recipe detail (one page, no tabs)

```
Katalog › Oppskrifter › Agent som søker selv            v3 · Digdir · [Anbefalt]
Agenten søker og leser til den har nok, sjekker grunnlaget og svarer med kilder.
[Bruk i tjeneste]  [Lag din egen kopi]  [Sammenlign]
Målt på: Kunnskapsassistenten, testsett «Fasit», 28. nov  ▾ (or «denne kjøringen»)

  Fase                     Tid    Kostnad  Tokens   Kilder
▸ 1 Planlegg               1,1 s  0,03 kr    900
▾ 2 Søk og les (gjentas)   6,8 s  0,21 kr  14 200   112 funnet → 38 vist → 21 lest
    Hva den gjør   Søker i dokumentsamlingene og leser treff til den har nok.
    Instruksjoner  «Søk først bredt, så …»                    [Endre i din kopi]
    Modell         GPT-4.1 (EU) · samme som tjenesten
    Verktøy        Søk, Les dokument
    Grenser        8 søk · 20 lesinger · 60 s
    ▸ Avansert     budget.searches, promptSections.workflow, YAML
▸ 3 Vurder grunnlaget      0,9 s  0,04 kr  1 800    21 lest → 9 beholdt
▸ 4 Svar                   2,3 s  0,14 kr  3 100    9 → 7 sitert   ⚠ mister flest
Versjoner  v3 i bruk · v2 (12. nov) · v1   Endringer ›
```

### c) From a bad answer to a changed recipe and back

```
Sammenlign på testsettet «Fasit» (40) · bare arbeidsmåten endres
Samme modell, kilder og instruksjoner.          [Start · ca. 18 kr]
                    I bruk (v3)   Din kopi (v4)   Endring
Bestått             34/40         36/40           +2 (3 bedre, 1 verre)
Med kilde           92 %          95 %            +3 pp
Kostnad per svar    0,42 kr       0,47 kr         +0,05 kr
Tid per svar        11,1 s        12,0 s          +0,9 s
Per fase            Svar: 7 → 9 sitert · Søk og les uendret
Ulik sak  ▸ «Hvor lenge gjelder …» bestått → ikke bestått   Åpne kjøring ›
[Bruk v4 i testutgaven]   Holdes tilbake: 12 låste spørsmål
```

1. Logg › an answer › «Hva skjedde» groups steps by phase and says it plainly: «Fant 112, leste 21, siterte 2. Kildene forsvant i Svar.» Link «Åpne fasen i Katalog» opens the recipe with that phase open and «denne kjøringen» as the measure.
2. «Lag din egen kopi» forks (own, v1). Change the phase instructions; «Prøv på dette spørsmålet» runs the one question (test-run).
3. «Sammenlign» runs both on the service's test set with only the recipe changed, then «Bruk i testutgaven».
4. Publiser shows the compare as the gate. For KA: no fall in «Med kilde» or «Bestått» (claim support), else «Publiser» is disabled with the reason.
5. «Legg i testsettet» on the bad answer (testcase-candidates) so the fix stays tested.

## Walkthroughs (one pass) and fixes

| Task                            | Non-technical owner                                                                                  | AI engineer                                       | Failed, fixed in this doc                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| T1 cheaper workflow safely      | Card › «Bytt arbeidsmåte» › cheaper card › lands in testutgave › compare with price › Publiser gated | Same, reads per-phase deltas                      | Owner could not judge «safe». Fix: switch always goes to testutgave plus compare; gate on Publiser, not on the person                      |
| T2 why answers lose sources     | Logg answer: plain funnel sentence and the phase name                                                | Recipe detail, per-phase funnel over the test set | Attribution is operator-only and cited sources are not recorded. Fix: lane L1 (widen to manage-services, add cited)                        |
| T3 change one phase and compare | Not their task; their path is «Instruksjoner» in Oppsett                                             | Fork, edit phase, try one question, compare       | Digdir recipes and agent-loop could not be edited or forked. Fix: fork = StepFlow with one agent step carrying the config (L4)             |
| T4 save for others              | «Lagre som oppskrift» from the service                                                               | Same, plus «Fits when» and measured numbers       | Agent services could not be saved; «everyone» was a dead end. Fix: L4 + share request (L6); only aggregate numbers travel, never questions |

Also fixed: recipe detail is sections and disclosures, not tabs; «Grundighet» moves into the recipe's settings (owners see it under «Endret fra anbefalt» only when changed).

## Lanes

| Lane                            | Scope                                                                                                                                 | API it needs                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| L1 Run phases and source funnel | Emit `phase` on timeline steps (agent-loop by stage, step flows by step), cost per step, cited count; attribution for manage-services | done in #1264                                                                    |
| L2 Phase map                    | `phases[]` on strategies and recipes: title, description, config keys, prompt section, model role, tools                              | done in #1266                                                                    |
| L3 Measured per phase           | Aggregate a test set run per phase (time, cost, tokens, funnel); `recommended` and estimate per recipe for a service                  | new: GET eval-runs/{run}/phases, POST eval-runs/estimate; `recommended` on :2548 |
| L4 Agent as recipe, fork        | Strategies listed as Digdir recipes; fork agent-loop to StepFlow with one agent step; `recipeSourceOf` for agent-loop                 | finnes: POST /definitions, step `params.agent`                                   |
| L5 Recipe detail in Katalog     | Replace EntryDetail tabs with one page: phases, «Avansert», versions, «Målt på»                                                       | L2, L3; finnes: access.ts:2322, :2336                                            |
| L6 Share request                | «Alle kan bruke» sends a request Digdir decides on                                                                                    | new: POST step-flows/recipes/{id}/share-requests, reuse operator shares          |
| L7 Service card                 | «Arbeidsmåte» card in Oppsett v3, «Bytt arbeidsmåte» to Katalog with `?service=`                                                      | L3 estimate; finnes: eval runs                                                   |
| L8 Compare, recipe only         | Two draft eval runs with only `strategy` differing, compare table, per-phase deltas, priced start                                     | finnes: services.ts:1644, :1745; L3 for phases                                   |
| L9 Logg to phase, Publiser gate | Phase groups and plain funnel in the run drawer, deep link to the phase, «Legg i testsettet», KA claim-support gate                   | L1; finnes: work.ts:1808                                                         |

Order: L1, L2, L4 first (API); then L3, L5, L8; then L7, L9, L6. KA stays on its agent-loop v27 pin until the user switches.
