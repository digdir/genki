# Demos

Brief for a demo maker and a demo library in the console. It is a proposal and can be reworked. Draw with the console shell, Designsystemet components and the existing tone. All UI text in bokmål, with no em-dashes.

## The problem

- People who present Genki, such as sellers and the platform team, show it live or with screenshots. A live demo breaks when the test environment is slow or a screen has changed, and screenshots go stale after a release.
- There is no shared place to find a demo of a given feature, so each person builds their own.
- A good narrated video takes hours by hand. The spike in `scripts/demo.ts` shows that a short YAML file can produce one in about a minute: agent-browser clicks through genki-test, Azure AI Speech reads the narration, and ffmpeg joins video, voice and subtitles.

The goal is a library of short narrated demos that people can play or download when they are out selling, and that never shows an old version of Genki.

## Built in, with the writer as a service

The demo maker is a built-in console feature, not a service in the portal catalogue.

- Its users are the platform team and the people who present Genki, not an organisation's end users.
- It drives Genki's own screens with a browser, a voice and ffmpeg. A service gets models, datasets and tools, and a browser recorder is none of these.
- The AI part follows the builder assistant (ADR 0020): a service definition owned by the platform tenant (`demo-writer`), run through the kernel on the model its definition grants, with a token budget, an audit trail and its own test set. It only proposes a demo; a person edits and records it.

The demo itself is a YAML file that can be read and changed through the API, so the console screens are a simple layer on top, and a demo can be written by hand or by a coding agent.

## Words

| Norwegian UI  | English      | Meaning                                                         |
| ------------- | ------------ | --------------------------------------------------------------- |
| Demo          | demo         | A YAML file: title, voice, start page and steps                 |
| Steg          | step         | One line of narration and the clicks shown while it is read     |
| Opptak        | recording    | One run of a demo: video, voice and subtitles, for one version  |
| Demobibliotek | demo library | The recordings people can play, download and share              |
| Utdatert      | out of date  | The latest recording is older than the running version of Genki |
| Feilet        | failed       | A step could not be carried out, usually a changed screen       |

## How it works

1. **Write.** Describe what to show in a chat («Vis hvordan en kommune setter opp en tjeneste med Altinn-innlogging»). `demo-writer` reads the docs, the design briefs and the screens' link names, and proposes a demo. Edit it as a form or as YAML.
2. **Try.** Record one step or the whole demo. The voice is cached per voice and line, so trying again costs only the changed lines.
3. **Publish.** The demo enters the library with its first recording.
4. **Keep current.** After each release to genki-test every published demo is recorded again. A demo whose step fails is marked «Feilet» with the step and a screenshot, and the library keeps showing the last good recording, marked «Utdatert».

## Screens

### Console, Plattform → Demoer

1. **Demobibliotek.** Cards with title, length, the Genki version recorded, the date, and a still. Filter by area (Portal, Konsoll) and audience (kommune, statlig virksomhet, intern). Each card: «Spill av», «Last ned» (mp4 with subtitles), «Kopier lenke». States: Klar, Utdatert, Feilet.
2. **Demo, detail.** The video with the subtitles beside it as a clickable step list, the recording history, who published it and when, and «Ta opp på nytt».
3. **Ny demo.** The chat with `demo-writer` on the left and the proposed steps on the right, each with its narration, its clicks and «Prøv dette steget». «Vis YAML» toggles the raw file.
4. **Opptak pågår.** Progress per step, the current screenshot, and a cancel button. Long work runs as a job, never in the request.
5. **Feilet opptak.** The failed step, what the recorder looked for, a screenshot of what it found, and «Rediger steget».
6. **Innstillinger for demoer.** Default voice and a sample to listen to, viewport, the test organisation and login used for recording, and how long recordings are kept.

States to show: an empty library, a demo being recorded, a demo marked «Utdatert», a demo marked «Feilet», and a library filtered to one audience.

## Recording

- **Where it runs.** First as a GitHub workflow in this repository, run by hand from main against genki-test, with the demos in `demos/`. Later as a durable job (ADR 0041) behind the console screens. Worker jobs are Kent's area; agree the job with him before building it.
- **Who it logs in as.** A demo organisation of its own in genki-test with made-up services and data, never a real organisation's. Under the genki-test lockdown (ADR 0033) a TestID login can only read, so a demo that shows a change needs a recording identity with write rights in that one organisation.
- **The voice.** From a provider: Azure AI Speech (`nb-NO-PernilleNeural` by default) or the model voice `cedar` on Azure OpenAI, called with an Entra token and no stored key. In the platform it is called as a provider API through a descriptor (ADR 0049), like any other. A local engine (VoiceStudio) is being compared by ear before anything is chosen.
- **What is stored.** The YAML, each recording's mp4 and srt, the Genki version and the commit. No personal data: the demo organisation has none, and the recording identity is a test user.

## Phase 1 as built

- `.github/workflows/demos.yml` runs by hand from main, with **Run workflow** on the Actions tab (one demo or all). It does not run after a deploy: genki-test is deployed too often for that to be worth the voice and the minutes.
- The `voice` job reads the lines aloud in the `smoke-review` environment with the review identity (`AZURE_REVIEW_*`), and keeps the clips in a cache keyed by the demo files. It is skipped when `SPEECH_RESOURCE` is not set, and the demos are then recorded with subtitles only. To turn it on, set `SPEECH_RESOURCE` and `SPEECH_RESOURCE_GROUP` (and `SPEECH_SUBSCRIPTION` if it is not the review subscription) in `smoke-review`, and give the review identity _Cognitive Services Speech User_ on that resource.
- The `record` job signs in with the smoke test's key (`SMOKE_API_KEY` in `genki-test`) and has no Azure identity. It keeps each demo's mp4, srt and any `failed-step-<n>.png` as the `demos` artifact for 30 days.
- The demos run in the smoke test's own organisation, not a demo organisation. They pass by screens that can show who made a key or a version, so check a recording before it leaves Digdir.
- `test-set` needs at least one earlier run of the smoke service's test set, and `playground` asks the smoke service one question on every run, about 0.2 kr on its cheapest model. No other demo calls a model: `playground-compare` fills in the question but does not send it.
- The console's audit log is not recorded: the smoke key may read only the operator screens in the test runner's view, and the audit log is not one of them. `console-models` points at it instead.
- A failed demo names its step and leaves `failed-step-<n>.png` in the artifact. A start page that never shows `ready` fails as step 0.

## Phase 2 as built

- The `record` job hands each recording to the library when `DEMO_RECORDER_KEY` (a secret in `genki-test`) and `SMOKE_API_URL` are set: it starts a recording, uploads a screenshot after each step (`step-<n>.png`, which the console shows as progress), the video, its subtitles, a still (`poster.jpg`) and a sample of the voice (`sample.mp3`), and finishes it as recorded or failed with the step, the command as JSON and the error. The API needs `DEMO_RECORDER_KEY_SHA256`.
- The console has every screen above: the library of films with a recording in progress, the studio (script, film, timeline, «Egenskaper» and «Regissør», with «Ta opp på nytt» and «Lag utgave N» after an approved cost), «Stemme og lyd», the editor («Ny demo» and «Rediger») with «Prøv dette steget» and «Vis YAML», «Opptak pågår» with progress per step, the latest screenshot and cancel, «Feilet opptak» with the step, what the recorder looked for and what it found, and «Innstillinger for demoer».
- In the studio a scene's template (Tittel, Skjerm, Tavle, Kode, Avslutning), its texts and the page a line opens are edited and saved with the script; chapter cards show on the timeline in the film look, and the menu folds to its icons. «Stemme og lyd» saves the music bed, and the editor the colours the demo is recorded in. A new demo, and a demo without a film, opens on «Regissør», where the demo writer turns a description into steps through the model gate, shown as changes to the current steps with «Godta» and «Forkast» (by rules, with a line saying so, when no model is set up); «Skriv om stegene» does the same for a demo with a film. A line whose text changed since the film is marked «Endret siden opptaket», and «Ta opp dette steget» records only that step again into a new edition. Each voice has «Lytt» once it has a sample, or «Ingen prøve ennå» with «Lag prøve», which asks for an approved cost for a model or ElevenLabs voice. Still waiting for an API: listening to a take, picking a take, editing spoken text, the board's columns outside the YAML, camera targets, transitions and holds per scene, hiding a chapter card, the duck level and a second bed, the pronunciation table, and the recording's log, time left, cost breakdown and stages after the voice.
- «Ta opp på nytt» and «Prøv dette steget» need a recorder. In genki-test the `demo-recorder` workflow is it: every five minutes it asks the API for queued recordings with the recorder key, voices their lines in `smoke-review` and records them one at a time in `genki-test`, so a recording starts within about five minutes once the recorder is free, and the console says so in «Venter på opptakeren». It needs `DEMO_RECORDER_KEY` (secret in `genki-test`) and `DEMO_RECORDER_KEY_SHA256` (variable in `test`), which are not set yet. Where no recorder is wired, the API answers `503 recorder-not-set-up`, and the console shows the workflow instead of the buttons.
- The voice is picked from a list of voices by provider (`demoVoices` and `demoVoiceProviders` in `@genai/contracts`): Azure Speech's bokmål, British and American voices, the model voice `cedar` and the ElevenLabs voice `elevenlabs-film`, which need an approved cost, and «Uten stemme». The demo language follows the voice. A demo file may still name any other voice, and the console then shows its id.

## Films like the walkthrough

The four-minute Genki walkthrough is the demo `genki-walkthrough`, so a product film is kept up to date like any other demo. What the recorder does for it:

- Voices from ElevenLabs, with respellings per provider kept apart from the captions, each line read up to four times, heard back and scored, and the score of each line kept on the recording.
- A generated music bed, ducked under the voice, mixed to about -15 LUFS for the voice and -37 LUFS for the music, with the measured loudness on the recording.
- Screens from a genki on example data, with retired and internal words hidden and an «Eksempeldata» tag.

Recorded locally with a placeholder voice, the demo has the film's 33 lines in the same order, and the mix measures -15 LUFS voice and -37 LUFS music, as the film does. It also has:

- The film's look: drawn title, board, code and closing scenes, full-screen chapter cards, and the app in a light browser frame on the light brand background with the scene title, the section label and the mascot, in the light colour scheme. Each line can name its screen (`page`) and region (`focus`), so the clicks on the way are cut, as the film cuts them. The colours are Digdir's theme tokens and the logo is Genki's own; the film's partner mark and its burgundy are not used.

In 18 frames compared with the film, one per scene, each pair has the same template, layout and screen.

Not yet like the walkthrough:

- Pace. The demo lasts 213 s against the film's 235 s, and its close starts 17 s before the film's; the film holds longer between lines.
- Shots inside the frame. The film pushes in on the Formål field in Oppsett and rings the Verktøy card in Katalogen; the demo shows those screens whole, and it pushes in closer on the overview than the film does.
- Prøveområdet shows the chat preview, where the film shows the form with its answer and sources.
- The second hook draws a title and subtitle, without the film's five organisations building the same thing.
- The mascot does not move its mouth with the voice, and the code excerpt is shorter than the film's.
- The language check by Whisper and brand kits.

## Add a demo

1. Copy a file in `demos/` and give it a short English file name, such as `service-from-template.yaml`. The title and every line are in bokmål, with no em-dashes.
2. Write one step per thing you show: one or two sentences in `say`, and the clicks in `do`. Find elements by role and their Norwegian name, as in `[find, role, button, click, --name, Endre oppsett]`; the names are in `apps/*/src/i18n/nb`. After a click that loads a screen, add `[wait, --text, <a text on that screen>, --timeout, '30000']`.
3. Show, but do not finish, anything that writes: no publish, no key, no test set run. The recording key can only change `smoke-*` services.
4. Keep it to one or two minutes. `node scripts/demo.ts check` estimates the length, and `scripts/demo.test.ts` fails a demo outside that range.
5. Record it locally against genki-test with `node scripts/demo.ts record --only <name>`, or run the `demos` workflow by hand with its name, and watch the video before you open a pull request.

## Open questions

- **Who sees the library.** The console is for operators. Proposed: a read-only role that sees only Demoer, given to sellers, rather than a separate site.
- **Organisations' own demos.** Should an organisation later make demos of its own services in the portal? If so, it needs the tenant boundary and rights, and is a separate step.
- **Sharing outside Digdir.** A link opens only with a Digdir login. A downloaded mp4 can be shared freely, so the demo organisation must contain nothing that cannot be shown.
- **Languages.** Bokmål and English, like the rest of the platform, with one voice per language.

## Phases

1. **The recorder in the repository.** `scripts/demo.ts`, `demos/*.yaml`, a workflow that records by hand and keeps the mp4s as artifacts. Make three or four real demos with the sellers to learn what a good one looks like.
2. **The library.** Screens 1, 2 and 6, reading the recordings the workflow produced.
3. **The writer.** `demo-writer` as a platform-tenant service with its test set, and screens 3 to 5, with recording as a job.

## Example data

Made up, no real people.

- Demo organisation «Eksempel kommune» in genki-test, with the services «Byggesak-veileder» and «Klarspråk for saksbehandlere».
- Demos: «Rundtur i portalen» (39 s, Portal, intern, Klar), «Sett opp en tjeneste med Altinn-innlogging» (2 min 10 s, Portal, kommune, Utdatert), «Følg en kjøring i sporingen» (1 min 25 s, Konsoll, intern, Feilet at step 4 «Åpne kjøringen»).

## Delivery

One mock per screen in `mocks/` next to this brief, drawn as a Design artifact in Claude and exported here.
