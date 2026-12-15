import type {
  DatasetDetailView,
  ExecutionView,
  LastExecution,
  PipelineView,
} from '../../api/datasets';

const hoursAgo = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);
const iso = (d: Date) => d.toISOString();

const finished = (
  now: Date,
  hours: number,
  minutes: number,
  stored: number,
  skipped = 0,
): LastExecution => ({
  status: 'succeeded',
  startedAt: iso(hoursAgo(now, hours)),
  endedAt: iso(new Date(hoursAgo(now, hours).getTime() + minutes * 60_000)),
  stored,
  skipped,
});

const tonight = (now: Date, hour: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(hour, 0, 0, 0);
  return iso(d);
};

export const withRecentDates = (datasets: DatasetDetailView[], now = new Date()) =>
  datasets.map((d): DatasetDetailView => {
    if (d.fullId === 'digdir/kudos')
      return { ...d, lastExecution: finished(now, 19, 42, 48312), nextRunAt: tonight(now, 1) };
    if (d.fullId === '999888777/veiledere')
      return { ...d, lastExecution: finished(now, 50, 1, 6, 2) };
    if (d.fullId === '999888777/nettsider')
      return {
        ...d,
        lastExecution: {
          status: 'failed',
          startedAt: iso(hoursAgo(now, 17)),
          endedAt: iso(hoursAgo(now, 16.95)),
          stored: 0,
          skipped: 0,
        },
        nextRunAt: tonight(now, 2),
      };
    return d;
  });

const reader = (tenant: string, id: string, name: string) => ({
  kind: 'service' as const,
  tenant,
  id,
  name,
});

export const exampleExtraDatasets = (now = new Date()): DatasetDetailView[] => [
  {
    id: 'lovdata',
    fullId: 'digdir/lovdata',
    name: 'Lover og forskrifter',
    description: 'Gjeldende lover og sentrale forskrifter fra Lovdata, oppdatert hver natt.',
    scope: 'platform',
    editable: false,
    residency: 'norway',
    index: { endpoint: 'elastic-digdir' },
    facets: ['type', 'departement'],
    source: 'endpoint',
    documents: 214380,
    chunks: 1_904_220,
    lastExecution: finished(now, 21, 96, 214380),
    nextRunAt: tonight(now, 3),
  },
  {
    id: 'horing-2026-7',
    fullId: '999888777/horing-2026-7',
    name: 'Høring 2026/7',
    description: 'Høringssvar på forslag om nye tilskuddsregler.',
    scope: '999888777',
    editable: true,
    residency: 'norway',
    effectiveResidency: 'norway',
    index: { endpoint: 'kunnskapsserveren' },
    facets: [],
    searchScope: 'tenant',
    source: 'upload',
    state: 'running',
    documents: 312,
    chunks: 2480,
    usedBy: [reader('999888777', 'horingsoppsummering', 'Høringsoppsummering')],
    lastExecution: {
      status: 'running',
      startedAt: iso(new Date(now.getTime() - 14 * 60_000)),
      endedAt: null,
      stored: 312,
      skipped: 4,
    },
    nextRunAt: null,
  },
  {
    id: 'tilskuddsregelverk',
    fullId: '999888777/tilskuddsregelverk',
    name: 'Tilskuddsregelverket',
    description:
      'Forskrifter, retningslinjer og vedtatte praksisnotater for alle tilskuddsordninger.',
    scope: '999888777',
    editable: true,
    residency: 'norway',
    effectiveResidency: 'norway',
    index: { endpoint: 'kunnskapsserveren' },
    facets: ['ordning', 'type', 'year'],
    searchScope: 'tenant',
    source: 'website',
    documents: 1873,
    chunks: 16204,
    usedBy: [
      reader('999888777', 'vedtaksutkast', 'Vedtaksutkast'),
      reader('999888777', 'soknadsuttrekk', 'Søknadsuttrekk'),
    ],
    lastExecution: finished(now, 6, 11, 1873, 12),
    nextRunAt: tonight(now, 4),
  },
  {
    id: 'saksarkiv-utdrag',
    fullId: '999888777/saksarkiv-utdrag',
    name: 'Avsluttede tilskuddssaker',
    description: 'Avsluttede saker fra fagsystemet, uten personopplysninger.',
    scope: '999888777',
    editable: true,
    residency: 'norway',
    effectiveResidency: 'norway',
    index: { endpoint: 'kunnskapsserveren' },
    facets: ['ordning', 'utfall'],
    searchScope: 'tenant',
    source: 'database',
    state: 'degraded',
    documents: 18412,
    chunks: 61930,
    usedBy: [reader('999888777', 'vedtaksutkast', 'Vedtaksutkast')],
    lastExecution: finished(now, 30, 38, 18412, 241),
    nextRunAt: null,
  },
  {
    id: 'byggesak',
    fullId: '999777666/byggesak',
    name: 'Byggesak på nettsidene',
    description: 'Sidene om byggesak, gebyrer og frister på provekommunen.example.no.',
    scope: '999777666',
    editable: true,
    residency: 'norway',
    effectiveResidency: 'norway',
    index: { endpoint: 'kunnskapsserveren' },
    facets: [],
    searchScope: 'tenant',
    source: 'website',
    documents: 164,
    chunks: 1302,
    usedBy: [reader('999777666', 'byggesak-veileder', 'Byggesaksveilederen')],
    lastExecution: finished(now, 9, 4, 164),
    nextRunAt: tonight(now, 2),
  },
  {
    id: 'statsbudsjett-2026',
    fullId: '999666555/statsbudsjett-2026',
    name: 'Statsbudsjettet 2026',
    description: 'Proposisjonene til statsbudsjettet 2026, delt av Eksempeldirektoratet.',
    scope: '999666555',
    editable: true,
    residency: 'norway',
    effectiveResidency: 'norway',
    index: { endpoint: 'kunnskapsserveren' },
    facets: ['departement'],
    searchScope: 'all',
    source: 'upload',
    documents: 96,
    chunks: 5120,
    usedBy: [reader('999666555', 'regelverkshjelpen', 'Regelverkshjelpen')],
    lastExecution: finished(now, 400, 22, 96),
    nextRunAt: null,
  },
];

export const exampleExtraPipelines: Record<string, PipelineView[]> = {
  '999888777/tilskuddsregelverk': [
    {
      id: 'website',
      version: 4,
      spec: {
        name: 'Tilskuddsregelverket',
        source: {
          kind: 'website',
          sitemap: 'https://testetaten.example.no/regelverk/sitemap.xml',
          include: ['/regelverk/**'],
          exclude: ['/regelverk/arkiv/**'],
        },
        schedule: 'daily',
      },
    },
  ],
  '999888777/horing-2026-7': [
    {
      id: 'upload',
      version: 1,
      spec: { name: 'Høring 2026/7', source: { kind: 'upload' }, schedule: 'none' },
    },
  ],
};

export const exampleExtraExecutions = (now = new Date()): Record<string, ExecutionView[]> => ({
  '999888777/horing-2026-7/upload': [
    {
      id: 'ex-horing-2',
      status: 'running',
      startedAt: iso(new Date(now.getTime() - 14 * 60_000)),
      startedBy: 'lise.dahl@testetaten.example.no',
      startedByName: 'Lise Dahl',
    },
    {
      id: 'ex-horing-1',
      status: 'cancelled',
      startedAt: iso(hoursAgo(now, 26)),
      endedAt: iso(hoursAgo(now, 25.6)),
      startedBy: 'lise.dahl@testetaten.example.no',
      startedByName: 'Lise Dahl',
      cancelRequestedAt: iso(hoursAgo(now, 25.7)),
    },
  ],
  '999888777/tilskuddsregelverk/website': [
    {
      id: 'ex-tilskudd-3',
      status: 'succeeded',
      startedAt: iso(hoursAgo(now, 6)),
      endedAt: iso(new Date(hoursAgo(now, 6).getTime() + 11 * 60_000)),
      report: {
        stored: 1873,
        skipped: 12,
        skippedDocuments: [
          { document: 'regelverk/arkiv/skjema-2019.pdf', reason: 'no_text' },
          { document: 'regelverk/kalkulator.xlsx', reason: 'unsupported_type' },
        ],
        failed: [],
      },
    },
    {
      id: 'ex-tilskudd-2',
      status: 'failed',
      startedAt: iso(hoursAgo(now, 30)),
      endedAt: iso(hoursAgo(now, 29.9)),
      error: 'sitemap returned 502',
    },
  ],
});
