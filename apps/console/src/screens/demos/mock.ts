import {
  approvalUsd,
  demoBriefMaxChars,
  demoVoices,
  filmCostUsd,
  retakeCostUsd,
  secretPathIn,
  stepSoundProblem,
  voiceNeedsApproval,
  type DemoScene,
} from '@genai/contracts';
import type {
  Demo,
  DemoDraft,
  DemoRecording,
  DemoSettingsView,
  DemoSpec,
  DemoStep,
  DemoStoryboard,
  DemoVoiceSample,
  DirectorChange,
  DirectorMessage,
  DirectorProposal,
  LinePreview,
} from '../../api';
import { timelineOf } from './film';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status < 400 ? 'application/json' : 'application/problem+json' },
  });

const problem = (status: number, type: string, message: string, path = '') =>
  json({ type, title: message, status, errors: [{ path, message }] }, status);

const screenshot = (label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#eef2f6"/><rect x="0" y="0" width="1280" height="56" fill="#1e2b3c"/><rect x="40" y="96" width="420" height="32" rx="6" fill="#c7d2de"/><rect x="40" y="160" width="1200" height="400" rx="12" fill="#ffffff" stroke="#c7d2de"/><text x="640" y="380" font-family="sans-serif" font-size="32" text-anchor="middle" fill="#1e2b3c">${label}</text></svg>`;

const steps = (lines: string[]): DemoSpec['steps'] =>
  lines.map((say, i) => ({
    say,
    ...(i > 0
      ? {
          do: [
            ['find', 'role', 'link', 'click', '--name', say.split(' ')[0] ?? 'Neste'],
            ['wait', '--text', 'Klar', '--timeout', '30000'],
          ],
        }
      : {}),
  }));

const base = (id: string, spec: Partial<DemoSpec>, version = 1): Demo => ({
  id,
  version,
  updatedBy: 'operator:Kari Nordmann',
  updatedAt: '2026-11-10T09:00:00.000Z',
  title: '',
  description: '',
  audience: [],
  language: 'nb-NO',
  voice: 'nb-NO-PernilleNeural',
  viewport: [1280, 720],
  app: 'portal',
  path: '/',
  steps: [],
  ...spec,
});

const media = (names: string[]) =>
  names.map((name) => ({
    name,
    size: 1,
    contentType: name.endsWith('.mp4')
      ? 'video/mp4'
      : name.endsWith('.json')
        ? 'application/json'
        : name.endsWith('.srt')
          ? 'application/x-subrip'
          : name.endsWith('.mp3')
            ? 'audio/mpeg'
            : 'image/png',
  }));

const wordsOf = (say: string) =>
  say.split(' ').map((text, i) => ({ text, at: i * 0.4, seconds: 0.35 }));

const pages: Record<string, (string | undefined)[]> = {
  'genki-walkthrough': [
    undefined,
    'Oversikt',
    'Katalog',
    undefined,
    'Modeller',
    undefined,
    'Tjenester',
    'Tilgang',
    'Kvalitet',
    undefined,
  ],
};

const walkthroughScenes: (DemoScene | undefined)[] = [
  { template: 'title', logo: true, title: 'Generativ KI, trygt og sammen' },
  { template: 'screen', title: 'Oversikt' },
  { template: 'screen', title: 'Katalog', question: 'Hvor behandles dataene?' },
  undefined,
  { template: 'screen', title: 'Modeller' },
  undefined,
  { template: 'screen', title: 'Ny tjeneste' },
  { template: 'screen', title: 'Tilgang' },
  { template: 'screen', title: 'Kvalitet' },
  {
    template: 'board',
    title: 'Hvor langt vi har kommet',
    columns: [
      { title: 'Bygget', mark: 'done', items: ['Katalog', 'Modeller'] },
      { title: 'I test', mark: 'now', items: ['Tilgang'] },
      { title: 'Neste', mark: 'next', items: ['Kvalitet'] },
    ],
  },
];

const cameraOf = (demo: Demo) =>
  demo.id === 'genki-walkthrough'
    ? [
        {
          at: { step: 3, word: 3, text: 'tjeneste' },
          zoom: 1.4,
          why: 'Kolonnen Hvor data behandles',
        },
        { at: { step: 4, word: 0 }, zoom: 1, why: 'Tilbake til hele siden' },
        { at: { step: 5, word: 10, text: 'koster' }, zoom: 1.6, why: 'Prisen per modell' },
        { at: { step: 6, word: 3, text: 'Ansattporten' }, zoom: 1.3, why: 'Innloggingsvalget' },
        { at: { step: 8, word: 3, text: 'innlogging' }, zoom: 1.6, why: 'Fanen Tilgang' },
        { at: { step: 9, word: 7, text: 'testsettet' }, zoom: 1.4, why: 'Grafen for testsettet' },
        { at: { step: 10, word: 0 }, zoom: 1, why: 'Tilbake til hele siden' },
      ]
    : [
        { at: { step: 2, word: 0, text: 'Tjenester' }, zoom: 1.4, why: 'Listen over tjenester' },
        { at: { step: 3, word: 2 }, zoom: 1, why: 'Tilbake til hele siden' },
      ];

const filmOf = (demo: Demo) => {
  const titles = pages[demo.id];
  const events = {
    steps: demo.steps.map((step, i) => {
      const title = titles ? titles[i] : i > 0 ? step.say.split(' ')[0] : undefined;
      return {
        say: step.say,
        start: i * 10,
        ...(title ? { navigateAt: i * 10 + 0.5 } : {}),
        cue: i * 10 + 1,
        end: i * 10 + 9,
        voice: { seconds: 6 },
        words: wordsOf(step.say),
        ...(title ? { title } : {}),
        ...(step.chapter ? { chapter: step.chapter } : {}),
        ...(step.scene ? { scene: step.scene } : {}),
        ...(demo.id === 'genki-walkthrough' && i === demo.steps.length - 1
          ? { typing: [{ at: i * 10 + 3, seconds: 2 }] }
          : {}),
        moves: [],
        clicks: [],
        scrolls: [],
      };
    }),
  };
  const edl = {
    version: 1,
    fps: 60,
    captions: true,
    intro: { seconds: 3 },
    ...(demo.outro ? { outro: { seconds: 4 } } : {}),
    steps: demo.steps.map((_, i) => ({
      step: i + 1,
      showAction: false,
      enter: 'cut',
      lead: 0,
      tail: 0.5,
      cursor: 'auto',
    })),
    camera: cameraOf(demo),
    callouts: [],
    chapters: [],
  };
  return { events, edl };
};

const stamp = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

const captionsOf = (demo: Demo) => {
  const film = filmOf(demo);
  return timelineOf(film.edl as Parameters<typeof timelineOf>[0], film.events)
    .lines.map(
      (l, i) =>
        `${i + 1}\n${stamp(l.from)} --> ${stamp(l.to)}\n${demo.steps[l.step - 1]?.say ?? ''}\n`,
    )
    .join('\n');
};

const recording = (id: string, demo: Demo, over: Partial<DemoRecording>): DemoRecording => {
  const made: DemoRecording = {
    id,
    demo: demo.id,
    demoVersion: demo.version,
    genkiVersion: '0.44.0',
    status: 'recorded',
    steps: demo.steps.length,
    narrated: true,
    voice: demo.voice,
    startedAt: '2026-11-17T08:00:00.000Z',
    finishedAt: '2026-11-17T08:02:00.000Z',
    files: media(['demo.mp4', 'demo.srt', 'sample.mp3']),
    ...over,
  };
  return made;
};

export const exampleDemoData = () => {
  const tour = base('portal-tour', {
    title: 'Rundtur i portalen',
    description: 'De viktigste sidene i portalen på under ett minutt.',
    audience: ['internal'],
    path: '/#/',
    ready: 'Oversikt',
    steps: steps([
      'Portalen er der en virksomhet lager og følger tjenestene sine.',
      'Tjenester viser alt virksomheten har laget.',
      'Datasett er kunnskapen tjenestene svarer fra.',
      'Logg viser hvem som endret hva, og hvorfor.',
    ]),
  });
  const altinn = base('altinn-login', {
    title: 'Sett opp en tjeneste med Altinn-innlogging',
    description: 'For kommuner: fra mal til en tjeneste som bare egne ansatte når.',
    audience: ['municipality'],
    path: '/#/services',
    signedIn: true,
    ready: 'Tjenester',
    steps: steps([
      'Vi starter i Tjenester og velger Ny tjeneste.',
      'Malen Byggesak-veileder gir et godt utgangspunkt.',
      'Under Tilgang slår vi på innlogging med Altinn.',
      'Bare ansatte med rollen saksbehandler får bruke tjenesten.',
      'Vi prøver tjenesten før den publiseres.',
    ]),
  });
  const tracing = base('tracing', {
    title: 'Følg en kjøring i sporingen',
    description: 'Fra et spørsmål til hvert steg modellen tok.',
    audience: ['internal'],
    app: 'console',
    path: '/#/tracing',
    ready: 'Sporing',
    steps: steps([
      'Sporingen viser hver kjøring på plattformen.',
      'Vi filtrerer på tjenesten Klarspråk for saksbehandlere.',
      'Listen viser de siste kjøringene med tid og kostnad.',
      'Åpne kjøringen for å se stegene.',
      'Hvert steg viser hva modellen fikk og svarte.',
    ]),
  });
  const plain = base('klarsprak', {
    title: 'Klarspråk for saksbehandlere',
    description: 'Skriv om et vedtak til klart språk.',
    audience: ['state-agency', 'municipality'],
    path: '/#/playground',
    signedIn: true,
    ready: 'Endre oppsett',
    steps: steps([
      'Prøveområdet lar oss teste en tjeneste før den tas i bruk.',
      'Vi limer inn et vedtak med tung tekst.',
      'Tjenesten skriver det om etter Språkrådets råd.',
    ]),
  });
  const walkthrough = base(
    'genki-walkthrough',
    {
      title: 'Plattformen på fire minutter',
      description:
        'Produktfilmen: hva genki er, hvordan en tjeneste bygges, og hvordan den følges opp.',
      audience: ['internal'],
      voice: 'cedar',
      path: '/#/',
      ready: 'Oversikt',
      exampleData: true,
      music: 'pulse',
      intro: {
        title: 'Plattformen på fire minutter',
        subtitle: 'Generativ KI for offentlige virksomheter',
      },
      outro: { title: 'Les mer og prøv selv' },
      steps: [
        ['Åpning', 'Offentlige virksomheter vil bruke generativ KI, trygt og sammen.'],
        ['Åpning', 'Plattformen samler tjenester, modeller og data på ett sted.'],
        ['Plattformen i sin helhet', 'Katalogen viser hver tjeneste og hvor dataene behandles.'],
        ['Plattformen i sin helhet', 'Digdir drifter grunnmuren, virksomhetene lager tjenestene.'],
        [
          'Plattformen i sin helhet',
          'Under Modeller ser du hvilke modeller som er godkjent, og hva de koster.',
        ],
        [
          'Plattformen i sin helhet',
          'Innlogging skjer med Ansattporten, så bare egne ansatte slipper til.',
        ],
        ['Bygg en tjeneste', 'En ny tjeneste starter fra en mal.'],
        ['Bygg en tjeneste', 'Under Tilgang slår vi på innlogging for egne ansatte.'],
        [
          'Kvalitet og drift',
          'Kvalitet viser hvordan tjenesten svarer på testsettet, før og etter en endring.',
        ],
        ['Kvalitet og drift', 'Hver endring får en begrunnelse og havner i loggen.'],
      ].map(([chapter, say], i, all) => ({
        say: say ?? '',
        ...(chapter && chapter !== all[i - 1]?.[0] ? { chapter } : {}),
        ...(walkthroughScenes[i] ? { scene: walkthroughScenes[i] } : {}),
        ...(i === 6 ? { page: '/#/services/new' } : {}),
        ...(i === 3
          ? {
              spoken: {
                'azure-audio': 'Digg-dir drifter grunnmuren, virksomhetene lager tjenestene.',
              },
            }
          : {}),
      })),
    },
    3,
  );
  const stills = walkthrough.steps.map((_, i) => `step-${i + 1}.png`);
  const walkthroughFiles = media([
    'demo.mp4',
    'demo.srt',
    'capture.mp4',
    'events.json',
    'edl.json',
    'poster.jpg',
    ...stills,
  ]);
  const lines: DemoRecording['lines'] = walkthrough.steps.map((_, i) => ({
    step: i + 1,
    takes: i === 5 ? 3 : 1,
    score: i === 5 ? 2 : i === 7 ? 5 : 0,
    missing: i === 7 ? ['ansatte'] : [],
    extra: i === 5 ? ['porter'] : i === 7 ? ['de'] : [],
    keyTermsMissing: [],
    wordsPerSecond: i === 5 ? 2.8 : 2.6,
  }));
  const failed = recording('r-tracing-2', tracing, {
    status: 'failed',
    startedAt: '2026-11-17T07:00:00.000Z',
    finishedAt: '2026-11-17T07:01:00.000Z',
    files: media(['step-1.png', 'step-2.png', 'step-3.png', 'failed-step-4.png']),
    failure: {
      step: 4,
      command: '["find","role","link","click","--name","Åpne kjøringen"]',
      message: 'Element not found: role link with name «Åpne kjøringen»',
    },
  });
  delete failed.seconds;
  const running = recording('r-klarsprak-1', plain, {
    status: 'running',
    costCapUsd: 5,
    costUsd: 0.9,
    startedAt: '2026-11-18T09:00:00.000Z',
    requestedBy: 'operator:Lise Dahl',
    files: media(['step-1.png']),
  });
  delete running.seconds;
  delete running.finishedAt;
  const recordings: DemoRecording[] = [
    recording('r-walk-1', walkthrough, {
      demoVersion: 2,
      seconds: 107,
      costCapUsd: 25,
      costUsd: 5.95,
      startedAt: '2026-11-21T09:00:00.000Z',
      finishedAt: '2026-11-21T09:09:00.000Z',
      files: walkthroughFiles,
    }),
    recording('r-walk-2', walkthrough, {
      seconds: 107,
      costCapUsd: 25,
      costUsd: 6.4,
      startedAt: '2026-11-24T09:00:00.000Z',
      finishedAt: '2026-11-24T09:04:00.000Z',
      editOf: 'r-walk-1',
      instruction: 'Gjør zoomen på Modeller roligere',
      files: walkthroughFiles,
      lines,
      sound: { voice: -15.2, music: -36.8, mix: -15.3, peak: -1.4 },
    }),
    recording('r-tour-1', tour, {
      seconds: 39,
      costCapUsd: 4,
      costUsd: 1.27,
      lines: [
        { step: 1, takes: 1, score: 0, missing: [], extra: [], keyTermsMissing: [] },
        {
          step: 2,
          takes: 4,
          score: 3,
          missing: ['datasett'],
          extra: ['data'],
          keyTermsMissing: [],
          wordsPerSecond: 3.4,
        },
      ],
      sound: { voice: -15.1, music: -37, mix: -15.3, peak: -1.6 },
      finishedAt: '2026-11-17T08:01:00.000Z',
      files: media([
        'demo.mp4',
        'demo.srt',
        'sample.mp3',
        'capture.mp4',
        'events.json',
        'edl.json',
      ]),
    }),
    recording('r-altinn-1', altinn, {
      genkiVersion: '0.41.3',
      seconds: 130,
      startedAt: '2026-11-02T10:00:00.000Z',
      finishedAt: '2026-11-02T10:03:00.000Z',
    }),
    recording('r-tracing-1', tracing, {
      seconds: 85,
      startedAt: '2026-11-10T07:00:00.000Z',
      finishedAt: '2026-11-10T07:02:00.000Z',
    }),
    failed,
    running,
  ];
  return { demos: [tour, altinn, tracing, plain, walkthrough], recordings };
};

const defaultSettings: DemoSettingsView = {
  voice: 'nb-NO-PernilleNeural',
  viewport: [1280, 720],
  tenant: '310000001',
  login: 'Demo-opptaker, testbruker i Eksempel kommune',
  retentionDays: 90,
  writerDailyTokens: 100_000,
  version: 1,
  updatedBy: 'operator:Lise Dahl',
  updatedAt: '2026-11-12T09:00:00.000Z',
  recorder: 'job',
  sample: { recording: 'r-tour-1', file: 'sample.mp3' },
};

const ideaScenes = [
  ['Tjenesten', 'I portalen finner kommunen tjenesten Klarspråk for saksbehandlere.'],
  ['Oppsett', 'Oppsettet sier hva tjenesten skal gjøre, og hvem den er for.'],
  ['Prøv den', 'Vi limer inn et vedtak og ber om en enklere versjon.'],
  ['Svaret', 'Svaret kommer på vanlig bokmål, og innholdet er det samme.'],
  ['Loggen', 'Loggen viser hver kjøring, med tid og kostnad.'],
  ['Kvalitet', 'Kvalitet viser hvordan tjenesten svarer på testsettet.'],
  ['Tilgang', 'Under Tilgang bestemmer kommunen hvem som får bruke tjenesten.'],
  ['Kostnad', 'Oversikten viser hva tjenesten koster per måned.'],
  ['Modeller', 'Modellene er godkjent av Digdir, og dataene blir i Norge.'],
  ['Endringer', 'Hver endring får en begrunnelse og havner i loggen.'],
] as const;

const without = <T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key as K))) as Omit<
    T,
    K
  >;

const tagOf = (step: DemoStep) => {
  const rest = without(step, 'id', 'version');
  let hash = 5381;
  for (const c of JSON.stringify(rest)) hash = ((hash * 33) ^ c.charCodeAt(0)) >>> 0;
  return `"${hash.toString(16)}"`;
};

const withSceneIds = (demo: Demo): Demo => {
  const taken = new Set<string>();
  return {
    ...demo,
    steps: demo.steps.map((s, i) => {
      let id = s.id && !taken.has(s.id) ? s.id : `s${i + 1}`;
      while (taken.has(id)) id = `${id}-${i + 1}`;
      taken.add(id);
      const rest = without(s, 'version');
      return { ...rest, id, version: tagOf(rest) };
    }),
  };
};

const sceneTagsOf = (demo: Demo) =>
  Object.fromEntries(demo.steps.map((s) => [s.id ?? '', s.version ?? tagOf(s)]));

const shorter = (say: string) => {
  const head = say.split(/, | og /)[0] ?? say;
  if (head !== say) return `${head.replace(/[.]$/, '')}.`;
  const words = say.split(/\s+/);
  return words.length <= 5
    ? say
    : `${words
        .slice(0, Math.max(5, Math.ceil(words.length * 0.6)))
        .join(' ')
        .replace(/[,.]$/, '')}.`;
};

const rewrite = (say: string, message: string) => {
  if (/formell/i.test(message))
    return say.replace(/^Vi /, 'Vi skal nå ').replace(/^Her /, 'I denne delen ');
  if (/enkl/i.test(message)) return say.replace(/, og /g, '. ').replace(/ hvilke /g, ' hva ');
  return shorter(say);
};

const directorReplyOf = (demo: Demo, message: string, at: number | undefined) => {
  if (/musikk|kamera|zoom/i.test(message))
    return { text: 'Det gjelder neste opptak. Replikkene er de samme.', changes: [] };
  if (/ta opp|klar/i.test(message))
    return { text: 'Scenene er klare. Ta opp når du vil.', changes: [], record: true };
  const n = at ?? (/avslutning|slutt/i.test(message) ? demo.steps.length - 1 : 0);
  const step = demo.steps[n];
  if (!step) return { text: 'Jeg fant ingen scene å endre.', changes: [] };
  const after = rewrite(step.say, message);
  if (after === step.say) return { text: `Scene ${n + 1} er allerede kort.`, changes: [] };
  const changes: Omit<DirectorChange, 'id'>[] = [
    { sceneId: step.id ?? `s${n + 1}`, field: 'say', before: step.say, after },
  ];
  return { text: `Endret scene ${n + 1}. Lytt, og rett gjerne videre i kortet.`, changes };
};

const isOpen = (r: DemoRecording) => r.status === 'queued' || r.status === 'running';

export const demosMock = (
  data = exampleDemoData(),
  actorOf: string | (() => string) = 'operator:Lise Dahl',
  now = () => new Date(),
  recorder: DemoSettingsView['recorder'] = 'job',
  drafter: DemoDraft['drafter'] = 'model',
) => {
  const actor = () => (typeof actorOf === 'function' ? actorOf() : actorOf);
  let demos = data.demos.map(withSceneIds);
  let recordings = data.recordings;
  const versions = new Map<string, Demo[]>(demos.map((d) => [d.id, [d]]));
  const approvals = new Map<string, number>(demos.map((d) => [d.id, d.version]));
  const threads = new Map<string, DirectorMessage[]>();
  const undone = new Set<string>();
  const previews = new Map<string, LinePreview & { polls: number }>();
  let runs = 0;
  const store = (next: Demo) => {
    demos = demos.map((d) => (d.id === next.id ? next : d));
    versions.set(next.id, [...(versions.get(next.id) ?? []), next]);
    return next;
  };
  const withSays = (demo: Demo, says: Map<number, string>) =>
    store({
      ...demo,
      version: demo.version + 1,
      updatedBy: actor(),
      updatedAt: now().toISOString(),
      steps: demo.steps.map((s, i) => {
        const say = says.get(i);
        return say === undefined ? s : { ...s, say, version: tagOf({ ...s, say }) };
      }),
    });
  const atVersion = (demo: Demo, version: number) =>
    versions.get(demo.id)?.find((d) => d.version === version) ?? demo;
  const contentOf = (d: Demo) =>
    JSON.stringify([
      d.title,
      d.app,
      d.path,
      d.scrub,
      d.exampleData,
      d.claims,
      d.intro,
      d.outro,
      d.steps.map((s) => [s.say, s.spoken, s.chapter, s.page, s.focus, s.scene]),
    ]);
  const storyboardOf = (demo: Demo): DemoStoryboard => {
    const approved = approvals.get(demo.id) ?? 0;
    const history = versions.get(demo.id) ?? [];
    const since = history.filter((v) => v.version > approved);
    const approvedDemo = history.find((v) => v.version === approved);
    return {
      approved: approvedDemo !== undefined && contentOf(approvedDemo) === contentOf(demo),
      ownDraft:
        history.at(-1)?.updatedBy === actor() && since.every((v) => v.updatedBy === actor()),
      ...(approved ? { approvedVersion: approved } : {}),
    };
  };
  const samples = new Map<string, DemoVoiceSample['status']>([['nb-NO-PernilleNeural', 'ready']]);
  const sampleOf = (voice: string): DemoVoiceSample => ({
    voice,
    status: samples.get(voice) ?? 'none',
    needsApproval: voiceNeedsApproval(voice),
  });
  const changedSteps = (r: DemoRecording, now: Demo) => {
    const then = versions.get(now.id)?.find((d) => d.version === r.demoVersion);
    return then ? now.steps.flatMap((s, i) => (s.say === then.steps[i]?.say ? [] : [i + 1])) : [];
  };
  let settings = { ...structuredClone(defaultSettings), recorder };
  const genkiVersion = '0.44.0';
  const newestFirst = (a: DemoRecording, b: DemoRecording) =>
    b.startedAt.localeCompare(a.startedAt);
  const own = (id: string) => recordings.filter((r) => r.demo === id).sort(newestFirst);
  const replace = (next: DemoRecording) =>
    (recordings = recordings.map((r) => (r.id === next.id ? next : r)));
  const advance = (r: DemoRecording) => {
    if (r.status === 'queued') return replace({ ...r, status: 'running' });
    if (r.status !== 'running') return;
    const done = r.files.filter((f) => /^step-\d+\.png$/.test(f.name)).length;
    if (done < r.steps)
      return replace({ ...r, files: [...r.files, ...media([`step-${done + 1}.png`])] });
    replace({
      ...r,
      status: 'recorded',
      finishedAt: now().toISOString(),
      seconds: r.steps * 9,
      files: [
        ...r.files,
        ...media(
          r.upTo
            ? ['demo.mp4']
            : ['demo.mp4', 'demo.srt', 'capture.mp4', 'events.json', 'edl.json'],
        ),
      ],
    });
  };
  const inLibrary = (demo: Demo): Demo => {
    const list = own(demo.id);
    const full = list.filter((r) => r.upTo === undefined && r.status !== 'cancelled');
    const latest = full.find((r) => !isOpen(r));
    const recorded = full.find((r) => r.status === 'recorded');
    const open = list.find(isOpen);
    return {
      ...demo,
      ...(latest ? { latest } : {}),
      ...(recorded ? { recorded } : {}),
      ...(open ? { open } : {}),
      editions: full.filter((r) => r.status === 'recorded').length,
    };
  };

  return async (
    path: string,
    method: string,
    reason: string | null,
    body: () => Record<string, unknown>,
    ifMatch: string | null = null,
  ): Promise<Response | undefined> => {
    const needReason = () =>
      problem(400, 'about:blank', 'Skriv en begrunnelse på minst ti tegn.', 'change-reason');
    if (method === 'GET' && path === '/operator/demos')
      return json({
        genkiVersion,
        recorder: settings.recorder,
        data: demos
          .map((d) => ({ ...inLibrary(d), storyboard: storyboardOf(d) }))
          .sort((a, b) => a.title.localeCompare(b.title, 'nb')),
      });
    const demoPath = /^\/operator\/demos\/([^/]+)$/.exec(path);
    if (demoPath) {
      const id = decodeURIComponent(demoPath[1] ?? '');
      const found = demos.find((d) => d.id === id);
      if (method === 'GET')
        return found
          ? json({
              ...found,
              genkiVersion,
              recorder: settings.recorder,
              storyboard: storyboardOf(found),
              sceneTags: sceneTagsOf(found),
              recordings: own(id).map((r) =>
                r.status === 'recorded' && r.upTo === undefined
                  ? { ...r, changedSteps: changedSteps(r, found) }
                  : r,
              ),
            })
          : problem(404, 'about:blank', 'Not found');
      if (method === 'PUT') {
        if (!reason) return needReason();
        if (ifMatch != null && Number(ifMatch) !== (found?.version ?? 0))
          return problem(409, 'urn:genai:problem:version-conflict', 'version moved', 'if-match');
        const spec = body() as unknown as DemoSpec;
        if (!spec.title || !Array.isArray(spec.steps) || spec.steps.length === 0)
          return problem(400, 'about:blank', 'steps must list at least one step', 'steps');
        const loud = spec.steps.findIndex((s) => stepSoundProblem(s));
        if (loud >= 0)
          return problem(
            400,
            'about:blank',
            stepSoundProblem(spec.steps[loud] ?? {}) ?? '',
            `steps.${loud}`,
          );
        const next = {
          ...base(id, spec, (found?.version ?? 0) + 1),
          updatedBy: actor(),
          updatedAt: now().toISOString(),
        };
        next.steps = withSceneIds(next).steps;
        demos = found ? demos.map((d) => (d.id === id ? next : d)) : [...demos, next];
        versions.set(id, [...(versions.get(id) ?? []), next]);
        return json(next, found ? 200 : 201);
      }
      if (method === 'DELETE') {
        if (!found) return problem(404, 'about:blank', 'Not found');
        if (!reason) return needReason();
        if (ifMatch != null && Number(ifMatch) !== found.version)
          return problem(409, 'urn:genai:problem:version-conflict', 'version moved', 'if-match');
        const open = own(id).find(isOpen);
        if (open)
          return problem(
            409,
            'urn:genai:problem:recording-open',
            `recording ${open.id} has not finished; cancel it first`,
            'recording',
          );
        demos = demos.filter((d) => d.id !== id);
        recordings = recordings.filter((r) => r.demo !== id);
        return new Response(null, { status: 204 });
      }
    }
    const director = /^\/operator\/demos\/([^/]+)\/director$/.exec(path);
    if (director) {
      const demo = demos.find((d) => d.id === decodeURIComponent(director[1] ?? ''));
      if (!demo) return problem(404, 'about:blank', 'Not found');
      const thread = threads.get(demo.id) ?? [];
      if (method === 'GET')
        return json({
          threadId: thread.length ? `t-${demo.id}` : null,
          demoVersion: demo.version,
          sceneTags: sceneTagsOf(demo),
          messages: thread,
        });
      if (method === 'POST') {
        const { message, sceneId } = body() as { message?: string; sceneId?: string };
        if (!message?.trim()) return problem(400, 'about:blank', 'message is empty', 'message');
        if (sceneId !== undefined && !demo.steps.some((s) => s.id === sceneId))
          return problem(400, 'about:blank', 'sceneId is not in the demo', 'sceneId');
        const at = Math.max(
          0,
          demo.steps.findIndex((s) => s.id === sceneId),
        );
        const reply = directorReplyOf(demo, message, sceneId === undefined ? undefined : at);
        runs += 1;
        const runId = `run-director-${runs}`;
        const changes = reply.changes.map((c, k) => ({ ...c, id: `${runId}-c${k + 1}` }));
        const film = own(demo.id).find((r) => r.status === 'recorded' && r.upTo === undefined);
        const says = demo.steps.map((s) => s.say);
        const proposals: DirectorProposal[] = [];
        if ('record' in reply) {
          const estimateUsd = filmCostUsd(says, demo.voice);
          proposals.push({
            kind: 'recording',
            estimateUsd,
            capUsd: approvalUsd(estimateUsd),
            reason: 'Scenene er klare',
          });
        } else if (film && changes.length) {
          const estimateUsd = retakeCostUsd(
            changes.map((c) => String(c.after)),
            demo.voice,
          );
          proposals.push({
            kind: 'retake',
            sceneIds: changes.flatMap((c) => (c.sceneId ? [c.sceneId] : [])),
            estimateUsd,
            capUsd: approvalUsd(estimateUsd),
            reason: 'Replikken er endret',
          });
        }
        const said: DirectorMessage = {
          id: `${runId}-q`,
          role: 'user',
          text: message,
          at: now().toISOString(),
          by: actor(),
          ...(sceneId ? { sceneId } : {}),
        };
        const answer: DirectorMessage = {
          id: `${runId}-a`,
          role: 'director',
          text: reply.text,
          at: now().toISOString(),
          changes,
          proposals,
          runId,
          costUsd: 0.01,
          costNok: 0.11,
        };
        const saved = changes.length
          ? withSays(
              demo,
              new Map(
                changes.map((c) => [
                  demo.steps.findIndex((s) => s.id === c.sceneId),
                  String(c.after),
                ]),
              ),
            )
          : demo;
        threads.set(demo.id, [...thread, said, answer]);
        return json({
          threadId: `t-${demo.id}`,
          reply: reply.text,
          changes,
          skipped: [],
          proposals,
          runId,
          usage: { inputTokens: 1200, outputTokens: 300 },
          costUsd: 0.01,
          costNok: 0.11,
          demoVersion: saved.version,
        });
      }
    }
    const undo = /^\/operator\/demos\/([^/]+)\/changes\/([^/]+)\/undo$/.exec(path);
    if (undo && method === 'POST') {
      if (!reason) return needReason();
      const demo = demos.find((d) => d.id === decodeURIComponent(undo[1] ?? ''));
      const asked = decodeURIComponent(undo[2] ?? '');
      const thread = demo ? (threads.get(demo.id) ?? []) : [];
      const all = thread.flatMap((m) => m.changes ?? []);
      const reply = thread.find((m) => m.role === 'director' && m.runId === asked);
      const targets = reply ? (reply.changes ?? []) : all.filter((c) => c.id === asked);
      if (!demo || targets.length === 0) return problem(404, 'about:blank', 'Not found');
      const stale = targets.some(
        (c) =>
          undone.has(c.id) || demo.steps.find((s) => s.id === c.sceneId)?.say !== String(c.after),
      );
      if (stale)
        return problem(
          409,
          'urn:genai:problem:change-superseded',
          'already undone, or the field changed since',
        );
      const next = withSays(
        demo,
        new Map(
          targets.map((c) => [demo.steps.findIndex((s) => s.id === c.sceneId), String(c.before)]),
        ),
      );
      for (const c of targets) undone.add(c.id);
      threads.set(
        demo.id,
        thread.map((m) =>
          m.changes?.length && m.changes.every((c) => undone.has(c.id))
            ? { ...m, undone: true }
            : m,
        ),
      );
      return json({
        undone: targets.map((c) => c.id),
        demoVersion: next.version,
        sceneTags: sceneTagsOf(next),
      });
    }
    const preview = /^\/operator\/demo-line-previews\/([^/]+)(\/audio)?$/.exec(path);
    if (preview && method === 'GET') {
      const found = previews.get(decodeURIComponent(preview[1] ?? ''));
      if (!found) return problem(404, 'about:blank', 'Not found');
      if (preview[2])
        return found.status === 'ready'
          ? new Response(new Uint8Array([0]), { headers: { 'content-type': 'audio/mpeg' } })
          : problem(404, 'about:blank', 'No ready preview');
      found.polls += 1;
      if (found.polls > 0) {
        found.status = 'ready';
        found.audio = `/operator/demo-line-previews/${found.id}/audio`;
      }
      return json(without(found, 'polls'));
    }
    const scene = /^\/operator\/demos\/([^/]+)\/scenes\/([^/]+)(\/preview-line)?$/.exec(path);
    if (scene) {
      const demo = demos.find((d) => d.id === decodeURIComponent(scene[1] ?? ''));
      const at = demo?.steps.findIndex((s) => s.id === decodeURIComponent(scene[2] ?? '')) ?? -1;
      const step = demo?.steps[at];
      if (!demo || !step) return problem(404, 'about:blank', 'Not found');
      if (scene[3] && method === 'POST') {
        const asked = body() as { say?: string; costCapUsd?: number };
        const needsApproval = voiceNeedsApproval(demo.voice);
        if (needsApproval && asked.costCapUsd === undefined)
          return problem(400, 'about:blank', 'needs costCapUsd, the approved cost', 'costCapUsd');
        const made: LinePreview & { polls: number } = {
          id: `lp-${previews.size + 1}`,
          voice: demo.voice,
          text: asked.say ?? step.say,
          status: 'queued',
          needsApproval,
          ...(asked.costCapUsd !== undefined ? { costCapUsd: asked.costCapUsd } : {}),
          polls: 0,
        };
        previews.set(made.id, made);
        return json(without(made, 'polls'), 202);
      }
      if (!scene[3] && method === 'PATCH') {
        if (!reason) return needReason();
        if (ifMatch == null) return problem(428, 'about:blank', 'No if-match', 'if-match');
        if (ifMatch !== step.version)
          return json(
            {
              type: 'urn:genai:problem:scene-changed',
              title: 'the scene changed',
              status: 409,
              etag: step.version,
            },
            409,
          );
        const say = String(body().say ?? '').trim();
        if (!say) return problem(400, 'about:blank', 'say is empty', 'say');
        const next = withSays(demo, new Map([[at, say]]));
        const saved = next.steps[at];
        return json({
          scene: saved,
          etag: saved?.version,
          changes: [
            {
              id: `edit-${next.version}`,
              sceneId: step.id,
              field: 'say',
              before: step.say,
              after: say,
            },
          ],
          demoVersion: next.version,
        });
      }
    }
    const storyboard = /^\/operator\/demos\/([^/]+)\/storyboard$/.exec(path);
    if (storyboard && method === 'POST') {
      if (!reason) return needReason();
      const demo = demos.find((d) => d.id === decodeURIComponent(storyboard[1] ?? ''));
      if (!demo) return problem(404, 'about:blank', 'Not found');
      approvals.set(demo.id, demo.version);
      return json(storyboardOf(demo));
    }
    const request = /^\/operator\/demos\/([^/]+)\/recordings$/.exec(path);
    if (request && method === 'POST') {
      if (!reason) return needReason();
      const demo = demos.find((d) => d.id === decodeURIComponent(request[1] ?? ''));
      if (!demo) return problem(404, 'about:blank', 'Not found');
      if (settings.recorder === 'workflow')
        return problem(503, 'urn:genai:problem:recorder-not-set-up', 'no recorder job');
      const asked = body().retakeSteps;
      const everyStep =
        Array.isArray(asked) && demo.steps.every((_, i) => (asked as unknown[]).includes(i + 1));
      const full =
        body().upTo === undefined &&
        body().editOf === undefined &&
        (body().retakeOf === undefined || everyStep);
      if (full && !storyboardOf(demo).approved)
        return problem(
          409,
          'urn:genai:problem:storyboard-not-approved',
          'not approved',
          'storyboard',
        );
      if (own(demo.id).some(isOpen))
        return problem(409, 'urn:genai:problem:recording-open', 'not finished', 'recording');
      const upTo = typeof body().upTo === 'number' ? (body().upTo as number) : undefined;
      if (upTo === demo.steps.length) approvals.set(demo.id, demo.version);
      const { editOf, instruction, costCapUsd, retakeOf, retakeSteps } = body() as {
        editOf?: string;
        instruction?: string;
        costCapUsd?: number;
        retakeOf?: string;
        retakeSteps?: number[];
      };
      const retaken = recordings.find((r) => r.id === retakeOf);
      if (retakeOf !== undefined && (!retaken || !retakeSteps?.length))
        return problem(400, 'about:blank', 'retakeOf is not a recorded film', 'retakeOf');
      const source = recordings.find((r) => r.id === editOf);
      if (editOf !== undefined && (!source || !instruction))
        return problem(400, 'about:blank', 'editOf is not a recorded film', 'editOf');
      if (
        costCapUsd === undefined &&
        (editOf !== undefined ||
          (upTo === undefined && voiceNeedsApproval(retaken?.voice ?? demo.voice)))
      )
        return problem(400, 'about:blank', 'needs costCapUsd, the approved cost', 'costCapUsd');
      const queued: DemoRecording = {
        id: `r-${demo.id}-${recordings.length + 1}`,
        demo: demo.id,
        demoVersion: demo.version,
        genkiVersion,
        status: 'queued',
        steps: upTo ?? demo.steps.length,
        narrated: upTo === undefined,
        ...(upTo === undefined ? { voice: demo.voice } : { upTo }),
        startedAt: now().toISOString(),
        files: [],
        requestedBy: actor(),
        ...(source && instruction ? { editOf: source.id, instruction } : {}),
        ...(retaken && retakeSteps ? { retakeOf: retaken.id, retakeSteps } : {}),
        ...(costCapUsd !== undefined ? { costCapUsd } : {}),
      };
      recordings = [...recordings, queued];
      return json(queued, 202);
    }
    const one = /^\/operator\/recordings\/([^/]+)$/.exec(path);
    if (one && method === 'GET') {
      const found = recordings.find((r) => r.id === decodeURIComponent(one[1] ?? ''));
      if (!found) return problem(404, 'about:blank', 'Not found');
      if (found.id !== 'r-klarsprak-1') advance(found);
      return json(recordings.find((r) => r.id === found.id));
    }
    const cancel = /^\/operator\/recordings\/([^/]+)\/cancel$/.exec(path);
    if (cancel && method === 'POST') {
      if (!reason) return needReason();
      const found = recordings.find((r) => r.id === decodeURIComponent(cancel[1] ?? ''));
      if (!found) return problem(404, 'about:blank', 'Not found');
      if (!isOpen(found))
        return problem(409, 'urn:genai:problem:recording-finished', 'finished', 'status');
      const next: DemoRecording = {
        ...found,
        status: 'cancelled',
        finishedAt: now().toISOString(),
        cancelledBy: actor(),
      };
      replace(next);
      return json(next);
    }
    const file = /^\/operator\/recordings\/([^/]+)\/files\/([^/]+)$/.exec(path);
    if (file && method === 'GET') {
      const name = decodeURIComponent(file[2] ?? '');
      const owner = recordings.find((r) => r.id === decodeURIComponent(file[1] ?? ''));
      const current = demos.find((d) => d.id === owner?.demo);
      const demo = current && owner ? atVersion(current, owner.demoVersion) : current;
      if (name.endsWith('.json') && demo) {
        const film = filmOf(demo);
        return json(name === 'edl.json' ? film.edl : film.events);
      }
      if (name.endsWith('.png') || name.endsWith('.jpg'))
        return new Response(
          screenshot(name === 'poster.jpg' ? (demo?.title ?? '') : name.replace('.png', '')),
          {
            headers: { 'content-type': 'image/svg+xml' },
          },
        );
      if (name.endsWith('.srt'))
        return new Response(demo ? captionsOf(demo) : '', {
          headers: { 'content-type': 'application/x-subrip' },
        });
      return new Response(new Uint8Array([0]), {
        headers: { 'content-type': name.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4' },
      });
    }
    if (path === '/operator/demo-drafts' && method === 'POST') {
      const description = String(body().description ?? '').trim();
      if (!description) return problem(400, 'about:blank', 'description is empty', 'description');
      if (description.length > demoBriefMaxChars)
        return problem(
          400,
          'about:blank',
          `Too big: expected string to have <=${demoBriefMaxChars} characters`,
          'description',
        );
      if (secretPathIn(description))
        return problem(
          400,
          'about:blank',
          'this looks like a key or token; keys belong in Key Vault, never in a demo',
          'description',
        );
      const lines = description
        .split(/(?<=[.!?])\s+|\n+/)
        .map((l) => l.replace(/^[-*]\s+/, '').trim())
        .filter(Boolean)
        .slice(0, 50);
      const title = (lines[0] ?? description).replace(/[.!?]$/, '').slice(0, 80);
      const asked = body().app;
      const app =
        asked === 'service-app' || asked === 'console' || asked === 'portal'
          ? asked
          : /konsoll/i.test(description)
            ? 'console'
            : 'portal';
      const current = demos.find((d) => d.id === body().demo);
      if (current && drafter === 'model')
        return json({
          drafter,
          model: 'foundry-openai/gpt-5.6-terra',
          spec: {
            ...current,
            steps: [
              ...current.steps.slice(0, -1),
              { say: lines[0] ?? description },
              ...lines.slice(1).map((say) => ({ say })),
            ],
          },
        });
      const seconds = Number(/(\d+) sekunder/.exec(description)?.[1] ?? 0);
      if (drafter === 'model' && seconds) {
        const idea = (lines[0] ?? description).replace(/[.!?]$/, '');
        const middle = ideaScenes.slice(0, Math.max(1, Math.round(seconds / 12) - 1));
        return json({
          drafter,
          model: 'foundry-openai/gpt-5.6-terra',
          usage: { tokens: 2400, costNok: 0.04, budgetLeftToday: 97_600, dailyBudget: 100_000 },
          spec: {
            title: idea.split(/\s+/).slice(0, 6).join(' '),
            description: idea,
            audience: [],
            language: 'nb-NO',
            voice: settings.voice,
            viewport: settings.viewport,
            app,
            ...(app === 'service-app' ? { service: String(body().service ?? '') } : {}),
            ...(app === 'service-app' ? { service: String(body().service ?? '') } : {}),
            path: app === 'portal' ? '/#/' : '/',
            steps: [
              {
                say: `${idea}. Slik gjør du det i genki.`,
                scene: { template: 'title', title: idea },
              },
              ...middle.map(([title, say]) => ({ say, scene: { template: 'screen', title } })),
              {
                say: 'Kom i gang på genki punktum digdir punktum cloud.',
                scene: { template: 'close', address: 'genki.digdir.cloud' },
              },
            ],
          },
        });
      }
      return json({
        drafter,
        spec: {
          title,
          description,
          audience: [],
          language: 'nb-NO',
          voice: settings.voice,
          viewport: settings.viewport,
          app,
          ...(app === 'service-app' ? { service: String(body().service ?? '') } : {}),
          path: app === 'portal' ? '/#/' : '/',
          steps: lines.map((say) => ({ say })),
        },
      });
    }
    if (method === 'GET' && path === '/operator/demo-service-apps')
      return json({
        tenant: settings.tenant ?? '991825827',
        signIn: true,
        data: [
          {
            service: 'kunnskapsassistenten',
            name: 'Kunnskapsassistenten',
            hostname: 'kunnskap.apps.genki-test.digdir.cloud',
            origin: 'https://kunnskap.apps.genki-test.digdir.cloud',
            environment: 'prod',
          },
        ],
      });
    if (method === 'GET' && path === '/operator/demo-voices')
      return json({
        recorder: settings.recorder,
        data: demoVoices.map((v) => sampleOf(v.id)),
      });
    const sample = /^\/operator\/demo-voices\/([^/]+)\/sample$/.exec(path);
    if (sample) {
      const voice = decodeURIComponent(sample[1] ?? '');
      if (!demoVoices.some((v) => v.id === voice)) return problem(404, 'about:blank', 'Not found');
      if (method === 'GET')
        return samples.get(voice) === 'ready'
          ? new Response(new Uint8Array([0]), { headers: { 'content-type': 'audio/mpeg' } })
          : problem(404, 'about:blank', 'Not found');
      if (method === 'POST') {
        if (!reason) return needReason();
        if (settings.recorder === 'workflow')
          return problem(503, 'urn:genai:problem:recorder-not-set-up', 'no recorder');
        if (voiceNeedsApproval(voice) && body().costCapUsd === undefined)
          return problem(400, 'about:blank', 'needs costCapUsd, the approved cost', 'costCapUsd');
        if (samples.has(voice) && samples.get(voice) !== 'failed')
          return problem(409, 'urn:genai:problem:voice-sample-exists', 'exists', 'voice');
        samples.set(voice, 'queued');
        return json(sampleOf(voice), 202);
      }
    }
    if (path === '/operator/demo-settings') {
      if (method === 'GET') return json(settings);
      if (method === 'PUT') {
        if (!reason) return needReason();
        settings = {
          ...settings,
          ...(body() as Partial<DemoSettingsView>),
          version: settings.version + 1,
          updatedBy: actor(),
          updatedAt: now().toISOString(),
        };
        return json(settings);
      }
    }
    return undefined;
  };
};
