import type {
  RunChannel,
  TaskActor,
  TaskRow,
  TaskStatus,
  TaskTimeline,
  TimelineBlock,
  TimelineStep,
  TimelineStepState,
} from '../../types';

type Outcome =
  | 'answered'
  | 'not-covered'
  | 'follow-up'
  | 'cut-off'
  | 'deadline'
  | 'guardrail'
  | 'fallback'
  | 'slow'
  | 'cancelled'
  | 'waiting'
  | 'running';

interface Caller {
  channel: RunChannel;
  actor: TaskActor;
  frontend?: string;
  label: string;
}

interface Profile {
  service: string;
  name: string;
  tenant: string;
  version: number;
  trigger: string;
  model: string;
  modelLabel: string;
  residency: string;
  perWeekday: number;
  perWeekend: number;
  hours: [number, number];
  until?: number;
  inputTokens: [number, number];
  outputTokens: [number, number];
  microNokPerToken: number;
  seconds: [number, number];
  callers: Caller[];
  outcomes: [Outcome, number][];
  questions: string[];
  variants?: string[];
}

const person = (id: string, name: string, frontend?: string): Caller => ({
  channel: frontend ? 'interface' : 'api',
  actor: { kind: 'person', id: `employee:mock:${id}`, name },
  ...(frontend ? { frontend } : {}),
  label: frontend ? `${name} i intranettet` : `${name} via API`,
});

const key = (id: string, name: string): Caller => ({
  channel: 'api-key',
  actor: { kind: 'api-key', id: `api-key:${id}`, name },
  label: `Nøkkelen «${name}»`,
});

const system = (name: string, channel: RunChannel = 'api-key'): Caller => ({
  channel,
  actor: { kind: 'system', name },
  label: name,
});

const staff = [
  person('lise', 'Lise Dahl', 'intranettet'),
  person('ola', 'Ola Hansen'),
  person('per', 'Per Olsen', 'intranettet'),
  person('nina', 'Nina Berg', 'intranettet'),
  person('ingrid', 'Ingrid Berg'),
  person('jonas', 'Jonas Myhre', 'intranettet'),
  person('sara', 'Sara Lien', 'intranettet'),
  key('saksbehandling', 'Saksbehandling'),
];

export const exampleRunProfiles: Profile[] = [
  {
    service: 'rapportassistenten',
    name: 'Rapportassistenten',
    tenant: '999888777',
    version: 7,
    trigger: 'Chat',
    model: 'aivar/borealis-27b',
    modelLabel: 'Borealis-27B',
    residency: 'Norge',
    perWeekday: 16,
    perWeekend: 1,
    hours: [7, 17],
    inputTokens: [2800, 6400],
    outputTokens: [220, 720],
    microNokPerToken: 4.5,
    seconds: [2.4, 6.8],
    callers: staff,
    outcomes: [
      ['answered', 60],
      ['follow-up', 14],
      ['not-covered', 9],
      ['slow', 4],
      ['cut-off', 3],
      ['deadline', 3],
      ['guardrail', 2],
      ['fallback', 3],
      ['cancelled', 2],
    ],
    questions: [
      'Hva sier evalueringene om digital veiledning siden 2020?',
      'Hvilke tiltak for klarspråk ble vurdert som vellykkede?',
      'Finnes det evalueringer av saksbehandlingstid i tilskuddsordningene?',
      'Hva anbefalte evalueringen av fellesløsningene i 2023?',
      'Hvor ofte nevnes brukermedvirkning i rapportene?',
      'Hvilke funn gjentar seg om IT-anskaffelser?',
      'Hva er hovedfunnene om tilsyn med barnehager?',
      'Hvilke rapporter handler om kunstig intelligens i staten?',
      'Hva sa Riksrevisjonen om internkontroll i 2024?',
      'Hvilke virksomheter har evaluert hjemmekontor etter pandemien?',
      'Hvor mange evalueringer peker på mangelfull styring av digitaliseringsprosjekter?',
      'Hva er de vanligste anbefalingene om klagebehandling?',
    ],
  },
  {
    service: 'soknadsuttrekk',
    name: 'Søknadsuttrekk',
    tenant: '999888777',
    version: 4,
    trigger: 'Når et dokument kommer inn',
    model: 'aivar/qwen3-8',
    modelLabel: 'Qwen3-8B',
    residency: 'Norge',
    perWeekday: 9,
    perWeekend: 0,
    hours: [6, 20],
    inputTokens: [2200, 9800],
    outputTokens: [120, 260],
    microNokPerToken: 1.6,
    seconds: [1.8, 4.2],
    callers: [system('Mappen «Søknader»')],
    outcomes: [
      ['answered', 84],
      ['slow', 5],
      ['deadline', 4],
      ['fallback', 4],
      ['guardrail', 3],
    ],
    questions: [
      'Søknad_2026_1187.pdf',
      'Søknad om driftstilskudd, Fjellheim idrettslag.pdf',
      'Tilskudd til kulturtiltak, Sørbyen korps.pdf',
      'Søknad_2026_1201.pdf',
      'Søknad om prosjektmidler, Nordvik frivilligsentral.pdf',
      'Søknad_2026_1214 (skannet).pdf',
    ],
    variants: ['default', 'kort'],
  },
  {
    service: 'vedtaksutkast',
    name: 'Vedtaksutkast',
    tenant: '999888777',
    version: 7,
    trigger: 'Fra fagsystem',
    model: 'foundry-openai/gpt-4.1',
    modelLabel: 'GPT-4.1',
    residency: 'EU',
    perWeekday: 3,
    perWeekend: 0,
    hours: [8, 15],
    inputTokens: [18000, 46000],
    outputTokens: [1600, 4200],
    microNokPerToken: 62,
    seconds: [38, 140],
    callers: [key('saksbehandlingssystemet', 'Saksbehandlingssystemet')],
    outcomes: [
      ['answered', 62],
      ['waiting', 14],
      ['slow', 10],
      ['cut-off', 6],
      ['deadline', 4],
      ['cancelled', 4],
    ],
    questions: [
      'Sak 2026/1412: søknad om tilskudd til lokale kulturtiltak',
      'Sak 2026/1398: klage på avslag om driftstilskudd',
      'Sak 2026/1440: søknad om utsatt frist for rapportering',
      'Sak 2026/1377: søknad om tilskudd til inkluderingstiltak',
    ],
  },
  {
    service: 'nettsider-nynorsk',
    name: 'Nettsider på nynorsk',
    tenant: '999888777',
    version: 4,
    trigger: 'Etter tidsplan',
    model: 'aivar/borealis-27b',
    modelLabel: 'Borealis-27B',
    residency: 'Norge',
    perWeekday: 1,
    perWeekend: 1,
    hours: [2, 2],
    until: 1,
    inputTokens: [24000, 52000],
    outputTokens: [22000, 48000],
    microNokPerToken: 2.2,
    seconds: [95, 260],
    callers: [system('Tidsplan hver natt kl. 02.00', 'batch')],
    outcomes: [
      ['answered', 70],
      ['deadline', 20],
      ['fallback', 10],
    ],
    questions: ['Endrede sider siste døgn'],
  },
  {
    service: 'postsortering',
    name: 'Postsortering',
    tenant: '999888777',
    version: 3,
    trigger: 'Melding i køen «post-inn»',
    model: 'aivar/borealis-27b',
    modelLabel: 'Borealis-27B',
    residency: 'Norge',
    perWeekday: 12,
    perWeekend: 2,
    hours: [0, 23],
    inputTokens: [900, 3200],
    outputTokens: [40, 90],
    microNokPerToken: 2.2,
    seconds: [0.9, 2.6],
    callers: [system('Køen «post-inn»')],
    outcomes: [
      ['answered', 90],
      ['guardrail', 4],
      ['deadline', 3],
      ['fallback', 3],
    ],
    questions: [
      'Klage på vedtak om tilskudd, mottatt via eDialog',
      'Innsynsbegjæring i sak om tilsyn',
      'Spørsmål om frist for rapportering',
      'Melding om endret kontaktperson',
      'Faktura fra leverandør, feil mottaker',
    ],
  },
  {
    service: 'motereferat',
    name: 'Møtereferat',
    tenant: '999888777',
    version: 2,
    trigger: 'Når et dokument kommer inn',
    model: 'aivar/borealis-27b',
    modelLabel: 'Borealis-27B',
    residency: 'Norge',
    perWeekday: 2,
    perWeekend: 0,
    hours: [9, 16],
    inputTokens: [9000, 22000],
    outputTokens: [900, 1800],
    microNokPerToken: 2.2,
    seconds: [45, 180],
    callers: [system('Mappen «Teams-opptak»')],
    outcomes: [
      ['answered', 80],
      ['slow', 10],
      ['cut-off', 5],
      ['cancelled', 5],
    ],
    questions: [
      'Ledermøte uke 47.m4a',
      'Prosjektmøte nytt fagsystem.m4a',
      'Avdelingsmøte tilskudd.m4a',
      'Styringsgruppe digitalisering.m4a',
    ],
  },
  {
    service: 'byggesak-veileder',
    name: 'Byggesaksveilederen',
    tenant: '999777666',
    version: 3,
    trigger: 'Chat',
    model: 'aivar/borealis-27b',
    modelLabel: 'Borealis-27B',
    residency: 'Norge',
    perWeekday: 11,
    perWeekend: 4,
    hours: [7, 22],
    inputTokens: [2400, 5200],
    outputTokens: [180, 520],
    microNokPerToken: 4.5,
    seconds: [2.1, 5.4],
    callers: [system('Innbygger på nettsiden', 'interface')],
    outcomes: [
      ['answered', 66],
      ['follow-up', 14],
      ['not-covered', 12],
      ['guardrail', 4],
      ['deadline', 4],
    ],
    questions: [
      'Må jeg søke for å bygge en garasje på 40 kvadratmeter?',
      'Hvor nær nabogrensen kan jeg sette opp en levegg?',
      'Hva koster det å søke om bruksendring?',
      'Trenger jeg ansvarlig søker for å bygge terrasse?',
      'Hvor lang er saksbehandlingstiden for byggesøknader nå?',
    ],
  },
  {
    service: 'arsrapport-analyse',
    name: 'Årsrapportanalyse',
    tenant: '999666555',
    version: 5,
    trigger: 'Samlet jobb',
    model: 'foundry-openai/gpt-4.1-mini',
    modelLabel: 'GPT-4.1 mini',
    residency: 'EU',
    perWeekday: 4,
    perWeekend: 0,
    hours: [8, 16],
    inputTokens: [12000, 30000],
    outputTokens: [700, 1400],
    microNokPerToken: 9,
    seconds: [12, 40],
    callers: [person('ahmed', 'Ahmed Rahimi'), person('tone', 'Tone Bakke')],
    outcomes: [
      ['answered', 85],
      ['slow', 8],
      ['deadline', 7],
    ],
    questions: [
      'Årsrapport 2025, Statens vegforvaltning (eksempel)',
      'Årsrapport 2025, Eksempeltilsynet',
      'Årsrapport 2025, Direktoratet for prøvedata',
    ],
  },
];

const hash = (...parts: number[]) => {
  let h = 2166136261;
  for (const p of parts) {
    h ^= p + 0x9e3779b9;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h / 4294967296;
};

const between = ([lo, hi]: [number, number], r: number) => lo + (hi - lo) * r;

const outcomeOf = (outcomes: [Outcome, number][], r: number): Outcome => {
  const total = outcomes.reduce((n, [, w]) => n + w, 0);
  let left = r * total;
  for (const [outcome, weight] of outcomes) {
    left -= weight;
    if (left < 0) return outcome;
  }
  return outcomes[0]?.[0] ?? 'answered';
};

interface ExampleRun {
  row: TaskRow;
  profile: Profile;
  outcome: Outcome;
  question: string;
  caller: Caller;
  seed: number;
}

const failures: Partial<Record<Outcome, { code: string; reason: string; step: string }>> = {
  'cut-off': {
    code: 'budget_exceeded',
    reason: 'Stoppet da budsjettet for tjenesten var brukt opp. Svaret ble kuttet.',
    step: 'model',
  },
  deadline: {
    code: 'deadline_exceeded',
    reason: 'Kjøringen ble ikke ferdig innen fristen.',
    step: 'search',
  },
  guardrail: {
    code: 'guardrail',
    reason: 'Stoppet av sikkerhetsregelen: teksten inneholdt et fødselsnummer.',
    step: 'guard',
  },
};

const statusOf = (outcome: Outcome): TaskStatus =>
  outcome === 'running'
    ? 'running'
    : outcome === 'waiting'
      ? 'interrupted'
      : outcome === 'cancelled'
        ? 'cancelled'
        : failures[outcome]
          ? 'failed'
          : 'completed';

const at = (now: Date, daysAgo: number, minutes: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(0, minutes, (minutes * 17) % 60, 0);
  return d;
};

const runningNow = new Set(['rapportassistenten', 'vedtaksutkast', 'motereferat']);

const generate = (now: Date, days: number): ExampleRun[] => {
  const runs: ExampleRun[] = [];
  exampleRunProfiles.forEach((profile, p) => {
    const slots: { seed: number; start: Date; running?: true }[] = [];
    if (runningNow.has(profile.service))
      slots.push({
        seed: p * 100_000 + 99,
        start: new Date(now.getTime() - (35 + p * 40) * 1000),
        running: true,
      });
    for (let day = 0; day < days; day += 1) {
      if (profile.until !== undefined && day < profile.until) continue;
      const date = at(now, day, 0);
      const weekend = date.getDay() === 0 || date.getDay() === 6;
      const count = Math.round(
        (weekend ? profile.perWeekend : profile.perWeekday) * (0.7 + hash(p, day) * 0.6),
      );
      for (let i = 0; i < count; i += 1) {
        const seed = p * 100_000 + day * 100 + i;
        const [from, to] = profile.hours;
        const minute = Math.round((from + hash(seed, 1) * (to - from + 1)) * 60) % (24 * 60);
        const start = at(now, day, minute);
        if (start.getTime() < now.getTime() - 3 * 60_000) slots.push({ seed, start });
      }
    }
    for (const { seed, start, running } of slots) {
      const outcome = running ? 'running' : outcomeOf(profile.outcomes, hash(seed, 2));
      const slow = outcome === 'slow' ? 4 : 1;
      const seconds = Number((between(profile.seconds, hash(seed, 3)) * slow).toFixed(1));
      const inputTokens = Math.round(between(profile.inputTokens, hash(seed, 4)));
      const outputTokens =
        outcome === 'guardrail' || outcome === 'deadline'
          ? 0
          : Math.round(between(profile.outputTokens, hash(seed, 5)));
      const caller = profile.callers[Math.floor(hash(seed, 6) * profile.callers.length)];
      const question =
        profile.questions[Math.floor(hash(seed, 7) * profile.questions.length)] ?? '';
      const status = statusOf(outcome);
      const used = outcome === 'guardrail' ? 0 : inputTokens + outputTokens;
      const variant = profile.variants?.[hash(seed, 8) < 0.3 ? 1 : 0] ?? 'default';
      const failure = failures[outcome];
      if (!caller) continue;
      runs.push({
        profile,
        outcome,
        question,
        caller,
        seed,
        row: {
          id: `${profile.service}-${seed}`,
          status,
          service: profile.service,
          serviceName: profile.name,
          excerpt: outcome === 'follow-up' ? `Oppfølging: ${question}` : question,
          capability: `${profile.tenant}/${profile.service}/${variant}`,
          version: profile.version,
          environment: hash(seed, 9) < 0.08 ? 'test' : 'prod',
          createdAt: start.toISOString(),
          endedAt:
            status === 'running' || status === 'interrupted'
              ? null
              : new Date(start.getTime() + seconds * 1000).toISOString(),
          usage: {
            inputTokens: outcome === 'guardrail' ? 0 : inputTokens,
            outputTokens,
            requests: outcome === 'guardrail' ? 0 : outcome === 'fallback' ? 3 : 2,
            costMicroNok: Math.round(used * profile.microNokPerToken),
          },
          actor: caller.actor,
          channel: caller.channel,
          ...(caller.frontend ? { frontend: caller.frontend } : {}),
          ...(failure ? { failure } : {}),
        },
      });
    }
  });
  return runs.sort((a, b) => b.row.createdAt.localeCompare(a.row.createdAt));
};

const sourcesFor = (profile: Profile, seed: number) => {
  const pool =
    profile.tenant === '999777666'
      ? [
          'Byggesaksforskriften § 4-1 (Lovdata)',
          'Veileder om tiltak uten søknadsplikt (DiBK)',
          'Gebyrregulativ 2026 for Prøvekommunen',
          'Saksbehandlingstider, oppdatert november',
        ]
      : [
          'Evaluering av digital veiledning i Testetaten (2023)',
          'Sluttrapport fra veiledningsprosjektet (2024)',
          'Riksrevisjonens undersøkelse av internkontroll (2024)',
          'Kartlegging av brukerreiser i staten (2021)',
          'Evaluering av tilskuddsforvaltningen (2025)',
        ];
  const first = Math.floor(hash(seed, 11) * pool.length);
  return [0, 1, 2].map((i) => pool[(first + i) % pool.length] ?? '');
};

const searches = new Set(['rapportassistenten', 'vedtaksutkast', 'byggesak-veileder']);

const answers: Record<string, string[]> = {
  '999888777': [
    'Evalueringene peker i samme retning: digital veiledning virker best når den kombineres med mulighet for å snakke med en person, og effekten er tydeligst det første året.',
    'Tre av rapportene nevner dette. Den nyeste, fra 2024, anbefaler faste måltall og at virksomhetene rapporterer på dem hvert halvår.',
    'Funnene gjentar seg: uklare krav i konkurransegrunnlaget, svak gevinstoppfølging og for lite brukermedvirkning tidlig i prosjektet.',
  ],
  '999777666': [
    'Du trenger ikke søke hvis garasjen er under 50 kvadratmeter, står minst én meter fra nabogrensen og ikke er i strid med reguleringsplanen.',
    'Gebyret for bruksendring er 14 800 kr i 2026. Er tiltaket lite, kan du søke om redusert gebyr.',
    'Saksbehandlingstiden er nå rundt seks uker for komplette søknader. Mangler det dokumentasjon, tar det lengre tid.',
  ],
};

const resultBlock = (
  profile: Profile,
  outcome: Outcome,
  seed: number,
  sources: string[],
): TimelineBlock => {
  if (outcome === 'not-covered')
    return {
      kind: 'answer',
      text: 'Jeg finner ikke dette i kildene jeg har tilgang til, så jeg kan ikke svare sikkert. Spør gjerne fagavdelingen.',
      sources: [],
    };
  if (profile.service === 'soknadsuttrekk' || profile.service === 'arsrapport-analyse')
    return {
      kind: 'fields',
      rows:
        profile.service === 'soknadsuttrekk'
          ? [
              [
                'Søker',
                ['Fjellheim idrettslag', 'Sørbyen korps', 'Nordvik frivilligsentral'][seed % 3] ??
                  '',
              ],
              ['Organisasjonsnummer', `9${String(10_000_000 + (seed % 89_999_999)).slice(0, 8)}`],
              ['Omsøkt beløp', `${(40 + (seed % 23) * 15) * 1000} kr`],
              ['Manglende vedlegg', seed % 4 === 0 ? 'Vedtekter, regnskap 2025' : 'Ingen'],
            ]
          : [
              ['Mål nådd', `${5 + (seed % 4)} av 9`],
              ['Største avvik', 'Saksbehandlingstid for klager'],
              ['Rapportert kostnad', `${210 + (seed % 40)} mill. kr`],
            ],
    };
  if (profile.service === 'postsortering')
    return {
      kind: 'fields',
      rows: [
        ['Saksområde', ['Tilskudd', 'Tilsyn', 'Innsyn', 'Økonomi'][seed % 4] ?? ''],
        ['Prioritet', seed % 5 === 0 ? 'Høy' : 'Normal'],
        ['Mottaker', ['Seksjon for tilskudd', 'Tilsynsavdelingen', 'Arkivet'][seed % 3] ?? ''],
      ],
    };
  if (profile.service === 'nettsider-nynorsk')
    return {
      kind: 'kv',
      rows: [
        ['Sider oversatt', String(8 + (seed % 20))],
        ['Til manuell sjekk', String(seed % 3)],
      ],
    };
  if (outcome === 'cut-off' || profile.trigger !== 'Chat')
    return {
      kind: 'answer',
      text:
        outcome === 'cut-off'
          ? 'Bakgrunn og vurdering av vilkårene er skrevet for de to første punktene. For punkt 3 om'
          : profile.service === 'motereferat'
            ? 'Beslutninger: 1. Piloten fortsetter ut januar. 2. Seksjon Sør tar ansvar for opplæringen.\nOppgaver: Lise sender ut ny plan innen fredag.'
            : 'Søknaden oppfyller vilkårene i forskriften § 4 og § 6. Det foreslås å innvilge 120 000 kr. Saksbehandler må kontrollere budsjettet i vedlegg 2.',
      sources: searches.has(profile.service) ? sources : [],
    };
  const pool = answers[profile.tenant] ?? [];
  return { kind: 'answer', text: pool[seed % pool.length] ?? '', sources };
};

const step = (
  id: string,
  type: string,
  title: string,
  summary: string,
  at: number,
  extra: Partial<TimelineStep> = {},
): TimelineStep => ({ id, type, title, summary, at, blocks: [], ...extra });

const timelineOf = ({ row, profile, outcome, question, caller, seed }: ExampleRun) => {
  const p = (n: number) => `${row.id}-s${n}`;
  const total = row.endedAt
    ? (Date.parse(row.endedAt) - Date.parse(row.createdAt)) / 1000
    : (Date.now() - Date.parse(row.createdAt)) / 1000;
  const inTokens = row.usage?.inputTokens ?? 0;
  const outTokens = row.usage?.outputTokens ?? 0;
  const sources = sourcesFor(profile, seed);
  const chat = profile.trigger === 'Chat';
  const steps: TimelineStep[] = [
    step(p(1), 'trigger', chat ? 'Spørsmål i chat' : profile.trigger, caller.label, 0, {
      blocks: [
        { kind: 'quote', text: question },
        {
          kind: 'kv',
          rows: [
            ['Startet av', caller.label],
            ...(outcome === 'follow-up'
              ? ([['Samtale', `s-${(seed % 9000) + 1000} · melding ${2 + (seed % 4)}`]] as [
                  string,
                  string,
                ][])
              : []),
            ['Utgave', `${profile.version}${row.environment === 'test' ? ' (testutgave)' : ''}`],
          ],
        },
      ],
    }),
  ];
  const guardFailed = outcome === 'guardrail';
  steps.push(
    step(
      p(2),
      'guard',
      'Personopplysninger sjekket',
      guardFailed ? 'Fødselsnummer funnet, kjøringen stoppet' : 'Ingen funnet',
      0.1,
      {
        durationSeconds: 0.05,
        ...(guardFailed
          ? {
              state: 'failed' as TimelineStepState,
              blocks: [
                {
                  kind: 'error',
                  text: 'Teksten inneholdt et fødselsnummer. Den ble ikke sendt til modellen.',
                },
              ],
            }
          : {}),
      },
    ),
  );
  if (guardFailed) return { steps, total };
  const searchFailed = outcome === 'deadline';
  if (!searches.has(profile.service)) {
    if (searchFailed) {
      steps.push(
        step(p(3), 'model', 'Modellkall', `${profile.modelLabel} svarte ikke innen fristen`, 0.3, {
          durationSeconds: total - 0.3,
          state: 'failed',
          blocks: [{ kind: 'error', text: `Tidsavbrudd etter ${Math.round(total)} sekunder.` }],
        }),
      );
      return { steps, total };
    }
  } else {
    const hits = outcome === 'not-covered' ? 0 : 4 + (seed % 11);
    steps.push(
      step(
        p(3),
        'search',
        'Søk',
        searchFailed
          ? 'Ingen svar fra søket innen 30 s'
          : `«${question.slice(0, 40)}» · ${hits} treff`,
        0.3,
        {
          durationSeconds: searchFailed ? 30 : 0.2 + (seed % 5) / 10,
          ...(searchFailed
            ? {
                state: 'failed' as TimelineStepState,
                blocks: [{ kind: 'error', text: 'Tidsavbrudd etter 30 sekunder.' }],
              }
            : {
                blocks: [
                  { kind: 'quote', text: question },
                  hits === 0
                    ? {
                        kind: 'note',
                        text: 'Ingen treff over relevansgrensen 0,55. Beste treff hadde 0,31.',
                      }
                    : {
                        kind: 'list',
                        label: 'Beste treff',
                        rows: sources.map(
                          (s, i) =>
                            [s, `relevans ${(0.92 - i * 0.07).toFixed(2)}`] as [string, string],
                        ),
                      },
                ] as TimelineBlock[],
              }),
        },
      ),
    );
    if (searchFailed) return { steps, total };
  }
  if (profile.service === 'soknadsuttrekk' || profile.service === 'vedtaksutkast')
    steps.push(
      step(p(4), 'tool', 'Oppslag i Enhetsregisteret', 'Organisasjonsnummeret finnes', 0.6, {
        durationSeconds: 0.2,
        depth: 1,
        blocks: [
          {
            kind: 'kv',
            rows: [
              ['Verktøy', 'enhetsregisteret.oppslag@1'],
              ['Svarte', '200 OK på 180 ms'],
            ],
          },
        ],
      }),
    );
  if (outcome === 'fallback')
    steps.push(
      step(p(5), 'model', 'Modellkall', `${profile.modelLabel} svarte ikke`, 0.8, {
        durationSeconds: 10,
        state: 'retried',
        blocks: [{ kind: 'error', text: '503 fra leverandøren. Prøvde reservemodellen.' }],
      }),
    );
  const modelStart = outcome === 'fallback' ? 10.8 : 0.8;
  const cut = outcome === 'cut-off';
  steps.push(
    step(
      p(6),
      'model',
      'Modellkall',
      `${outcome === 'fallback' ? 'GPT-4.1 mini (reserve)' : profile.modelLabel} · ${inTokens.toLocaleString('nb-NO')} inn, ${outTokens.toLocaleString('nb-NO')} ut`,
      modelStart,
      {
        durationSeconds: Math.max(0.5, total - modelStart - 0.2),
        tokens: inTokens + outTokens,
        model: outcome === 'fallback' ? 'foundry-openai/gpt-4.1-mini' : profile.model,
        finishReason: cut ? 'length' : 'stop',
        ...(cut ? { state: 'partial' as TimelineStepState, warning: true as const } : {}),
        blocks: [
          {
            kind: 'kv',
            rows: [
              ['Modell', outcome === 'fallback' ? 'GPT-4.1 mini' : profile.modelLabel],
              ['Data behandlet i', outcome === 'fallback' ? 'EU' : profile.residency],
              ['Tokens', `${inTokens} inn, ${outTokens} ut`],
            ],
          },
        ],
      },
    ),
  );
  if (outcome === 'waiting')
    steps.push(
      step(
        p(7),
        'approval',
        'Venter på godkjenning',
        'Saksbehandler må godkjenne utkastet',
        total,
        {
          state: 'waiting',
        },
      ),
    );
  else if (outcome === 'cancelled')
    steps.push(
      step(p(7), 'result', 'Avbrutt', 'Avbrutt av brukeren', total, { state: 'cancelled' }),
    );
  else if (outcome === 'running')
    steps.push(step(p(7), 'result', 'Svar', 'Skriver svaret', total, { state: 'running' }));
  else
    steps.push(
      step(
        p(7),
        'result',
        cut ? 'Svaret ble kuttet' : 'Svar sendt',
        outcome === 'not-covered'
          ? 'Kildene dekker ikke spørsmålet'
          : cut
            ? 'Stoppet ved tokenbudsjettet'
            : searches.has(profile.service)
              ? `Svar med ${sources.length} kilder`
              : 'Resultat levert',
        total,
        {
          ...(cut ? { state: 'failed' as TimelineStepState } : {}),
          blocks: [resultBlock(profile, outcome, seed, sources)],
        },
      ),
    );
  return { steps, total };
};

export interface ExampleRuns {
  rows: TaskRow[];
  timeline: (id: string) => TaskTimeline | undefined;
}

export const exampleRuns = (now = new Date(), days = 30): ExampleRuns => {
  const runs = generate(now, days);
  const byId = new Map(runs.map((r) => [r.row.id, r]));
  return {
    rows: runs.map((r) => r.row),
    timeline: (id) => {
      const run = byId.get(id);
      if (!run) return undefined;
      const { steps, total } = timelineOf(run);
      return {
        id,
        service: run.profile.name,
        status: run.row.status as TaskStatus,
        trigger: run.profile.trigger,
        caller: run.caller.label,
        startedAt: run.row.createdAt,
        durationSeconds: Number(total.toFixed(1)),
        inputTokens: run.row.usage?.inputTokens ?? 0,
        outputTokens: run.row.usage?.outputTokens ?? 0,
        costMicroNok: run.row.usage?.costMicroNok ?? null,
        steps,
      };
    },
  };
};
