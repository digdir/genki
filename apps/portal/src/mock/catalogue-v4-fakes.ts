import type { Case, CatItem, Creatable, Setting, Source, Version } from './catalogue-v4';
import { authRefs } from './techniques';

export type DocStatus = 'read' | 'waiting' | 'failed';

export const docStatusOf = (i: number): DocStatus =>
  i === 2 ? 'failed' : i === 4 ? 'waiting' : 'read';

const nightAt = (daysAgo: number, h: number, m: number) => {
  const at = new Date();
  at.setDate(at.getDate() - daysAgo);
  at.setHours(h, m, 0, 0);
  return at.toISOString();
};

const baseRuns = [
  { at: nightAt(0, 2, 14), ok: true, docs: 12, secs: 248 },
  { at: nightAt(1, 2, 11), ok: true, docs: 3, secs: 96 },
  { at: nightAt(2, 2, 16), ok: false, docs: 0, secs: 31 },
];

export const runsOf = (item: CatItem) =>
  baseRuns.map((r, i) =>
    i === 0 && item.dataset?.lastRunAt
      ? { ...r, at: item.dataset.lastRunAt, ok: item.dataset.lastRun !== 'failed' }
      : r,
  );

export const opInfo: Record<string, { method: string; line: string }> = {
  sok: { method: 'GET', line: 'Søker etter saker' },
  hent: { method: 'GET', line: 'Henter én sak' },
  opprett: { method: 'POST', line: 'Oppretter en sak' },
  oppdater: { method: 'PATCH', line: 'Endrer en sak' },
};

export const sampleAnswer =
  'Klagefristen er tre uker fra du mottok vedtaket. Du kan be om utsatt frist før fristen går ut.';

const sampleCases: Case[] = [
  { question: 'Hvor lang er klagefristen?', expected: 'Tre uker fra vedtaket er mottatt.' },
  { question: 'Kan jeg søke om utsatt frist?', expected: 'Ja, før fristen går ut.' },
  { question: 'Hvem kan søke tilskudd?', expected: 'Kommuner og frivillige organisasjoner.' },
];

const docNames = [
  'Forskrift om tilskudd 2026.pdf',
  'Retningslinjer for saksbehandling.docx',
  'Praksisnotat 2025-14.pdf',
  'Veileder for søkere.html',
  'Rundskriv 3-2026.pdf',
];

export const withExtras = (item: CatItem): CatItem => ({
  ...item,
  ...(item.kind === 'testset' && !item.cases ? { cases: sampleCases } : {}),
  ...(item.kind === 'knowledge' && !item.sources
    ? {
        sources: [
          (item.settings.find((s) => s.key === 'source')?.value ?? '') === 'Nettsider'
            ? { type: 'url', value: 'https://testetaten.example.no/' }
            : { type: 'upload', value: '' },
        ] as Source[],
      }
    : {}),
  ...(item.kind === 'knowledge' && !item.docs ? { docs: docNames } : {}),
});

export const versionsOf = (n: number, by: string, at?: string): Version[] =>
  Array.from({ length: Math.min(n, 3) }, (_, i) => {
    const version = n - Math.min(n, 3) + i + 1;
    return {
      version,
      at:
        version === n && at
          ? at
          : new Date(Date.now() - (n - version + 1) * 40 * 86_400_000).toISOString(),
      by,
      reason: version === 1 ? 'Første versjon' : 'Forbedringer og retting',
    };
  });

export interface Connector {
  id: string;
  name: string;
  from: string;
  gives: string;
  approver?: string;
  ops: string[];
}

export const connectors: Connector[] = [
  {
    id: 'folkeregisteret',
    name: 'Folkeregisteret',
    from: 'Skatteetaten',
    gives: 'Navn, adresse og sivilstand for en person.',
    approver: 'Skatteetaten og personvernombudet',
    ops: ['hent_person', 'hent_adresse'],
  },
  {
    id: 'enhetsregisteret',
    name: 'Enhetsregisteret',
    from: 'Brønnøysundregistrene',
    gives: 'Navn, adresse og næringskode for en virksomhet.',
    ops: ['hent_enhet', 'sok_enheter'],
  },
  {
    id: 'altinn',
    name: 'Altinn',
    from: 'Digdir',
    gives: 'Innsendte skjemaer, meldinger og roller.',
    approver: 'Digdir',
    ops: ['hent_skjema', 'hent_roller'],
  },
  {
    id: 'sak-arkiv',
    name: 'Sak og arkiv (Noark 5)',
    from: 'Digdir',
    gives: 'Saker, journalposter og dokumenter i saksystemet.',
    approver: 'Arkivleder hos dere',
    ops: ['sok_saker', 'hent_sak', 'hent_dokument'],
  },
  {
    id: 'lovdata',
    name: 'Lovdata',
    from: 'Lovdata',
    gives: 'Lover og forskrifter med paragrafer.',
    ops: ['sok_lover', 'hent_paragraf'],
  },
];

export const mcpTools = ['sok_saker', 'hent_sak', 'hent_dokument', 'opprett_notat'];
export const apiOps = [
  'GET /saker',
  'GET /saker/{id}',
  'GET /saker/{id}/dokumenter',
  'POST /saker/{id}/notater',
];

export const fakeResult = (op: string) =>
  op.includes('person')
    ? { navn: 'Ola Testmann', adresse: 'Testveien 1, 0150 Oslo', sivilstand: 'gift' }
    : op.includes('enhet')
      ? { organisasjonsnummer: '999888777', navn: 'Testetaten', naeringskode: '84.110' }
      : op.includes('skjema') || op.includes('roller')
        ? { skjema: 'RF-1234', innsendt: '2026-11-30', status: 'mottatt' }
        : op.includes('lov') || op.includes('paragraf')
          ? {
              lov: 'forvaltningsloven',
              paragraf: '§ 17',
              tekst: 'Forvaltningsorganet skal påse at saken er så godt opplyst som mulig …',
            }
          : { saksnummer: '26/04112', tittel: 'Søknad om tilskudd', dokumenter: 6 };

const s = (key: string, label: string, value: string, extra: Partial<Setting> = {}): Setting => ({
  key,
  label,
  value,
  ...extra,
});

export const createDefaults: Record<
  Exclude<Creatable, 'technique' | 'step'>,
  { route: string; kind: CatItem['kind']; sub?: CatItem['sub']; line: string; settings: Setting[] }
> = {
  instruction: {
    route: 'instruction',
    kind: 'instruction',
    line: 'Instruks modellen følger i alle svar.',
    settings: [
      s('text', 'Tekst', 'Svar kort, på klarspråk, og vis alltid til kilden.', { long: true }),
      s('scope', 'Gjelder', 'Alle svar', {
        options: ['Alle svar', 'Bare når brukeren spør om det'],
      }),
    ],
  },
  knowledge: {
    route: 'knowledge',
    kind: 'knowledge',
    line: 'Dokumenter tjenesten kan søke i.',
    settings: [
      s('source', 'Kilde', 'Opplasting', { options: ['Opplasting', 'SharePoint', 'Nettsider'] }),
      s('searchEngine', 'Søkemotor', 'Hybridsøk', {
        options: ['Hybridsøk', 'Ordsøk', 'Betydningssøk'],
      }),
      s('refresh', 'Oppdateres', 'Hver natt', {
        options: ['Hver natt', 'Hver time', 'Når noen laster opp'],
      }),
    ],
  },
  tool: {
    route: 'tool',
    kind: 'tool',
    line: 'Et API organisasjonen drifter.',
    settings: [
      s('endpoint', 'Adresse', 'https://api.testetaten.example.no/'),
      s('auth', 'Innlogging', authRefs[0] ?? '', { options: authRefs }),
      s('timeout', 'Tidsgrense, sekunder', '10'),
    ],
  },
  model: {
    route: 'model',
    kind: 'model',
    line: 'Modell fra en godkjent leverandør.',
    settings: [
      s('provider', 'Leverandør', 'AI-gateway, Norge', {
        options: ['AI-gateway, Norge', 'Azure OpenAI, Norway East', 'Azure OpenAI, Sweden Central'],
      }),
      s('model', 'Modell', 'Borealis 27B', {
        options: ['Borealis 27B', 'Qwen3 8B', 'GPT-5.4 mini'],
      }),
      s('temperature', 'Temperatur', '0.2'),
    ],
  },
  rule: {
    route: 'rule',
    kind: 'rule',
    sub: 'safety',
    line: 'Stopper svar som bryter regelen.',
    settings: [
      s('type', 'Type', 'Sikkerhetsregel', {
        options: ['Sikkerhetsregel', 'Automatisk vurdering', 'Kjøringspunkt'],
      }),
      s('when', 'Når', 'Før svaret vises', {
        options: ['Før modellen', 'Før svaret vises', 'Etter svaret'],
      }),
      s('action', 'Gjør', 'Stopper svaret', {
        options: ['Stopper svaret', 'Merker svaret', 'Logger'],
      }),
    ],
  },
  design: {
    route: 'design',
    kind: 'design',
    line: 'Hvordan svaret vises.',
    settings: [
      s('template', 'Mal', 'Svarboble', { options: ['Svarboble', 'Kildeliste', 'Tabell'] }),
      s('theme', 'Tema', 'Testetaten', { options: ['Digdir', 'Testetaten'] }),
    ],
  },
  testset: {
    route: 'testset',
    kind: 'testset',
    line: 'Spørsmål med fasit.',
    settings: [
      s('from', 'Spørsmål fra', 'Loggen, siste 30 dager', {
        options: ['Loggen, siste 30 dager', 'Opplasting', 'Skriv selv'],
      }),
      s('cases', 'Spørsmål', '20'),
      s('gate', 'Port', 'Støtte i kildene synker ikke'),
    ],
  },
};
