import type {
  Preset,
  Residency,
  SlotSpec,
  Step,
  StepDef,
  StepRun,
  StepSetting,
  Technique,
  TechniqueVersion,
} from '../screens/techniques/model';
import type { SlotInterfaceView } from '../api/techniques';
import type { MockHandler } from '../mock';
import { dataEn } from './techniques-en';
export const guaranteeNames = [
  { id: 'citations@1', name: 'Hver påstand har en kilde' },
  { id: 'not-covered-without-sources@1', name: 'Sier fra når kildene ikke dekker spørsmålet' },
  { id: 'model-gate@1', name: 'Bare godkjente modeller' },
  { id: 'residency@1', name: 'Data blir der organisasjonen har bestemt' },
  { id: 'untrusted-tool-output@1', name: 'Verktøysvar behandles som ikke-klarert' },
  { id: 'failure-visible@1', name: 'Feil vises i kjøringen' },
  { id: 'budget@1', name: 'Kjøringen holder seg innenfor budsjettet' },
];

export const prototypeRoleModels: Record<string, (preset: string) => [string, Residency]> = {
  agent: (p) =>
    p === 'fast'
      ? ['Claude Haiku 5.5', 'global']
      : p === 'eu'
        ? ['GPT-6.1 Sol', 'eu']
        : ['Claude Opus 5.5', 'global'],
  router: () => ['GPT-5.4 mini', 'eu'],
  planner: () => ['GPT-6.1 Sol', 'eu'],
  judge: () => ['GPT-6 Luna', 'eu'],
  reader: () => ['GPT-5.4 mini', 'eu'],
  writer: (p) => (p === 'fast' ? ['Qwen3 8B', 'norway'] : ['Borealis 27B', 'norway']),
  transcriber: () => ['NB-Whisper large', 'norway'],
};

export const prototypeRoles = Object.keys(prototypeRoleModels);

export const prototypeSlotSpecs: Record<string, SlotSpec> = {
  afterTools: {
    id: 'afterTools',
    label: 'Etter verktøy',
    iface: 'ToolResultFilter@1',
    recommended: 'inj',
    options: [
      {
        key: 'inj',
        name: 'digdir/injection-screen@1',
        line: 'Skjermer verktøysvar før neste runde',
        evalNote: 'attack-success 0 av 12',
        kr: 0.01,
        run: { s: 0.6, kr: 0.03, note: '0 av 17 stoppet' },
      },
      {
        key: '',
        name: 'Tom',
        line: 'Verktøysvarene går rett videre',
        evalNote: 'ikke evaluert',
        effect: { att: 2, t: -0.6, kr: -0.03 },
        run: { s: 0, kr: 0, note: 'tom: gikk rett gjennom' },
      },
    ],
  },
  roundCheck: {
    id: 'roundCheck',
    label: 'Sjekk per runde',
    iface: 'RoundCheck@1',
    recommended: '',
    options: [
      {
        key: '',
        name: 'Tom',
        line: 'Ingen sjekk per runde',
        run: { s: 0, kr: 0, note: 'tomt steg, gikk rett gjennom' },
      },
      {
        key: 'rsj',
        name: 'digdir/read-signal-judge@1',
        line: 'To lesedommere per runde, som i KA i dag',
        evalNote: 'claim-support 0,92',
        kr: 0.37,
        effect: { sup: 0.01, t: 14, kr: 1.1 },
        run: { s: 14, kr: 1.1, note: '2 dommere gange 3 runder' },
      },
      {
        key: 'suf',
        name: 'digdir/sufficiency-gate@1',
        line: 'Holder grunnlaget? Én dommer per runde',
        evalNote: 'claim-support 0,92',
        kr: 0.23,
        effect: { sup: 0.01, t: 8, kr: 0.7 },
        run: { s: 8, kr: 0.7, note: '1 dommer gange 3 runder' },
      },
    ],
  },
  context: {
    id: 'context',
    label: 'Kontekst',
    iface: 'ContextPolicy@1',
    recommended: 'led',
    options: [
      {
        key: 'led',
        name: 'digdir/context-ledger@1',
        line: 'Tøm brukte svar etter 3 runder, 60 000 tokens',
        evalNote: 'claim-support 0,91',
        run: { s: 0.1, kr: 0, note: '31 000 tokens spart' },
      },
      {
        key: 'all',
        name: 'digdir/context-keep-all@1',
        line: 'Behold alt i konteksten',
        evalNote: 'claim-support 0,91',
        effect: { t: 3, kr: 0.6 },
        run: { s: 0.1, kr: 0, note: 'ingenting tømt, 92 000 tokens' },
      },
    ],
  },
  stopRule: {
    id: 'stopRule',
    label: 'Stopperegel',
    iface: 'StopRule@1',
    recommended: 'plan',
    options: [
      {
        key: 'plan',
        name: 'digdir/stop-when-plan-covered@1',
        line: 'Stopp når alle delspørsmål har kilder',
        evalNote: 'claim-support 0,91',
        run: { s: 0.2, kr: 0, note: 'plan dekket etter runde 3' },
      },
      {
        key: 'model',
        name: 'digdir/stop-when-model-answers@1',
        line: 'Stopp når modellen svarer',
        evalNote: 'claim-support 0,88',
        effect: { sup: -0.03, t: -5, kr: -0.4 },
        run: { s: 0.1, kr: 0, note: 'modellen svarte i runde 2' },
      },
    ],
  },
  verifier: {
    id: 'verifier',
    label: 'Kontroll',
    iface: 'Verifier@1',
    recommended: 'vc',
    options: [
      {
        key: 'vc',
        name: 'digdir/verify-claims@2',
        line: 'Én kontroll til slutt',
        evalNote: 'claim-support 0,91',
        kr: 0.38,
        run: { s: 6.2, kr: 0.38, note: '14 påstander sjekket, 13 støttet', claims: 14 },
      },
      {
        key: 'vcs',
        name: 'digdir/verify-claims@2, før visning',
        line: 'Kontroller før svaret vises; tregere første ord',
        evalNote: 'claim-support 0,92',
        kr: 0.38,
        effect: { sup: 0.01, t: 4 },
        run: { s: 10.2, kr: 0.38, note: '14 sjekket før visning, 13 støttet', claims: 14 },
      },
      {
        key: 'cls',
        name: 'digdir/citation-repair-classic@1',
        line: 'Kildereparasjon fra KA i dag, 7 pass',
        evalNote: 'claim-support 0,90',
        kr: 1.93,
        effect: { sup: -0.01, t: 19, kr: 1.55 },
        run: { s: 25.2, kr: 1.93, note: '7 pass, 2 utdrag byttet', claims: 14 },
      },
      {
        key: '',
        name: 'Tom',
        line: 'Svaret går rett gjennom uten kontroll',
        effect: { sup: -0.09, t: -11, kr: -1.2 },
        run: { s: 0, kr: 0, note: 'tom: ingen påstander sjekket' },
      },
    ],
  },
  rewrite: {
    id: 'rewrite',
    label: 'Omskriving',
    iface: 'QueryRewriter@1',
    recommended: '',
    options: [
      {
        key: '',
        name: 'Tom',
        line: 'Spørsmålet brukes som søk',
        run: { s: 0, kr: 0, note: 'tom: spørsmålet er søket' },
      },
      {
        key: 'qr',
        name: 'digdir/query-rewrite@1',
        line: 'Gjør spørsmålet søkbart, med samtalen',
        evalNote: 'claim-support 0,87',
        kr: 0.02,
        effect: { sup: 0.02, t: 0.8, kr: 0.02 },
        run: { s: 0.8, kr: 0.02, note: '2 omskrivinger' },
      },
    ],
  },
  rank: {
    id: 'rank',
    label: 'Rangering',
    iface: 'Reranker@1',
    recommended: 'rr',
    options: [
      {
        key: 'rr',
        name: 'digdir/rerank@1',
        line: 'Rangerer treffene og beholder de 8 beste',
        evalNote: 'claim-support 0,86',
        kr: 0.01,
        run: { s: 0.4, kr: 0.01, note: '40 inn, 8 beholdt', sources: 8 },
      },
      {
        key: '',
        name: 'Tom',
        line: 'Treffene brukes i søkerekkefølge',
        effect: { sup: -0.04, t: -0.4, kr: -0.01 },
        run: { s: 0, kr: 0, note: 'tom: ingen rangering' },
      },
    ],
  },
};

const now = Date.now();
const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();

const def = (
  d: Omit<StepDef, 'version' | 'versions' | 'inputs' | 'outputs'> &
    Partial<Pick<StepDef, 'inputs' | 'outputs' | 'version'>>,
): StepDef => ({
  version: 1,
  inputs: [{ name: 'question', type: 'text' }],
  outputs: [{ name: 'result', type: 'object' }],
  versions: [
    {
      version: d.version ?? 1,
      at: daysAgo(d.owner === 'digdir' ? 60 : 9),
      by: d.owner === 'digdir' ? 'Digdir' : 'Kari Nordmann',
      reason: 'Første versjon',
    },
  ],
  ...d,
});

export const seedStepDefs = (): StepDef[] => [
  def({
    id: 'search',
    name: 'Søk i kildene',
    line: 'Hybridsøk i dokumentsamlingene tjenesten har.',
    owner: 'digdir',
    group: 'find',
    kind: 'platform',
    uses: 'retrieve@1',
    effect: { t: 1.2, kr: 0.01 },
    run: { s: 1.2, kr: 0.01, note: '40 treff', sources: 40 },
    inputs: [{ name: 'query', type: 'text' }],
    outputs: [{ name: 'evidence', type: 'evidence' }],
  }),
  def({
    id: 'read-around',
    name: 'Les rundt treffet',
    line: 'Leser avsnittene rundt et treff, så sammenhengen kommer med.',
    owner: 'digdir',
    group: 'find',
    kind: 'platform',
    uses: 'retrieve@1 around',
    effect: { sup: 0.01, t: 0.9, kr: 0.01 },
    run: { s: 0.9, kr: 0.01, note: '12 utdrag lest', sources: 12 },
    inputs: [{ name: 'evidence', type: 'evidence' }],
    outputs: [{ name: 'evidence', type: 'evidence' }],
  }),
  def({
    id: 'ocr',
    name: 'Tekstgjenkjenning',
    line: 'Gjør skannede sider og bilder om til tekst.',
    owner: 'digdir',
    group: 'find',
    kind: 'platform',
    uses: 'digdir/ocr@2',
    effect: { t: 2.4, kr: 0.02 },
    run: { s: 2.4, kr: 0.02, note: '3 skannede sider' },
    inputs: [{ name: 'document', type: 'object' }],
    outputs: [{ name: 'text', type: 'text' }],
  }),
  def({
    id: 'transcribe',
    name: 'Transkriber lyd',
    line: 'Gjør et lydopptak om til tekst med tidskoder, på norsk.',
    owner: 'digdir',
    group: 'find',
    kind: 'platform',
    uses: 'digdir/transcribe@1.4',
    role: 'transcriber',
    effect: { t: 95, kr: 1.2 },
    run: { s: 95, kr: 1.2, note: '58 min lyd' },
    inputs: [{ name: 'audio', type: 'object' }],
    outputs: [{ name: 'transcript', type: 'text' }],
  }),
  def({
    id: 'rewrite',
    name: 'Gjør spørsmålet søkbart',
    line: 'Skriver om spørsmålet med samtalen, så søket treffer bedre.',
    owner: 'digdir',
    group: 'understand',
    kind: 'model',
    uses: 'digdir/query-rewrite@1',
    role: 'router',
    effect: { sup: 0.01, t: 0.8, kr: 0.02 },
    run: { s: 0.8, kr: 0.02, note: '2 omskrivinger' },
  }),
  def({
    id: 'classify',
    name: 'Klassifiser',
    line: 'Velger én av klassene du gir, med begrunnelse.',
    owner: 'digdir',
    group: 'understand',
    kind: 'model',
    uses: 'digdir/classify@2',
    role: 'router',
    effect: { t: 0.9, kr: 0.02 },
    run: { s: 0.9, kr: 0.02, note: 'klasse: tilskudd' },
    inputs: [{ name: 'text', type: 'text' }],
    outputs: [
      { name: 'class', type: 'text' },
      { name: 'reason', type: 'text' },
    ],
  }),
  def({
    id: 'tldr',
    name: 'Kort sammendrag øverst',
    line: 'Ett avsnitt øverst med det viktigste.',
    owner: 'digdir',
    group: 'write',
    kind: 'model',
    uses: 'generate@1',
    role: 'router',
    effect: { t: 2.1, kr: 0.09 },
    run: { s: 2.1, kr: 0.09, note: '1 avsnitt' },
  }),
  def({
    id: 'fact-check',
    name: 'Sjekk påstandene i svaret',
    line: 'Deler svaret i påstander og sjekker hver mot kildene.',
    owner: 'digdir',
    group: 'check',
    kind: 'composite',
    uses: 'digdir/fact-check@2',
    role: 'judge',
    effect: { sup: 0.03, t: 7, kr: 0.6 },
    run: { s: 7, kr: 0.6, note: '14 påstander, 13 støttet', claims: 14 },
  }),
  def({
    id: 'diff',
    name: 'Vis forskjellen',
    line: 'Lager en forskjell mellom to tekster, avsnitt for avsnitt.',
    owner: 'digdir',
    group: 'check',
    kind: 'code',
    uses: 'code@1 diff',
    tier: 0,
    tierNote: 'Nivå 0: uttrykk, fast bibliotek',
    effect: { t: 0.1 },
    run: { s: 0.1, kr: 0, note: '9 endringer' },
  }),
  def({
    id: 'user-memory',
    name: 'Lagre i brukerminnet',
    line: 'Husker fakta om brukeren til neste samtale.',
    owner: 'digdir',
    group: 'remember',
    kind: 'platform',
    uses: 'memory@1 (user)',
    warn: 'Publisering sperret til DPIA-flagget er satt.',
    effect: {},
    run: { s: 0.1, kr: 0, note: '3 fakta lagret' },
  }),
  def({
    id: 'approve-price',
    name: 'Be om godkjenning av pris',
    line: 'Stopper og spør en person før en dyr kjøring.',
    owner: 'digdir',
    group: 'human',
    kind: 'platform',
    uses: 'ask@1',
    effect: {},
    run: { s: 0, kr: 0, note: 'godkjent' },
  }),
  def({
    id: 'manual-check',
    name: 'Til manuell sjekk',
    line: 'Legger saken i en kø for saksbehandler, med det som er usikkert merket.',
    owner: 'digdir',
    group: 'human',
    kind: 'platform',
    uses: 'ask@1 review',
    effect: { sup: 0.02 },
    run: { s: 0, kr: 0, note: '1 av 20 til sjekk' },
  }),
  def({
    id: 'dedupe',
    name: 'Fjern like utdrag',
    line: 'Fjerner utdrag som sier det samme.',
    owner: 'digdir',
    group: 'code',
    kind: 'code',
    uses: 'code@1 dedupe',
    tier: 0,
    tierNote: 'Nivå 0: uttrykk, fast bibliotek',
    effect: { t: 0.05 },
    run: { s: 0.05, kr: 0, note: '4 fjernet' },
  }),
  def({
    id: 'claim-splitter',
    name: 'Del svaret i påstander',
    line: 'Deler norsk tekst i påstander som kan sjekkes hver for seg.',
    owner: 'digdir',
    group: 'code',
    kind: 'code',
    uses: 'digdir/nb-claim-splitter@1',
    tier: 2,
    tierNote: 'Nivå 2: Wasm, sha256 3b7f0c9a…, 64 MiB, ingen nett',
    effect: { sup: 0.01, t: 0.3 },
    run: { s: 0.3, kr: 0, note: '14 påstander', claims: 14 },
  }),
  def({
    id: 'pandas-table',
    name: 'Lag tabell med pandas',
    line: 'Samler feltene i en tabell og regner summer per gruppe.',
    owner: 'org',
    group: 'code',
    kind: 'code',
    uses: 'org/tabell-pandas@1',
    tier: 3,
    tierNote: 'Nivå 3: sandkasse i Norway East, minst 0,32 kr per kjøring',
    effect: { t: 2.5, kr: 0.32 },
    run: { s: 2.5, kr: 0.32, note: '1 tabell' },
    code: {
      tier: 3,
      language: 'python',
      source:
        'import pandas as pd\n\ndef run(rows):\n    df = pd.DataFrame(rows)\n    return df.groupby("saksomrade").agg(antall=("id", "count")).reset_index().to_dict("records")\n',
      timeoutS: 20,
      memoryMiB: 512,
      network: false,
      hosts: '',
      approver: 'owner',
    },
  }),
  def({
    id: 'own-rank',
    name: 'Egen rangering',
    line: 'Rangerer treff med vår egen modell for saksarkivet.',
    owner: 'org',
    group: 'code',
    kind: 'code',
    uses: 'org/egen-rangering@1',
    tier: 4,
    tierNote: 'Nivå 4: utenfor genki, residency deklarert, ikke håndhevet',
    warn: 'Utenfor genki: bruken er selvrapportert.',
    effect: { t: 1.8 },
    run: { s: 1.8, kr: 0, note: '20 rangert' },
  }),
  def({
    id: 'case-system',
    name: 'Send til saksystemet',
    line: 'Oppretter eller oppdaterer saken i saksystemet vårt.',
    owner: 'org',
    group: 'external',
    kind: 'external',
    uses: 'org/saksystem-arkiv@1',
    effect: { t: 0.6 },
    run: { s: 0.6, kr: 0, note: 'sak 26/04112 oppdatert' },
    inputs: [
      { name: 'caseNumber', type: 'text' },
      { name: 'fields', type: 'object' },
    ],
    outputs: [{ name: 'receipt', type: 'text' }],
    external: {
      protocol: 'http',
      endpoint: 'https://saksystem.testetaten.example.no/api/genki/v1/journal',
      tool: '',
      authRef: 'maskinporten:testetaten:saksystem.write',
      timeoutS: 10,
    },
  }),
  def({
    id: 'case-fetch',
    name: 'Hent saken',
    line: 'Henter saksdokumentene og partene fra saksystemet.',
    owner: 'org',
    group: 'external',
    kind: 'external',
    uses: 'org/saksystem-hent@1',
    effect: { t: 0.9 },
    run: { s: 0.9, kr: 0, note: '6 dokumenter i saken', sources: 6 },
    inputs: [{ name: 'caseNumber', type: 'text' }],
    outputs: [{ name: 'documents', type: 'list' }],
    external: {
      protocol: 'mcp',
      endpoint: 'https://saksystem.testetaten.example.no/mcp',
      tool: 'hent_sak',
      authRef: 'maskinporten:testetaten:saksystem.read',
      timeoutS: 8,
    },
  }),
];

let uidCounter = 0;
const newUid = () => `m${(uidCounter += 1).toString(36)}${Date.now().toString(36)}`;

const step = (s: Omit<Step, 'uid'>): Step => ({ ...s, uid: newUid() });

const finish = (name: string, run: StepRun, line?: string) =>
  step({
    id: 'reply',
    name,
    uses: 'emit@1',
    kind: 'emit',
    line: line ?? 'Lukker kjøringen og håndhever garantiene.',
    locked: true,
    run,
  });

const reply = (run: StepRun = { s: 0.1, kr: 0, note: 'svaret sendt' }) =>
  finish(
    'Send svaret med kildeliste',
    run,
    'Lukker svaret og håndhever garantiene: kildeliste, merknader og oppfølging.',
  );

const roundsSetting = (value: number): StepSetting => ({
  key: 'maxRounds',
  label: 'Høyst antall runder',
  value,
  recommended: value,
  min: 1,
  max: 40,
  hint: 'Flere runder: grundigere og dyrere.',
});

const agentSteps = (): Step[] => [
  step({
    id: 'setup',
    name: 'Gjør klar samtalen',
    uses: 'code@1 messages',
    kind: 'code',
    line: 'Setter sammen instruksjoner, skills, verktøymeny, tråd og plan.',
    run: { s: 0.1, kr: 0, note: '3 skills lastet' },
  }),
  step({
    id: 'rounds',
    name: 'Gjenta til agenten er ferdig',
    kind: 'repeat',
    control: 'repeat',
    settings: [roundsSetting(10)],
    steps: [
      step({
        id: 'think',
        name: 'Velg neste steg eller skriv svaret',
        uses: 'generate@1',
        kind: 'model',
        role: 'agent',
        line: 'Modellen velger verktøykall eller skriver svaret med kilde etter hver påstand.',
        run: { s: 12.4, kr: 1.62, note: '3 runder' },
      }),
      step({
        id: 'act',
        name: 'Kjør verktøyene modellen valgte, samtidig',
        uses: 'dispatch@1',
        kind: 'tool',
        line: 'Kjører opptil fire kall samtidig. Svarene pakkes inn som ikke-klarert.',
        run: { s: 5.1, kr: 0.04, note: 'søk 6, les 11', sources: 18 },
      }),
      step({ id: 'filter', name: 'Sjekk verktøysvarene', kind: 'slot', slot: 'afterTools' }),
      step({
        id: 'check',
        name: 'Vurder om grunnlaget holder',
        kind: 'slot',
        slot: 'roundCheck',
        role: 'judge',
      }),
      step({
        id: 'tidy',
        name: 'Flytt brukte verktøysvar til kildelisten',
        kind: 'slot',
        slot: 'context',
      }),
      step({ id: 'stop', name: 'Er vi ferdige?', kind: 'slot', slot: 'stopRule' }),
    ],
  }),
  step({
    id: 'final',
    name: 'Skriv svaret med det som er funnet',
    uses: 'generate@1',
    kind: 'model',
    role: 'agent',
    line: 'Kjører bare hvis løkka stoppet på tak eller budsjett uten svar.',
    run: { s: 0, kr: 0, note: 'hoppet over: svar finnes' },
  }),
  step({
    id: 'verify',
    name: 'Kontroller påstandene mot kildene',
    kind: 'slot',
    slot: 'verifier',
    role: 'judge',
  }),
];

const standard = (budget: string): Preset[] => [
  { id: 'standard', name: 'Standard', line: 'Anbefalt oppsett', budget },
];

const v = (version: number, days: number, reason: string, by = 'Digdir'): TechniqueVersion => ({
  version,
  at: daysAgo(days),
  by,
  reason,
});

export const seedTechniques = (): Technique[] => [
  {
    id: 'ka-svar',
    name: 'KA-svar',
    line: 'Sorterer spørsmålet, søker og leser i rapportene og svarer med kontrollerte kilder.',
    owner: 'org',
    version: 2,
    origin: 'digdir/agent@2',
    purpose: 'answer',
    trigger: 'question',
    output: 'answer',
    presets: [
      {
        id: 'thorough',
        name: 'Grundig',
        line: 'Anbefalt for de fleste spørsmål',
        budget: '60 s, 4 kr',
      },
      { id: 'fast', name: 'Rask', line: 'Haiku 5.5, høyst 4 runder', budget: '20 s, 1,50 kr' },
      {
        id: 'deep',
        name: 'Dyp',
        line: 'Leser mange dokumenter og lager kildetabell',
        budget: '15 min, 60 kr',
      },
      { id: 'eu', name: 'EU', line: 'Alle modeller i EU', budget: '60 s, 4 kr' },
    ],
    testSet: 'ka-golden@3',
    testCases: 10,
    baseline: {
      thorough: { sup: 0.91, prec: 0.94, t: 31, kr: 2.4 },
      fast: { sup: 0.86, prec: 0.9, t: 9, kr: 0.7 },
    },
    versions: [
      v(1, 30, 'Kopi av Digdirs agent, versjon 2', 'Kari Nordmann'),
      v(2, 4, 'Ruter foran søk, én kontroll til slutt, ka-golden@3 bestått', 'Kari Nordmann'),
    ],
    steps: [
      step({
        id: 'recall',
        name: 'Hent kildene fra samtalen og brukerens profil',
        uses: 'memory@1',
        kind: 'memory',
        line: 'Leser kildene som allerede er brukt i tråden, og brukerens profil.',
        offEffect: { sup: -0.01, t: -0.2 },
        run: { s: 0.2, kr: 0, note: '4 kilder fra samtalen', sources: 4 },
      }),
      step({
        id: 'route',
        name: 'Sorter spørsmålet',
        uses: 'digdir/scope-router@2',
        technique: 'scope-router',
        kind: 'technique',
        role: 'router',
        line: 'Sorterer spørsmålet i seks klasser før noe søk. Ved feil: vanlig spørsmål.',
        offEffect: { sup: -0.02, t: -0.9, kr: -0.02 },
        run: { s: 0.9, kr: 0.02, note: 'klasse: vanlig spørsmål' },
      }),
      step({
        id: 'by-scope',
        name: 'Avhengig av type spørsmål',
        kind: 'branch',
        control: 'branch',
        cases: [
          { when: 'utenfor tjenesten', does: 'Si at dette er utenfor tjenesten' },
          { when: 'småprat', does: 'Svar kort uten søk' },
          { when: 'om tjenesten', does: 'Svar om tjenesten selv' },
          {
            when: 'faktasjekk',
            does: 'Sjekk påstandene brukeren limte inn, digdir/fact-check@2',
          },
        ],
        elseLine: 'Vanlig spørsmål og oppfølging fortsetter under',
      }),
      step({
        id: 'plan',
        name: 'Del opp i delspørsmål',
        uses: 'digdir/research-plan@1',
        kind: 'model',
        role: 'planner',
        line: 'Deler spørsmålet i opptil seks delspørsmål. Stopperegelen bruker planen.',
        offIn: ['fast'],
        offEffect: { sup: -0.02, t: -3.1, kr: -0.14 },
        run: { s: 3.1, kr: 0.14, note: '4 delspørsmål' },
      }),
      step({
        id: 'deep',
        name: 'Les mange dokumenter og lag kildetabell',
        uses: 'digdir/deep-research@1',
        technique: 'deep-research',
        kind: 'technique',
        role: 'reader',
        onlyIn: ['deep'],
        line: 'Velger dokumenter, ber om godkjenning av prisen, leser med seks lesere samtidig og kontrollerer hver celle.',
        run: {
          s: 370,
          kr: 38.4,
          note: '96 dokumenter lest, 240 celler kontrollert',
          sources: 96,
        },
      }),
      step({
        id: 'research',
        name: 'Søk, les og skriv svaret med kilder',
        uses: 'digdir/agent@3',
        technique: 'agent',
        kind: 'technique',
        role: 'agent',
        line: 'Digdirs agent søker og leser i runder og skriver svaret med kilder selv. KA velger de byttbare stegene.',
        fills: {
          afterTools: 'inj',
          roundCheck: '',
          context: 'led',
          stopRule: 'plan',
          verifier: 'vc',
        },
        offIn: ['deep'],
      }),
      step({
        id: 'remember',
        name: 'Lagre kildene i samtalen',
        uses: 'memory@1',
        kind: 'memory',
        line: 'Lagrer de siterte kildene, så oppfølgingsspørsmål kan bruke dem.',
        offEffect: { sup: -0.01, t: -0.1 },
        run: { s: 0.1, kr: 0, note: '9 kilder lagret' },
      }),
      step({
        id: 'suggest',
        name: 'Foreslå oppfølgingsspørsmål',
        uses: 'digdir/follow-ups@1',
        kind: 'model',
        role: 'router',
        line: 'Foreslår tre oppfølgingsspørsmål under svaret.',
        offIn: ['fast'],
        offEffect: { t: -1.4, kr: -0.03 },
        run: { s: 1.4, kr: 0.03, note: '3 forslag' },
      }),
      reply({ s: 0.1, kr: 0, note: '9 kilder sitert', sources: 9 }),
    ],
  },
  {
    id: 'agent',
    name: 'Agent',
    line: 'Modellen søker og leser i runder og skriver svaret med kilder selv.',
    owner: 'digdir',
    version: 3,
    purpose: 'answer',
    trigger: 'question',
    output: 'answer',
    presets: [
      { id: 'thorough', name: 'Grundig', line: 'Anbefalt', budget: '60 s, 4 kr' },
      {
        id: 'fast',
        name: 'Rask',
        line: 'Færre runder, mindre modell',
        budget: '20 s, 1,50 kr',
      },
    ],
    slots: ['afterTools', 'roundCheck', 'context', 'stopRule', 'verifier'],
    testSet: 'digdir/agent-smoke@2',
    testCases: 24,
    baseline: {
      thorough: { sup: 0.89, prec: 0.93, t: 28, kr: 2.1 },
      fast: { sup: 0.84, prec: 0.89, t: 8, kr: 0.6 },
    },
    versions: [
      v(1, 200, 'Første versjon'),
      v(2, 90, 'Verktøy kjøres samtidig'),
      v(3, 12, 'Agent-løkka åpnet i steg, noen byttbare'),
    ],
    steps: [...agentSteps(), reply({ s: 0.1, kr: 0, note: '7 kilder sitert', sources: 7 })],
  },
  {
    id: 'sparring',
    name: 'Sparring',
    line: 'Svarer raskt eller grundig, viser en plan ved brede spørsmål og kan skrive om svaret.',
    owner: 'digdir',
    version: 1,
    purpose: 'answer',
    trigger: 'question',
    output: 'answer',
    presets: [
      { id: 'thorough', name: 'Grundig', line: 'Anbefalt', budget: '60 s, 4 kr' },
      { id: 'fast', name: 'Rask', line: 'Færre søk, mindre modell', budget: '15 s, 1 kr' },
    ],
    slots: ['verifier', 'roundCheck', 'context', 'afterTools'],
    testSet: 'digdir/agent-smoke@2',
    testCases: 24,
    baseline: {
      thorough: { sup: 0.89, prec: 0.93, t: 26, kr: 2 },
      fast: { sup: 0.84, prec: 0.89, t: 7, kr: 0.5 },
    },
    versions: [v(1, 5, 'Første versjon')],
    steps: [
      step({
        id: 'route',
        name: 'Vis en plan ved brede spørsmål',
        uses: 'plan@1',
        kind: 'model',
        role: 'planner',
        line: 'Ved brede spørsmål viser den planen først, og personen kan endre den før svaret.',
        run: { s: 1.4, kr: 0.05, note: 'smalt spørsmål: svarer direkte' },
      }),
      step({
        id: 'refine',
        name: 'Skriv om svaret uten nytt søk',
        uses: 'refine@1',
        kind: 'model',
        role: 'writer',
        line: 'Kjører bare når personen ber om et kortere eller annerledes svar.',
        run: { s: 0, kr: 0, note: 'hoppet over: nytt spørsmål' },
      }),
      ...agentSteps(),
      reply({ s: 0.1, kr: 0, note: '6 kilder sitert', sources: 6 }),
    ],
  },
  {
    id: 'scope-router',
    name: 'Ruter',
    line: 'Sorterer spørsmålet i klasser, så tjenesten kan svare riktig uten å søke unødig.',
    owner: 'digdir',
    version: 2,
    purpose: 'part',
    trigger: 'question',
    output: 'fields',
    presets: standard('1 s, 0,02 kr'),
    testSet: 'digdir/router-smoke@1',
    testCases: 60,
    baseline: { standard: { sup: 0.97, prec: 0.97, t: 0.9, kr: 0.02 } },
    versions: [v(1, 160, 'Første versjon'), v(2, 40, 'Egen klasse for faktasjekk')],
    steps: [
      step({
        id: 'read',
        name: 'Les spørsmålet og samtalen',
        uses: 'code@1 messages',
        kind: 'code',
        run: { s: 0.05, kr: 0, note: '2 tidligere svar' },
      }),
      step({
        id: 'classify',
        name: 'Velg klasse',
        uses: 'generate@1',
        kind: 'model',
        role: 'router',
        line: 'Velger én av seks klasser. Ved feil: vanlig spørsmål.',
        run: { s: 0.8, kr: 0.02, note: 'klasse: vanlig spørsmål' },
      }),
    ],
  },
  {
    id: 'verify-claims',
    name: 'Verifikator',
    line: 'Deler svaret i påstander og sjekker hver mot kildene.',
    owner: 'digdir',
    version: 2,
    purpose: 'part',
    trigger: 'api',
    output: 'fields',
    presets: standard('8 s, 0,40 kr'),
    testSet: 'digdir/verify-smoke@2',
    testCases: 40,
    baseline: { standard: { sup: 0.93, prec: 0.95, t: 6, kr: 0.38 } },
    versions: [v(1, 150, 'Første versjon'), v(2, 30, 'Delvis støtte merkes som hull')],
    steps: [
      step({
        id: 'split',
        name: 'Del svaret i påstander',
        uses: 'digdir/nb-claim-splitter@1',
        kind: 'ownCode',
        tier: 2,
        run: { s: 0.3, kr: 0, note: '14 påstander', claims: 14 },
      }),
      step({
        id: 'each',
        name: 'For hver påstand',
        kind: 'forEach',
        control: 'forEach',
        steps: [
          step({
            id: 'judge',
            name: 'Vurder støtte i kilden',
            uses: 'generate@1',
            kind: 'model',
            role: 'judge',
            run: { s: 5.6, kr: 0.36, note: '13 støttet, 1 delvis', claims: 14 },
          }),
        ],
      }),
      step({
        id: 'mark',
        name: 'Merk påstander uten støtte',
        uses: 'code@1 cited',
        kind: 'code',
        run: { s: 0.1, kr: 0, note: '1 merket' },
      }),
    ],
  },
  {
    id: 'fact-check',
    name: 'Faktasjekk',
    line: 'Sjekker påstander brukeren limer inn mot kildene, én for én.',
    owner: 'digdir',
    version: 2,
    purpose: 'check',
    trigger: 'question',
    output: 'table',
    presets: standard('15 s, 1 kr'),
    testSet: 'digdir/fact-check-smoke@1',
    testCases: 30,
    baseline: { standard: { sup: 0.9, prec: 0.92, t: 12, kr: 0.9 } },
    versions: [v(2, 55, 'Søker per påstand')],
    steps: [
      step({
        id: 'split',
        name: 'Del teksten i påstander',
        uses: 'digdir/nb-claim-splitter@1',
        kind: 'ownCode',
        tier: 2,
        run: { s: 0.3, kr: 0, note: '6 påstander', claims: 6 },
      }),
      step({
        id: 'each',
        name: 'For hver påstand, samtidig',
        kind: 'forEach',
        control: 'forEach',
        steps: [
          step({
            id: 'search',
            name: 'Søk etter kilder',
            uses: 'retrieve@1',
            kind: 'search',
            run: { s: 2.4, kr: 0.02, note: '6 søk', sources: 22 },
          }),
          step({
            id: 'judge',
            name: 'Vurder påstanden',
            uses: 'generate@1',
            kind: 'model',
            role: 'judge',
            run: { s: 8.1, kr: 0.8, note: '4 støttet, 1 delvis, 1 uten kilde', claims: 6 },
          }),
        ],
      }),
      finish('Lever oversikten', { s: 0.1, kr: 0, note: 'oversikt med 6 påstander', sources: 11 }),
    ],
  },
  {
    id: 'svar-fra-dokumenter',
    name: 'Svar fra dokumenter',
    line: 'Ett søk, rangering og ett svar med kildehenvisninger.',
    owner: 'digdir',
    version: 1,
    purpose: 'answer',
    trigger: 'question',
    output: 'answer',
    presets: [
      { id: 'standard', name: 'Standard', line: 'Anbefalt', budget: '20 s, 0,60 kr' },
      { id: 'fast', name: 'Rask', line: 'Mindre modell, færre treff', budget: '8 s, 0,20 kr' },
    ],
    slots: ['rewrite', 'rank'],
    testSet: 'digdir/rag-smoke@1',
    testCases: 30,
    baseline: {
      standard: { sup: 0.86, prec: 0.92, t: 6, kr: 0.4 },
      fast: { sup: 0.82, prec: 0.9, t: 3, kr: 0.15 },
    },
    versions: [v(1, 70, 'Laget fra strategien rag-single-shot')],
    steps: [
      step({ id: 'query', name: 'Gjør spørsmålet søkbart', kind: 'slot', slot: 'rewrite' }),
      step({
        id: 'search',
        name: 'Søk i kildene',
        uses: 'retrieve@1',
        kind: 'search',
        settings: [
          {
            key: 'k',
            label: 'Antall treff',
            value: 40,
            recommended: 40,
            min: 5,
            max: 200,
            hint: 'Flere treff: bedre dekning, litt tregere.',
          },
        ],
        run: { s: 1.2, kr: 0.01, note: '40 treff', sources: 40 },
      }),
      step({ id: 'rank', name: 'Ranger treffene', kind: 'slot', slot: 'rank' }),
      step({
        id: 'write',
        name: 'Skriv svaret med kilder',
        uses: 'generate@1',
        kind: 'model',
        role: 'writer',
        run: { s: 4.1, kr: 0.36, note: '6 påstander', claims: 6 },
      }),
      reply({ s: 0.1, kr: 0, note: '5 kilder sitert', sources: 5 }),
    ],
  },
  {
    id: 'deep-research',
    name: 'Dyp research',
    line: 'Leser mange dokumenter, lager en kildetabell og kontrollerer hver celle.',
    owner: 'digdir',
    version: 1,
    purpose: 'answer',
    trigger: 'question',
    output: 'table',
    presets: standard('15 min, 60 kr'),
    testSet: 'digdir/deep-smoke@1',
    testCases: 8,
    baseline: { standard: { sup: 0.93, prec: 0.95, t: 370, kr: 38 } },
    versions: [v(1, 20, 'Første versjon')],
    steps: [
      step({
        id: 'pick',
        name: 'Velg dokumenter',
        uses: 'retrieve@1 outline',
        kind: 'search',
        run: { s: 6, kr: 0.1, note: '96 dokumenter valgt', sources: 96 },
      }),
      step({
        id: 'price',
        name: 'Be om godkjenning av prisen',
        uses: 'ask@1',
        kind: 'human',
        run: { s: 0, kr: 0, note: 'godkjent, anslag 40 kr' },
      }),
      step({
        id: 'readers',
        name: 'Les dokumentene, seks samtidig',
        kind: 'forEach',
        control: 'forEach',
        steps: [
          step({
            id: 'read',
            name: 'Les og fyll ut tabellraden',
            uses: 'generate@1',
            kind: 'model',
            role: 'reader',
            run: { s: 310, kr: 30.2, note: '96 rader' },
          }),
        ],
      }),
      step({
        id: 'check',
        name: 'Kontroller hver celle',
        uses: 'digdir/verify-claims@2',
        technique: 'verify-claims',
        kind: 'technique',
        role: 'judge',
        run: { s: 54, kr: 8.1, note: '240 celler kontrollert', claims: 240 },
      }),
      finish('Lever tabellen med kilder', {
        s: 0.1,
        kr: 0,
        note: 'tabell med 96 kilder',
        sources: 96,
      }),
    ],
  },
  {
    id: 'hent-ut-felter',
    name: 'Hent ut felter',
    line: 'Leser et dokument, fyller ut skjemaet med kilde for hvert felt og sender det til saksystemet.',
    owner: 'digdir',
    version: 3,
    purpose: 'documents',
    trigger: 'document',
    output: 'system',
    presets: [
      { id: 'standard', name: 'Standard', line: 'Anbefalt', budget: '15 s, 0,30 kr' },
      {
        id: 'fast',
        name: 'Rask',
        line: 'Mindre modell, ingen ny runde',
        budget: '5 s, 0,08 kr',
      },
    ],
    testSet: 'digdir/extract-smoke@2',
    testCases: 40,
    baseline: {
      standard: { sup: 0.95, prec: 0.96, t: 11, kr: 0.22 },
      fast: { sup: 0.9, prec: 0.93, t: 4, kr: 0.07 },
    },
    versions: [
      v(1, 120, 'Første versjon'),
      v(2, 18, 'Ny runde for felt som mangler'),
      v(3, 6, 'Manuell sjekk ved mangler, og sending til saksystemet'),
    ],
    steps: [
      step({
        id: 'read',
        name: 'Les dokumentet',
        uses: 'retrieve@1 document',
        kind: 'search',
        line: 'Leser alle sidene og vedleggene i dokumentet som kom inn.',
        run: { s: 1.2, kr: 0.01, note: '4 sider, 2 vedlegg', sources: 6 },
      }),
      step({
        id: 'ocr',
        name: 'Tekstgjenkjenning for skannede sider',
        uses: 'digdir/ocr@2',
        stepRef: 'ocr',
        kind: 'tool',
        line: 'Kjører bare på sider uten tekstlag.',
        offIn: ['fast'],
        run: { s: 2.4, kr: 0.02, note: '3 skannede sider' },
      }),
      step({
        id: 'fill',
        name: 'Hent ut felter mot skjemaet',
        uses: 'generate@1',
        kind: 'model',
        role: 'writer',
        line: 'Fyller ut feltene etter skjemaet til tjenesten, med utdrag for hvert felt.',
        run: { s: 4.2, kr: 0.16, note: '4 av 4 felt fylt', claims: 4 },
      }),
      step({
        id: 'validate',
        name: 'Valider feltene',
        uses: 'code@1 validate',
        kind: 'code',
        line: 'Sjekker format, beløp og organisasjonsnummer mot Enhetsregisteret.',
        run: { s: 0.3, kr: 0, note: '1 felt feil format' },
      }),
      step({
        id: 'retry',
        name: 'Prøv igjen for felt som mangler',
        kind: 'repeat',
        control: 'repeat',
        offIn: ['fast'],
        settings: [
          {
            key: 'maxRounds',
            label: 'Høyst antall runder',
            value: 2,
            recommended: 2,
            min: 0,
            max: 5,
            hint: 'Flere runder: færre tomme felt, litt dyrere.',
          },
        ],
        steps: [
          step({
            id: 'refill',
            name: 'Les rundt feltet og fyll ut på nytt',
            uses: 'generate@1',
            kind: 'model',
            role: 'writer',
            run: { s: 2.1, kr: 0.05, note: '1 felt rettet' },
          }),
        ],
      }),
      step({
        id: 'by-result',
        name: 'Avhengig av resultatet',
        kind: 'branch',
        control: 'branch',
        cases: [
          {
            when: 'mangler felt eller usikker',
            does: 'Til manuell sjekk hos saksbehandler',
            waits: true,
          },
        ],
        elseLine: 'Alle felt er sikre: sendes videre',
      }),
      step({
        id: 'send',
        name: 'Send til saksystemet',
        uses: 'org/saksystem-arkiv@1',
        stepRef: 'case-system',
        kind: 'external',
        line: 'Oppretter saken og legger feltene på den.',
        run: { s: 0.6, kr: 0, note: 'sak 26/04112 opprettet' },
      }),
      finish('Lever feltene med kilde', { s: 0.05, kr: 0, note: '4 felt med kilde', sources: 4 }),
    ],
  },
  {
    id: 'sorter-post',
    name: 'Sorter innkommende post',
    line: 'Finner saksområde og mottaker for hvert brev, begrunner valget og ruter det videre.',
    owner: 'digdir',
    version: 2,
    purpose: 'route',
    trigger: 'document',
    output: 'system',
    presets: [
      { id: 'standard', name: 'Standard', line: 'Anbefalt', budget: '6 s, 0,05 kr' },
      { id: 'fast', name: 'Rask', line: 'Mindre modell, uten begrunnelse', budget: '2 s, 0,01 kr' },
    ],
    testSet: 'digdir/post-sorting@2',
    testCases: 200,
    baseline: {
      standard: { sup: 0.94, prec: 0.95, t: 4.6, kr: 0.04 },
      fast: { sup: 0.89, prec: 0.92, t: 1.8, kr: 0.01 },
    },
    versions: [v(1, 140, 'Første versjon'), v(2, 25, 'Lav sikkerhet går til postmottaket')],
    steps: [
      step({
        id: 'read',
        name: 'Les brevet',
        uses: 'retrieve@1 document',
        kind: 'search',
        line: 'Leser brevet og vedleggene, med tekstgjenkjenning ved behov.',
        run: { s: 1.1, kr: 0.01, note: '2 sider' },
      }),
      step({
        id: 'classify',
        name: 'Klassifiser saksområde',
        uses: 'digdir/classify@2',
        stepRef: 'classify',
        kind: 'model',
        role: 'router',
        line: 'Velger ett av 14 saksområder fra arkivplanen.',
        run: { s: 0.9, kr: 0.02, note: 'tilskudd, sikkerhet 0,93' },
      }),
      step({
        id: 'recipient',
        name: 'Finn mottaker',
        uses: 'tool@1 org/organisasjonskart@1',
        kind: 'tool',
        line: 'Slår opp enhet og saksbehandler i organisasjonskartet.',
        run: { s: 0.4, kr: 0, note: 'Seksjon for tilskudd' },
      }),
      step({
        id: 'reason',
        name: 'Begrunn valget',
        uses: 'generate@1',
        kind: 'model',
        role: 'router',
        line: 'Én setning med henvisning til avsnittet i brevet.',
        offIn: ['fast'],
        run: { s: 1.2, kr: 0.01, note: '1 setning', claims: 1 },
      }),
      step({
        id: 'by-certainty',
        name: 'Avhengig av sikkerhet',
        kind: 'branch',
        control: 'branch',
        cases: [
          {
            when: 'sikkerhet under 0,8',
            does: 'Til postmottaket for manuell sortering',
            waits: true,
          },
        ],
        elseLine: 'Sikker nok: rutes direkte',
      }),
      step({
        id: 'route',
        name: 'Rut til mottaker',
        uses: 'org/saksystem-arkiv@1',
        stepRef: 'case-system',
        kind: 'external',
        line: 'Journalfører brevet og fordeler det i saksystemet.',
        run: { s: 0.6, kr: 0, note: 'fordelt til Seksjon for tilskudd' },
      }),
      finish('Lever sorteringen', { s: 0.05, kr: 0, note: 'saksområde, mottaker og begrunnelse' }),
    ],
  },
  {
    id: 'oppsummer-mote',
    name: 'Oppsummer møte',
    line: 'Transkriberer opptaket og lager referat med vedtak og oppgaver.',
    owner: 'digdir',
    version: 1,
    purpose: 'write',
    trigger: 'document',
    output: 'file',
    presets: [
      { id: 'standard', name: 'Standard', line: 'Fullt referat', budget: '4 min, 3 kr' },
      {
        id: 'short',
        name: 'Kort referat',
        line: 'Bare vedtak og oppgaver',
        budget: '2 min, 1,50 kr',
      },
    ],
    testSet: 'digdir/meeting-notes@1',
    testCases: 12,
    baseline: {
      standard: { sup: 0.9, prec: 0.92, t: 150, kr: 2.6 },
      short: { sup: 0.92, prec: 0.94, t: 110, kr: 1.4 },
    },
    versions: [v(1, 35, 'Første versjon')],
    steps: [
      step({
        id: 'transcribe',
        name: 'Transkriber lyden',
        uses: 'digdir/transcribe@1.4',
        stepRef: 'transcribe',
        kind: 'tool',
        role: 'transcriber',
        line: 'Norsk tale til tekst med tidskoder, i Norge.',
        run: { s: 95, kr: 1.2, note: '58 min lyd' },
      }),
      step({
        id: 'speakers',
        name: 'Skill talerne',
        uses: 'digdir/diarize@1',
        kind: 'tool',
        run: { s: 8, kr: 0.05, note: '6 talere' },
      }),
      step({
        id: 'chunks',
        name: 'Del i bolker etter tema',
        uses: 'generate@1',
        kind: 'model',
        role: 'router',
        line: 'Følger sakslisten når den finnes.',
        run: { s: 3.2, kr: 0.06, note: '7 bolker' },
      }),
      step({
        id: 'each',
        name: 'For hver bolk, samtidig',
        kind: 'forEach',
        control: 'forEach',
        offIn: ['short'],
        steps: [
          step({
            id: 'summarise',
            name: 'Oppsummer bolken',
            uses: 'generate@1',
            kind: 'model',
            role: 'writer',
            run: { s: 14, kr: 0.7, note: '7 avsnitt', claims: 21 },
          }),
        ],
      }),
      step({
        id: 'decisions',
        name: 'Lag vedtaksliste',
        uses: 'generate@1',
        kind: 'model',
        role: 'writer',
        line: 'Bare det som ble vedtatt, med tidskode.',
        run: { s: 6, kr: 0.2, note: '4 vedtak', claims: 4 },
      }),
      step({
        id: 'tasks',
        name: 'Lag oppgaver med ansvarlig og frist',
        uses: 'generate@1',
        kind: 'model',
        role: 'writer',
        run: { s: 5, kr: 0.15, note: '9 oppgaver' },
      }),
      step({
        id: 'check',
        name: 'Sjekk mot transkripsjonen',
        uses: 'digdir/verify-claims@2',
        technique: 'verify-claims',
        kind: 'technique',
        role: 'judge',
        run: { s: 12, kr: 0.4, note: '34 påstander, 33 støttet', claims: 34 },
      }),
      finish('Lever referatet som dokument', { s: 0.4, kr: 0, note: 'referat.docx, 3 sider' }),
    ],
  },
  {
    id: 'klarsprak',
    name: 'Skriv om til klarspråk',
    line: 'Vurderer teksten mot klarspråkreglene, foreslår endringer og viser forskjellen.',
    owner: 'digdir',
    version: 2,
    purpose: 'write',
    trigger: 'api',
    output: 'file',
    presets: [
      { id: 'standard', name: 'Standard', line: 'Vurdering og forslag', budget: '20 s, 0,40 kr' },
      { id: 'review', name: 'Bare vurdering', line: 'Ingen omskriving', budget: '6 s, 0,10 kr' },
    ],
    testSet: 'digdir/klarsprak@2',
    testCases: 50,
    baseline: {
      standard: { sup: 0.93, prec: 0.95, t: 16, kr: 0.34 },
      review: { sup: 0.95, prec: 0.96, t: 5, kr: 0.08 },
    },
    versions: [v(1, 80, 'Første versjon'), v(2, 14, 'Sjekker at meningen er lik')],
    steps: [
      step({
        id: 'read',
        name: 'Les teksten',
        uses: 'code@1 template',
        kind: 'code',
        run: { s: 0.05, kr: 0, note: '14 avsnitt' },
      }),
      step({
        id: 'rules',
        name: 'Vurder mot klarspråkreglene',
        uses: 'digdir/klarsprak-rules@2',
        kind: 'model',
        role: 'judge',
        line: 'Sjekker tolv regler: lange setninger, passiv, fagord, substantivsyke og mer.',
        run: { s: 4.2, kr: 0.07, note: '23 funn i 9 avsnitt' },
      }),
      step({
        id: 'each',
        name: 'For hvert avsnitt med funn',
        kind: 'forEach',
        control: 'forEach',
        offIn: ['review'],
        steps: [
          step({
            id: 'suggest',
            name: 'Foreslå ny tekst',
            uses: 'generate@1',
            kind: 'model',
            role: 'writer',
            run: { s: 7.1, kr: 0.2, note: '9 forslag' },
          }),
          step({
            id: 'same',
            name: 'Sjekk at meningen er lik',
            uses: 'generate@1',
            kind: 'model',
            role: 'judge',
            run: { s: 3.4, kr: 0.06, note: '1 forslag forkastet' },
          }),
        ],
      }),
      step({
        id: 'diff',
        name: 'Vis forskjellen',
        uses: 'code@1 diff',
        stepRef: 'diff',
        kind: 'code',
        run: { s: 0.1, kr: 0, note: '8 endringer' },
      }),
      finish('Lever forslag med forskjell', { s: 0.1, kr: 0, note: 'forslag.docx med sporing' }),
    ],
  },
  {
    id: 'sammenlign',
    name: 'Sammenlign dokumenter',
    line: 'Finner endringene mellom to versjoner og vurderer hva hver endring betyr.',
    owner: 'digdir',
    version: 1,
    purpose: 'check',
    trigger: 'api',
    output: 'table',
    presets: standard('40 s, 0,80 kr'),
    testSet: 'digdir/compare@1',
    testCases: 20,
    baseline: { standard: { sup: 0.92, prec: 0.94, t: 32, kr: 0.7 } },
    versions: [v(1, 28, 'Første versjon')],
    steps: [
      step({
        id: 'read',
        name: 'Les begge versjonene',
        uses: 'retrieve@1 document',
        kind: 'search',
        run: { s: 1.8, kr: 0.01, note: '2 × 22 sider', sources: 2 },
      }),
      step({
        id: 'diff',
        name: 'Finn endringene',
        uses: 'code@1 diff',
        stepRef: 'diff',
        kind: 'code',
        line: 'Avsnitt for avsnitt, flyttet tekst gjenkjennes.',
        run: { s: 0.3, kr: 0, note: '31 endringer' },
      }),
      step({
        id: 'group',
        name: 'Grupper endringene',
        uses: 'generate@1',
        kind: 'model',
        role: 'router',
        run: { s: 2.4, kr: 0.04, note: '12 grupper' },
      }),
      step({
        id: 'each',
        name: 'For hver endring, samtidig',
        kind: 'forEach',
        control: 'forEach',
        steps: [
          step({
            id: 'impact',
            name: 'Vurder betydning',
            uses: 'generate@1',
            kind: 'model',
            role: 'judge',
            line: 'Språklig, rettslig, økonomisk eller frist.',
            run: { s: 24, kr: 0.6, note: '3 rettslige, 2 økonomiske', claims: 12 },
          }),
        ],
      }),
      step({
        id: 'table',
        name: 'Lag oversikt sortert etter betydning',
        uses: 'code@1 table',
        kind: 'code',
        run: { s: 0.1, kr: 0, note: '12 rader' },
      }),
      finish('Lever tabellen', { s: 0.05, kr: 0, note: 'tabell med 12 rader', sources: 2 }),
    ],
  },
  {
    id: 'arkiv-gjennomgang',
    name: 'Gå gjennom arkiv i bakgrunnen',
    line: 'Klassifiserer og henter ut nøkkelfelt fra hvert nye dokument, og samler alt i en tabell.',
    owner: 'digdir',
    version: 1,
    purpose: 'background',
    trigger: 'schedule',
    output: 'table',
    presets: [
      { id: 'standard', name: 'Natt', line: 'Liten modell, 8 samtidig', budget: '2 t, 40 kr' },
      { id: 'thorough', name: 'Grundig', line: 'Større modell og kontroll', budget: '5 t, 160 kr' },
    ],
    testSet: 'digdir/archive-sample@1',
    testCases: 100,
    baseline: {
      standard: { sup: 0.9, prec: 0.92, t: 5400, kr: 32 },
      thorough: { sup: 0.95, prec: 0.96, t: 14400, kr: 140 },
    },
    versions: [v(1, 40, 'Første versjon')],
    steps: [
      step({
        id: 'find',
        name: 'Finn nye dokumenter siden forrige kjøring',
        uses: 'retrieve@1 filters',
        kind: 'search',
        run: { s: 4, kr: 0, note: '1 840 dokumenter', sources: 1840 },
      }),
      step({
        id: 'approve',
        name: 'Be om godkjenning over 5 000 dokumenter',
        uses: 'ask@1',
        stepRef: 'approve-price',
        kind: 'human',
        run: { s: 0, kr: 0, note: 'ikke nødvendig' },
      }),
      step({
        id: 'each',
        name: 'For hvert dokument, 8 samtidig',
        kind: 'forEach',
        control: 'forEach',
        steps: [
          step({
            id: 'classify',
            name: 'Klassifiser',
            uses: 'digdir/classify@2',
            stepRef: 'classify',
            kind: 'model',
            role: 'router',
            run: { s: 1900, kr: 9.2, note: '1 840 klassifisert' },
          }),
          step({
            id: 'extract',
            name: 'Hent ut nøkkelfelt',
            uses: 'generate@1',
            kind: 'model',
            role: 'writer',
            run: { s: 3300, kr: 22, note: '7 360 felt' },
          }),
        ],
      }),
      step({
        id: 'table',
        name: 'Samle i tabell',
        uses: 'org/tabell-pandas@1',
        stepRef: 'pandas-table',
        kind: 'ownCode',
        tier: 3,
        run: { s: 6, kr: 0.32, note: '1 840 rader' },
      }),
      step({
        id: 'store',
        name: 'Lagre tabellen i dokumentsamlingen',
        uses: 'tool@1 datasets',
        kind: 'tool',
        run: { s: 2, kr: 0, note: 'arkiv-2026-12.xlsx' },
      }),
      finish('Lever tabell og varsel', { s: 0.1, kr: 0, note: 'varsel til 2 personer' }),
    ],
  },
  {
    id: 'svarbrev',
    name: 'Utkast til svarbrev',
    line: 'Henter saken, finner regelverket og skriver et utkast som saksbehandler godkjenner.',
    owner: 'digdir',
    version: 1,
    purpose: 'write',
    trigger: 'api',
    output: 'file',
    presets: standard('45 s, 1,20 kr'),
    slots: ['rank', 'verifier'],
    testSet: 'digdir/letters@1',
    testCases: 25,
    baseline: { standard: { sup: 0.92, prec: 0.94, t: 38, kr: 1.1 } },
    versions: [v(1, 10, 'Første versjon')],
    steps: [
      step({
        id: 'case',
        name: 'Hent saken',
        uses: 'org/saksystem-hent@1',
        stepRef: 'case-fetch',
        kind: 'external',
        run: { s: 0.9, kr: 0, note: '6 dokumenter i saken', sources: 6 },
      }),
      step({
        id: 'law',
        name: 'Finn regelverket',
        uses: 'retrieve@1',
        kind: 'search',
        line: 'Søker i Lovdata og interne retningslinjer.',
        run: { s: 1.6, kr: 0.01, note: '30 treff', sources: 30 },
      }),
      step({ id: 'rank', name: 'Ranger treffene', kind: 'slot', slot: 'rank' }),
      step({
        id: 'draft',
        name: 'Skriv utkast til svarbrev',
        uses: 'generate@1',
        kind: 'model',
        role: 'writer',
        line: 'Følger brevmalen og henviser til paragraf og ledd.',
        run: { s: 14, kr: 0.5, note: '1 side', claims: 11 },
      }),
      step({
        id: 'plain',
        name: 'Klarspråk',
        uses: 'digdir/klarsprak@2',
        technique: 'klarsprak',
        kind: 'technique',
        role: 'writer',
      }),
      step({ id: 'verify', name: 'Kontroller henvisningene', kind: 'slot', slot: 'verifier' }),
      step({
        id: 'approve',
        name: 'Til saksbehandler for godkjenning',
        uses: 'ask@1 review',
        stepRef: 'manual-check',
        kind: 'human',
        run: { s: 0, kr: 0, note: 'venter på saksbehandler' },
      }),
      finish('Lever utkastet i saken', { s: 0.5, kr: 0, note: 'utkast lagt i sak 26/03977' }),
    ],
  },
];

export const prototypeServiceNames: Record<string, string> = {
  kunnskapsassistenten: 'Kunnskapsassistenten',
  personalhandboka: 'Personalhåndboka',
  soknadsuttrekk: 'Søknadsuttrekk',
  rapportassistenten: 'Rapportassistenten',
  postsortering: 'Postsortering',
  motereferat: 'Møtereferat',
  vedtaksutkast: 'Vedtaksutkast',
  'klarsprak-nettsider': 'Klarspråk for nettsidene',
  avtaleendringer: 'Endringer i avtaler',
  arkivgjennomgang: 'Arkivgjennomgang',
  'byggesak-veileder': 'Byggesaksveilederen',
};

export const seedAssignments = (): Record<string, { technique: string; preset: string }> => ({
  kunnskapsassistenten: { technique: 'ka-svar', preset: 'thorough' },
  personalhandboka: { technique: 'svar-fra-dokumenter', preset: 'standard' },
  soknadsuttrekk: { technique: 'hent-ut-felter', preset: 'standard' },
  postsortering: { technique: 'sorter-post', preset: 'standard' },
  motereferat: { technique: 'oppsummer-mote', preset: 'standard' },
  vedtaksutkast: { technique: 'svarbrev', preset: 'standard' },
  'klarsprak-nettsider': { technique: 'klarsprak', preset: 'standard' },
  avtaleendringer: { technique: 'sammenlign', preset: 'standard' },
  arkivgjennomgang: { technique: 'arkiv-gjennomgang', preset: 'standard' },
  rapportassistenten: { technique: 'agent', preset: 'thorough' },
  'byggesak-veileder': { technique: 'svar-fra-dokumenter', preset: 'standard' },
});

export const authRefs = [
  'maskinporten:testetaten:saksystem.read',
  'maskinporten:testetaten:saksystem.write',
  'keyvault:kv-testetaten/arkiv-api-token',
  'keyvault:kv-testetaten/orgkart-api-key',
  'entra:app-genki-testetaten',
];

export const slotInterfacesCopy: SlotInterfaceView[] = [
  {
    id: 'Verifier@1',
    title: { nb: 'Kontroll', en: 'Verifier' },
    options: [
      {
        ref: 'cascade-classic@1',
        title: { nb: 'Kildereparasjon som i dag', en: 'Citation repair as today' },
        honoured: true,
      },
      {
        ref: 'verify-claims-final@1',
        title: { nb: 'Én kontroll til slutt', en: 'One check at the end' },
        honoured: true,
      },
      { ref: 'empty@1', title: { nb: 'Ingen kontroll', en: 'No check' }, honoured: true },
    ],
  },
  {
    id: 'RoundCheck@1',
    title: { nb: 'Sjekk per runde', en: 'Check per round' },
    options: [
      {
        ref: 'cascade-classic@1',
        title: { nb: 'Lesedommer og grunnlagsdommer', en: 'Read judge and sufficiency judge' },
        honoured: true,
      },
      {
        ref: 'read-signal-judge@1',
        title: { nb: 'Bare lesedommer', en: 'Read judge only' },
        honoured: true,
      },
      {
        ref: 'sufficiency-gate@1',
        title: { nb: 'Bare grunnlagsdommer', en: 'Sufficiency judge only' },
        honoured: true,
      },
      {
        ref: 'empty@1',
        title: { nb: 'Ingen sjekk per runde', en: 'No check per round' },
        honoured: true,
      },
    ],
  },
  {
    id: 'StopRule@1',
    title: { nb: 'Stopperegel', en: 'Stop rule' },
    options: [
      {
        ref: 'model-answers@1',
        title: { nb: 'Stopp når modellen svarer', en: 'Stop when the model answers' },
        honoured: true,
      },
      {
        ref: 'plan-covered@1',
        title: { nb: 'Stopp når planen har kilder', en: 'Stop when the plan has sources' },
        honoured: true,
      },
    ],
  },
  {
    id: 'ContextPolicy@1',
    title: { nb: 'Kontekst', en: 'Context' },
    options: [
      { ref: 'keep-all@1', title: { nb: 'Behold alt', en: 'Keep everything' }, honoured: true },
      {
        ref: 'ledger@1',
        title: { nb: 'Tøm brukte svar', en: 'Clear used results' },
        honoured: false,
      },
    ],
  },
  {
    id: 'ToolResultFilter@1',
    title: { nb: 'Etter verktøy', en: 'After tools' },
    options: [
      {
        ref: 'untrusted-note@1',
        title: { nb: 'Merket som ikke-klarert', en: 'Marked as untrusted' },
        honoured: true,
      },
      {
        ref: 'injection-screen@1',
        title: { nb: 'Skjerm verktøysvar', en: 'Screen tool results' },
        honoured: false,
      },
    ],
  },
  {
    id: 'Reranker@1',
    title: { nb: 'Rangering', en: 'Ranking' },
    options: [
      { ref: 'rerank@1', title: { nb: 'Ranger treffene', en: 'Rank the results' }, honoured: true },
      {
        ref: 'service-reranker@1',
        title: { nb: 'Tjenestens rangering', en: "The service's ranking" },
        honoured: true,
      },
      { ref: 'no-reranker@1', title: { nb: 'Ingen rangering', en: 'No ranking' }, honoured: true },
    ],
  },
];

const agentIfaces: Record<string, string> = {
  verifier: 'Verifier@1',
  roundCheck: 'RoundCheck@1',
  stopRule: 'StopRule@1',
  context: 'ContextPolicy@1',
  afterTools: 'ToolResultFilter@1',
  reranker: 'Reranker@1',
};

const flowStepOf = (
  s: Step,
  at: (id: string) => Technique | undefined,
): Record<string, unknown> => {
  const base = { id: s.id, name: s.name };
  if (s.control === 'repeat' || s.control === 'parallel')
    return {
      ...base,
      repeat: { until: 'done', max: 10, steps: (s.steps ?? []).map((c) => flowStepOf(c, at)) },
    };
  if (s.control === 'forEach')
    return {
      ...base,
      forEach: { in: 'items', as: 'item', steps: (s.steps ?? []).map((c) => flowStepOf(c, at)) },
    };
  if (s.control === 'branch')
    return {
      ...base,
      switchOn: '{{ steps.route.label }}',
      cases: (s.cases ?? []).map((c, i) => ({
        when: c.when,
        steps: [{ id: `case-${i + 1}`, name: c.does, block: 'answer@1' }],
      })),
    };
  if (s.technique) {
    const sub = at(s.technique);
    return {
      ...base,
      subflow: `${s.technique}@${sub?.version ?? 1}`,
      ...(s.fills ? { fills: s.fills } : {}),
    };
  }
  if (s.slot)
    return {
      ...base,
      slot: {
        id: s.slot,
        iface: agentIfaces[s.slot] ?? prototypeSlotSpecs[s.slot]?.iface ?? 'Reranker@1',
        default: 'rerank@1',
      },
    };
  return { ...base, block: s.uses && /^[\w/-]+@\d+$/.test(s.uses) ? s.uses : 'model@1' };
};

interface MockTechnique {
  view: Technique;
  history: Technique[];
  archived?: boolean;
}

export interface TechniquesMockOptions {
  techniques?: Technique[];
  usedBy?: Record<string, { service: string; name: string }[]>;
}

export const techniquesMock = (options: TechniquesMockOptions = {}): MockHandler => {
  const records = new Map<string, MockTechnique>(
    (options.techniques ?? seedTechniques()).map((t) => [
      t.id,
      { view: structuredClone(t), history: [structuredClone(t)] },
    ]),
  );
  const usedByOf = (id: string) =>
    options.usedBy?.[id] ??
    Object.entries(seedAssignments())
      .filter(([, a]) => a.technique === id)
      .map(([service]) => ({ service, name: prototypeServiceNames[service] ?? service }));
  const at = (id: string) => records.get(id)?.view;
  const live = () => [...records.values()].filter((r) => !r.archived);

  const summary = (t: Technique) => {
    const digdir = t.owner === 'digdir';
    const o = parseOrigin(t.origin);
    const from = o ? at(o.id) : undefined;
    return {
      id: t.id,
      owner: digdir ? '991825827' : '310000000',
      publisher: digdir ? 'digdir' : 'own',
      name: t.name,
      description: t.line,
      purpose: t.purpose,
      trigger: t.trigger,
      output: t.output,
      version: t.version,
      updatedAt: t.versions.at(-1)?.at ?? new Date(0).toISOString(),
      reason: t.versions.at(-1)?.reason ?? '',
      ...(digdir ? {} : { updatedBy: t.versions.at(-1)?.by ?? '' }),
      ...(o
        ? {
            origin: {
              ref: `${o.id}@${o.version}`,
              id: o.id,
              version: o.version,
              ...(from && from.version > o.version ? { update: { version: from.version } } : {}),
            },
          }
        : {}),
      slots: t.slots ?? [],
      presets: t.presets.map((p, i) => ({
        id: p.id,
        title: { nb: p.name, en: dataEn[p.name] ?? p.name },
        ...(i === 0 ? { default: true } : {}),
      })),
      testSets: t.testSet ? [t.testSet] : [],
      usedBy: usedByOf(t.id).map((u) => ({ ...u, version: t.version })),
    };
  };
  const definitionOf = (t: Technique) => ({
    apiVersion: 'genai/v1',
    kind: 'StepFlow',
    metadata: { tenant: t.owner === 'digdir' ? '991825827' : '310000000', id: t.id, name: t.name },
    spec: {
      purpose: t.line || t.name,
      technique: { purpose: t.purpose, slots: t.slots ?? [], presets: [] },
      steps: t.steps.map((s) => flowStepOf(s, at)),
    },
  });
  const detail = (t: Technique) => {
    const flat = (steps: Step[]): Step[] => steps.flatMap((x) => [x, ...flat(x.steps ?? [])]);
    return {
      ...summary(t),
      latestVersion: records.get(t.id)?.view.version ?? t.version,
      definition: definitionOf(t),
      slotDetails: flat(t.steps)
        .filter((s) => s.slot)
        .map((s) => ({
          id: s.slot ?? '',
          iface: agentIfaces[s.slot ?? ''] ?? 'Reranker@1',
          open: true,
        })),
      guarantees: guaranteeNames.map((g) => g.id),
      prototype: t,
    };
  };
  const saved = (r: MockTechnique, next: Technique, reason: string) => {
    const version = r.view.version + 1;
    const view: Technique = {
      ...next,
      version,
      versions: [
        ...r.view.versions,
        { version, at: new Date().toISOString(), by: 'Kari Nordmann', reason },
      ],
    };
    r.view = view;
    r.history.push(structuredClone(view));
    return view;
  };

  return (req) => {
    const m = /^\/tenants\/[^/]+\/techniques(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(req.path);
    if (!m) return undefined;
    const id = m[1] ? decodeURIComponent(m[1]) : undefined;
    const action = m[2];
    if (id === 'slots' && req.method === 'GET')
      return req.json({ data: slotInterfacesCopy, guarantees: guaranteeNames.map((g) => g.id) });
    if (!id) {
      if (req.method === 'GET') return req.json({ data: live().map((r) => summary(r.view)) });
      if (req.method !== 'POST') return undefined;
      if (!req.reason) return req.reasonMissing();
      const body = req.body<{ id: string; name: string; from?: string }>();
      if (records.has(body.id))
        return req.json({ type: 'urn:genai:problem:technique-id-taken', status: 409 }, 409);
      const fromId = body.from?.split('@')[0];
      const from = fromId ? at(fromId) : undefined;
      if (body.from && !from) return req.notFound();
      const now = new Date().toISOString();
      const view: Technique = from
        ? {
            ...structuredClone(from),
            id: body.id,
            name: body.name,
            owner: 'org',
            version: 1,
            ...(from.owner === 'digdir'
              ? { origin: `digdir/${from.id}@${from.version}` }
              : from.origin
                ? { origin: from.origin }
                : {}),
            purpose: from.purpose === 'part' ? 'answer' : from.purpose,
            versions: [{ version: 1, at: now, by: 'Kari Nordmann', reason: req.reason }],
          }
        : {
            id: body.id,
            name: body.name,
            line: 'Ny teknikk.',
            owner: 'org',
            version: 1,
            purpose: 'answer',
            trigger: 'question',
            output: 'answer',
            presets: [{ id: 'standard', name: 'Standard', line: 'Anbefalt', budget: '20 s, 1 kr' }],
            testSet: '',
            testCases: 0,
            baseline: {},
            versions: [{ version: 1, at: now, by: 'Kari Nordmann', reason: req.reason }],
            steps: [
              {
                uid: newUid(),
                id: 'reply',
                name: 'Send svaret med kildeliste',
                uses: 'answer@1',
                kind: 'emit',
                locked: true,
              },
            ],
          };
      const r = { view, history: [structuredClone(view)] };
      records.set(view.id, r);
      return req.json(detail(view), 201);
    }
    const r = records.get(id);
    if (!r || r.archived) return req.notFound();
    if (!action) {
      if (req.method === 'GET') {
        const version = Number(req.url.searchParams.get('version') ?? r.view.version);
        const found = r.history.find((h) => h.version === version);
        return found ? req.json(detail(found)) : req.notFound();
      }
      if (r.view.owner === 'digdir' && req.method !== 'GET')
        return req.json({ type: 'urn:genai:problem:technique-digdir-read-only', status: 403 }, 403);
      if (!req.reason) return req.reasonMissing();
      if (req.method === 'PUT') {
        const match = new Headers(req.init?.headers).get('if-match')?.replaceAll('"', '');
        if (Number(match) !== r.view.version)
          return req.json({ type: 'urn:genai:problem:definition-stale', status: 409 }, 409);
        const body = req.body<{ definition: { prototype?: Technique } }>();
        return req.json(detail(saved(r, body.definition.prototype ?? r.view, req.reason)));
      }
      if (req.method === 'DELETE') {
        if (usedByOf(id).length)
          return req.json({ type: 'urn:genai:problem:technique-in-use', status: 409 }, 409);
        r.archived = true;
        return req.json({ id, archived: true, version: r.view.version });
      }
      return undefined;
    }
    if (action === 'versions' && req.method === 'GET')
      return req.json({
        data: r.view.versions.map((v) => ({
          version: v.version,
          at: v.at,
          reason: v.reason,
          ...(r.view.owner === 'digdir' ? {} : { by: v.by }),
        })),
      });
    if (req.method !== 'POST') return undefined;
    if (action === 'compile') {
      const body = req.body<{ preset?: string; fills?: Record<string, string> }>();
      const preset = r.view.presets.find((p) => p.id === body.preset) ?? r.view.presets[0];
      return req.json({
        config: { flow: `${id}@${r.view.version}`, ...(preset ? { preset: preset.id } : {}) },
        preset: { id: preset?.id ?? 'standard' },
        fills: body.fills ?? {},
        steps: definitionOf(r.view).spec.steps,
        skipped: [],
        agents: {},
        guarantees: guaranteeNames.map((g) => g.id),
      });
    }
    if (r.view.owner === 'digdir')
      return req.json({ type: 'urn:genai:problem:technique-digdir-read-only', status: 403 }, 403);
    if (!req.reason) return req.reasonMissing();
    if (action === 'rollback') {
      const { to } = req.body<{ to: number }>();
      const old = r.history.find((h) => h.version === to);
      if (!old) return req.notFound();
      if (to === r.view.version) return req.json({ status: 422 }, 422);
      return req.json(detail(saved(r, structuredClone(old), req.reason)));
    }
    if (action === 'update-from-origin') {
      const o = parseOrigin(r.view.origin);
      const from = o ? at(o.id) : undefined;
      if (!o || !from || from.version <= o.version)
        return req.json({ type: 'urn:genai:problem:technique-no-origin-update', status: 409 }, 409);
      return req.json(
        detail(
          saved(r, { ...r.view, origin: `${o.owner}/${from.id}@${from.version}` }, req.reason),
        ),
      );
    }
    return undefined;
  };
};

const parseOrigin = (origin: string | undefined) => {
  const m = origin ? /^(\w+)\/([^@]+)@(\d+)$/.exec(origin) : null;
  return m ? { owner: m[1] ?? '', id: m[2] ?? '', version: Number(m[3]) } : undefined;
};
