# 0078 One verifier at the end of an agent run, per claim, with an abstain policy

Status: accepted, 2026-12-06 (built behind `verification: final`; the cascade stays the default). Proposed 2026-12-01

Left: the cascade itself is not removed or changed. No service uses `final` yet: it is chosen per service or variant after a golden-set run. The hosted assistant's `missing` step frame (component page «Fremgangsmåte») does not read the verifier's gaps yet.

## Context

The `agent-loop` strategy judges every round with a cascade: a read check, a shadow aggregate, a sufficiency gate, a grounding gate and response validation. On long research questions the read check says "still missing" nearly every round, so runs reach 11 to 17 rounds, and none of the judges checks the finished answer claim by claim: an answer can carry `[N]` markers that point to excerpts that do not state what the sentence says. A service whose promise is answers grounded in the documents it publishes needs every claim the reader sees to rest on an excerpt that was read.

## Decision

- **A service or variant chooses how its answer is checked,** with `spec.strategy.config.verification` in `agent-loop`: `cascade` (the default, unchanged) or `final`.
- **With `final`, no judge runs during the loop.** The read check, the shadow aggregate, the sufficiency gate, the grounding gate and response validation do not run, and no gate hint reaches the model. The loop ends on its own: when the model answers without a tool call, when `generate_response` writes an answer, or when rounds or time run out, as before. The no-tool-call retry and its small-talk check, the read-before-answer nudge and the citation passes after the loop are unchanged.
- **One verifier check at the end,** after the citation passes and before the sources are published. It goes through the model gate on `spec.model.roles.verifier` (a new optional role; without it the judge role, without that the primary model), with structured output (`jsonSchema`, name `answer_verdict`).
  - The answer is split into numbered segments: sentences with the `[N]` markers that follow them (also after a space), a table row whole; headings, blank lines and code blocks are not claims unless they carry a marker (`packages/strategy-agent-loop/src/verifier.ts`).
  - The verifier gets the question, the segments and only what the run read: the read excerpts and attachments, the text of sources an extra tool returned, and the results of `source_facts`, `service_facts` and extra tools that succeeded, each as untrusted data with a short id (`S1`, `S2`, ...) and the markers that point to it, each source cut at 8,000 characters and all of them at 60,000. A source cut away is not there to back a claim.
  - It returns segment ids only, never their text: the supported claims, each with the ids of at most three sources that state it, the unsupported claims, and the segments that are no claims; and the gaps, the parts of the question the sources do not answer and the topics of unsupported claims. A segment also listed as unsupported counts as unsupported.
  - An answer of more than 80 segments is checked in batches of 80, in parallel, each with all the sources.
- **The platform, not the verifier, decides what is supported.** A claim stands only when the verifier names at least one source id the run actually read, and, when the segment has `[N]` markers, one of them points to such a source (the same excerpt with `citeBy: excerpt`, the same document with `citeBy: document`). A segment the verifier leaves out counts as an unsupported claim, and a segment with a marker is a claim whatever the verifier says. Unsupported claims are removed from the answer; markers are then renumbered and sources published from what is left. With `citeBy: excerpt`, an answer that reaches the check with no marker that leads to an excerpt gets one from the verdict: each supported claim is cited with the read excerpts the verifier named, numbered as `read_chunks` showed them, so support lost in formatting does not make `citations@1` hold back a supported answer. The verifier notice then carries `marked`, the number of claims cited this way.
- **Three outcomes.**
  - `answer`: every claim stands and there are no gaps. The answer is unchanged.
  - `partial`: a claim was removed or there are gaps. The reader sees the answer that is left, then «Kildene dekker ikke alt du spør om. Dette mangler:» with the gaps as a list (at most five, 200 characters each, with any `[N]` taken out so a gap never cites), and how many claims were removed.
  - `not-covered`: no claim stands. The answer becomes the service's `noAnswerText`, or «Kildene dekker ikke dette spørsmålet, så jeg kan ikke svare på det med kilder.», with no sources, no citations and `meta.noAnswer`. An answer that is already the service's no-answer text or the platform's fallback text is `not-covered` without a verifier call. A service that sets `declineNote` (`searched` with `{queries}`, `closest` with `{documents}`) gets it after its no-answer text: up to three searches and up to three titles of the documents read, or of the best hits when nothing was read. With `readBeforeDecline` an agent that declines before reading anything, while hits are left to read, is asked once or twice to read the best hits first. Both are off unless a service or preset sets them.
  - A verifier that fails or returns no valid verdict for every batch is `partial` with «Svaret kunne ikke kontrolleres mot kildene. Les kildene selv før du bruker det.» and `degraded` in the event; a cancelled run still stops.
  - When only some batches fail, their claims stay unchecked and in the answer, the outcome is at least `partial`, and the reader sees «30 av 34 påstander ble kontrollert mot kildene. Les kildene selv for resten.»
- **The abstain policy is per service.** `spec.strategy.config.abstain.partial` says what a partial answer becomes: `gaps` (the default, shown with what is missing) or `not-covered`. `not-covered` cannot be turned off: an answer with no supported claim is never shown. The words are in bokmål and English through `@genai/i18n` (`verifier-text.ts`), chosen by the question's language; a nynorsk question gets bokmål.
- **Run events.** The notice `{ stage: 'verifier', outcome, verdict, called, claims, checked, removed, gaps, degraded?, errors? }`, where `verdict` is the outcome before the policy, `claims` counts every claim, `checked` those a verdict covered and `errors` up to three distinct reasons a batch failed, such as a model the service is not granted. A changed answer is sent again after `answer-discarded` with reason `unsupported-claims` or `not-covered`; gaps added to an unchanged answer are sent as a plain delta. The run timeline shows the step «Kontrollerte svaret mot kildene» with the outcome, the claims, checked and removed counts and the gaps, the reasons a check failed for those who see the details, and one usage row per model call; claims it took out show as «Påstander tatt ut»; when a check was cut short it says «30 av 34 påstander kontrollert», and the evidence step gives `claims.total` beside `checked` and `supported`.

## Why

Per-round judges spend most of a long run deciding whether to keep reading, and still let an unsupported sentence through with a marker. One check of the finished answer, claim by claim, against what was read, is what the reader needs, and for an ordinary answer it costs one call. Letting the platform, not the model, decide that a marker points to the right source keeps a wrong citation from looking like support. Selective answering raises accuracy among the questions answered (Google's Sufficient Context work), and public-sector services prefer a partial answer with named gaps to a confident one.

We turned down replacing the cascade outright: no golden-set run has compared them yet, so `final` sits beside it. We turned down letting the verifier choose the outcome: a model that misses a claim would then pass it; the outcome follows from the claims instead. We turned down a policy that can hide `not-covered`: it would put unsupported text in front of the reader.

## Consequences

- A service switches with one line of config per service or variant, and back the same way.
- The verifier adds one model call per answer, on the role model the owner chooses; its cost goes into the cost model before a service turns it on.
- The segmenter splits at full stops, so an abbreviation can split a sentence in two; each half is judged on its own, which can remove more than needed but never keeps an unsupported claim.
- Not built: a golden-set comparison of `final` against the cascade, the `missing` step frame for the hosted assistant, and removing the cascade.

## Verified by

- No per-round judge, one verifier call: `packages/strategy-agent-loop/src/final-verifier.test.ts` "runs no per-round judge and calls the verifier once on its own role model"
- An unsupported claim is removed: `packages/strategy-agent-loop/src/final-verifier.test.ts` "removes an unsupported claim and names what is missing"
- No supported claim means not covered: `packages/strategy-agent-loop/src/final-verifier.test.ts` "answers not covered, with no sources or citations, when no claim is supported"
- A partial answer can become not covered: `packages/strategy-agent-loop/src/final-verifier.test.ts` "turns a partial answer into not covered when the service does not show partial answers"
- No usable verdict marks the answer unchecked: `packages/strategy-agent-loop/src/final-verifier.test.ts` "marks the answer as unchecked when the verifier gives no usable verdict"
