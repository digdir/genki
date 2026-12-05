# 0003 Evaluation is part of the platform

Status: accepted, 2026-10-12 (built; component comparisons partly built, 2026-10-26; amendment accepted with ADR 0040, 2026-10-29, partly built, 2026-10-30; comparisons across services and data on request, 2026-11-19; claim support and gates that only report, 2026-12-01; feedback kept off the run, 2026-12-02; runs that count for the same answers, 2026-12-05). Proposed 2026-10-06

## Decision

- An evaluation run is a task. It invokes the service under test for each case, like any other caller.
- Evaluators are a plugin type next to strategies: deterministic, model-based or human.
- Test sets are versioned records owned by a tenant, with cases split into train, validation and holdout. Optimisers never see the holdout split.
- Scores are `kernel.score` events on the task they judge, added with `Kernel.annotate`.
- Feedback lives only in the feedback store (`FeedbackStore`, table `eval_feedback`), keyed by the organisation that made the run, never as an event on the run (amended 2026-12-02). `recordFeedback` writes no `kernel.feedback` event, and the timelines and run reads leave out the ones written before (tested by `keeps a thumbs rating for the tenant without writing it to the run, so the run never shows who rated it`).
- Publishing gates live in the service definition. A version with a failing gate cannot be published to production.
- Every result records the code version, the data, the served model and the judge, so only like is compared with like. `GET /eval-runs/compare` may be asked (`allowDifferent`) to compare two runs that differ in data, services or served models, which is how two search engines or two versions of a service are compared on the same test set; it never compares runs on a different code version or judges (tested by `two runs on different services and data compare when the request allows those differences` and `a comparison still refuses runs on different judges or commits`). A publishing gate's no-regression comparison sets its own allowances.

## Component comparisons

A component behind a port (a document converter, an embedding model, a search engine, an index, a reranker) is compared with a candidate for replacing it in a benchmark under `benchmarks/`, with the shared code in `benchmarks/benchlib`:

- Every side is graded on the same items against a reference: the known-right answers. The reference never comes from a side's output.
- Every run records what it used, as service results do: commit and uncommitted changes, hashes of the code, the reference and the items, each side's settings and the package versions. Runs on different references or items are not compared.
- Differences are paired, with intervals from resampling whole documents. The verdict is against a margin stated before the candidate runs: "not worse" needs the whole interval above minus the margin, which is stricter than a `no-regression` gate.
- A change of document converter, embedding model or search engine on a dataset cites a current-vs-candidate result on that dataset's reference. The verdict must be "not worse" or "better"; "inconclusive" needs more items or an acceptance recorded with the change. Review checks this; nothing in the platform enforces it.

## Accepted with ADR 0040 (partly built)

These rules replace or extend the decision above once they are built. The ones marked built are:

- **One kind of run** (built). A run started in the portal ("Kjør test") is an eval run (`platform.eval.run`), and `EvalRun` is the only run record. Publishing gates, calibration and run comparisons read it. The run also scores the metric of each threshold gate the definition lists that a deterministic evaluator computes, `nynorsk.chrf` (`nynorskReference`) and `klarsprak.overall` (`klarsprakChecklist`) today, without model calls, so the portal's "Kjør testsettet" on the draft can satisfy those gates (tested in `integration.test.ts`). The subject a run records leaves out `spec.riskConfirmation`, which publishing stamps with who confirmed and when.
- **Evaluators may answer later** (built). An evaluator returns its scores at once or later (`evaluator@2`, ADR 0040).
- **Holdout stays in the platform** (built). Holdout cases never leave the platform for a trace sink.
- **`expected.criteria`.** A test case carries the named fields judges read in `expected.criteria`, such as `criteria` or `supporting_quotes`. A `criteria` case's criteria move there from `referenceAnswer`, which then holds only a reference answer. Existing test sets are upgraded when they are read, so stored versions keep their numbers (built).
- **Calibration for every model-based judge.** A judge, built in or a plug-in, blocks a publish only when both hold:
  - its agreement with human calibration labels is a Cohen's kappa of at least 0.6, over at least 30 labels with both verdicts among the judge's own;
  - its model is from another family than every model that wrote the answer. An embedder that only searches does not count.

  Until then its gates are advisory. A Langfuse judge is advisory whatever its calibration (ADR 0040).

- **Calibration details.** Numeric verdicts are split at 0.5 into good and bad first. A gate checks the calibration of the judge that produced its metric, not of every judge in the run.
- **Judge identity** (built for `judge:criteria`). A judge's identity includes its version and its model, and every result records it. Labels and calibration are kept per evaluator. A run judged by an older version of a platform judge than the current one is stale: a test-set run and a comparison name those judges in `staleJudges`, and the portal's run history marks the run. Runs whose judges differ in version are still not compared.
- **Labels outlive judge versions.** Calibration labels are human verdicts on cases. When a judge's identity changes, the platform has the new identity score the labelled cases again, while their text is kept, and computes its kappa from those pairs. A new identity takes over only the labels of the same judge: for a Langfuse judge, the same tenant, connection and name, so its labels never come from another tenant. A Langfuse judge cannot be asked to score a case again, so its agreement uses the verdicts the earlier identities gave, and says how many of its labels they scored (ADR 0040).
- **Re-running the baseline.** When a judge changes, the last published version's eval run is run again with the new judge before a no-regression comparison.

## Claim support and gates that only report (built, 2026-12-01)

- **A test set turns evaluators on.** `spec.evaluators` lists evaluators beyond the default ones, `claim-support`, `cell-support`, `trajectory` and `research` today, each with an optional judge model. A service's eval run runs them; a test set without the list runs as before (tested by `runs neither claim support nor the trajectory checks on a test set that turns none on`).
- **Claim support.** `judge:claim-support` splits the answer into sentences, list items and table rows with the markers each carries, and asks one judge call per answer whether each is a claim and whether the excerpts its markers cite support it: supported, partly or not supported, and per marker whether that excerpt supports it. A claim without a marker that leads to an excerpt is uncited. It scores `judge.claim-support`, `judge.citation-precision` and `judge.claim-coverage`. The judge model is the one the test set names, else the tenant's judge model setting, from another family than the answer's models, metered for the tenant on its own meter.
- **Calibration.** `packages/eval/judges/claim-support-calibration.yaml` holds hand-labelled claims and excerpts, and `calibrateClaimJudge` pairs a judge's verdicts with them for `judgeAgreement`. The labels are an agent's, not yet a person's, and there are fewer than 30, so the judge stays advisory under the calibration rule above.
- **Trajectory.** `trajectory` scores whether the run searched before the answer started and the share of cited chunks the run read, from the run's own events.
- **Gates.** `kind: no-decrease` fails a candidate whose paired mean is below the baseline by more than `maxRegression`, even inside the confidence interval. `mode: report` keeps every result of a gate, with its reason, and never blocks. The built-in `claim-support-no-decrease` and `citation-precision-no-decrease` are both, so a service can list them before it has a run.

## Research checks and gates (built, 2026-12-05)

- **A research case names what it expects.** `expected.research` holds the case's scope (types, years, organisations), its gold documents, the tempting wrong documents with why each is wrong, and one to six key facts, each with a pattern. A document may list `copies`, the same report filed twice, and `inScope` when its own year is not known.
- **The research checks.** A test set turns on `research`, which calls no model. From the run's own events it scores `research.document-precision` (gold of the gold and tempting documents read), `research.document-recall`, `research.scope-adherence` (read documents of known scope inside it), `research.key-fact-recall` (facts a cited sentence or a cited table cell states) and `research.delivered` (the run ended with a result and an answer, without an error), with the run's kroner and seconds in the details of `research.delivered`. A document the case does not name is neither right nor wrong and is counted as unjudged.
- **Gates.** `research-document-precision` (at least 0.85), `research-scope-adherence` (1), `research-cell-support` (at least 0.9), `research-delivered` (1), and `research-document-recall` and `research-key-fact-recall` (no decrease). Citation precision uses the existing `citation-precision-no-decrease`. The test set `ka-research` holds 20 draft research questions on Kudos for review.

## Runs that count for the same answers (built, 2026-12-05)

- **The gate is never skipped.** Every publish of a service with gates goes through `publishGate`, with today's gates, thresholds and mandatory platform gates.
- **Earlier runs on the same answers count.** The answers of a version are `answerSubject`: the spec without `exposure`, `availableTo`, `visibility`, `triggers`, `batch`, `audience`, `evaluation`, `interface` (except Chat's research technique and preset, ADR 0091) and `riskConfirmation`, plus its prompt files. When the candidate has no passing run, the gate is tried again with the runs of each published version that has the same answers, newest first. A channel change, or a restore of a version whose answers pass today's gates, then publishes without a new run.
- **Only runs of the whole test set count.** A run of marked cases, of one split or of one variant does not.
- **Runs from before answers were abandoned do not count.** Answers are abandoned when an environment is rolled back from a version with them, promoted to a lower version than one with them, or when a later publish goes back to older answers. Abandonment is keyed by the answers, not the spec, so it covers every version with those answers. A run counts only when it started after the answers were last abandoned, for the candidate and for every earlier version tried, so an exact restore of a rolled-back version needs a new run.
- **The skip is audited by the publish itself.** Whatever route publishes, the publish writes `platform.service.publish.earlier-run` to the audit log with the version matched, the run ids and the gate results. If that write fails after the version is stored, the publish still succeeds and the failure is logged, so a retry cannot publish the version twice.
- **A run records the answers it ran on.** A service test run stores `answerSubject` of its spec and files in `tested.answers`; the run's subject key stays `definitionSubject`, so existing runs keep counting where they did. A run that recorded answers counts only for a candidate with the same answers. When the candidate has prompt files, a run without recorded answers (an older run, or one started with an explicit subject) does not count, so a change of the prompt files alone needs a new run.
- **Not serialised with environment changes.** A rollback can land between the gate check and storing the version. The only lock is the in-process environment write queue, which is global and not reentrant, and the block environment change already publishes inside it, so wrapping publish in it would deadlock. A per-service lock or transaction is a follow-up.
- **The draft check uses the draft's files**, so the portal's check and the publish compare the same thing.
- Tests: `needs a quality run for a channel change when the answers in use never passed today’s gates`, `publishes a channel change without a new run when the same answers passed today’s gates, and audits the skip with the matched version and runs whatever route publishes it`, `needs a quality run to restore a version that never passed today’s gates`, `needs a quality run to restore exactly a version that was rolled back, but not one that passed and stayed` and `needs a quality run to publish again the answers of a version a later publish went back from`, `needs a quality run to restore exactly a version whose answers a later version was rolled back from, though that later version passed on the earlier run`, `needs a quality run to publish again the answers of a version an environment was promoted back from`, `keeps a publish that skipped the quality run when its audit cannot be written, so a retry cannot publish it twice` and, for a service with prompt files, `needs a quality run when only the prompt files change`, `publishes a channel change without a new run when a run recorded the same answers and files` and `needs a quality run when the runs did not record which files they ran on` (`apps/api/src/integration.test.ts`); `versions whose earlier runs no longer count` (`apps/api/src/definition-subject.test.ts`); `counts neither a run of one split nor a run of one variant, only a run of the whole test set` (`packages/eval/src/report-gates.test.ts`).
- **Not covered:** `answerSubject` hashes the service's own spec and files, with references as written. A pinned flow or skill (`id@version`) is exact. Not part of it: a model id that an alias or the gateway maps to another deployment, the content of a dataset, an unpinned tool or block, a shared skill changed under the same version, and tenant-level settings and rules a service reads at run time (tenant setting overrides, tenant guardrail rules referenced by id, and the tenant's default and judge models). A run on the same answers can therefore be older than what it ran on. Engine switches change a dataset, not a service version, so they do not abandon a version.

## Why

headless-rag's golden sets, judge and findings are the most valuable thing it has, and its worst measurement errors came from silent fallbacks and comparing runs taken on different code or models.

Feedback is anonymous. A run's events name who started it, so a rating on the run would tie it to the person who asked, for anyone who can read the run. Kept apart, a rating says only how the service did.

The rules accepted with ADR 0040 follow from the same lesson. Calibration has to cover every judge that can block, not only metrics whose name starts with `judge.`, and two agreeing labels are not evidence. A second runner without judges or provenance cannot feed gates or calibration.

Components change more often than services are published, and a service's test set is too small to show a few points lost in text extraction or retrieval. A reference built from a side's output would grade that side against itself. "No significant difference" on a small sample is not evidence that a candidate is as good, so the margin and the whole-interval rule make that evidence explicit.

## Consequences

- The parity gate, publishing gates and the improvement loop share one mechanism.
- A judge cannot block a publish until it has been calibrated against human ratings.
- The harness fails loudly when anything it needs is missing.
- With the rules accepted with ADR 0040, the portal's run history shows scores and confidence intervals, not only pass or fail.
- The calibration rule accepted with ADR 0040 also governs skill publishing (ADR 0024).
- `benchmarks/README.md` sets the shape of a benchmark folder and its report. Each report rebuilds byte for byte from its committed verdicts and reference, and checks its own instrument with an A/A run and a known loss.
- Partly built: one benchmark follows the shape so far, and the rule on citing a result is checked in review, not by code. Tests: `refuses_to_compare_records_with_different_references` and `not_worse_needs_the_whole_interval_above_minus_margin` (`benchmarks/benchlib`), `no_reference_test_is_derived_from_a_side_output` (`benchmarks/ingestion/opb`).
- Not built yet from the amendment: calibration for every model-based judge (kappa over at least 30 labels, plug-ins too), labels that outlive judge versions for the platform's own judges (a Langfuse judge's new version takes over its accepted labels, ADR 0040), and re-running the baseline when a judge changes.
