import type {
  ClientView,
  DnsRecordView,
  DefinitionWithHistory,
  HostnameView,
  PublishedDefinition,
  ServiceLifecycleView,
  VersionSummary,
} from '../../types';

const daysAgo = (now: Date, days: number, hh = 10, mm = 0) => {
  const d = new Date(now);
  d.setDate(d.getDate() - days);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
};

export const examplePeopleNames: Record<string, string> = {
  'employee:ansattporten:kari': 'Kari Nordmann',
  'employee:ansattporten:ola': 'Ola Hansen',
  'employee:ansattporten:per': 'Per Olsen',
  'employee:ansattporten:lise': 'Lise Dahl',
  'employee:ansattporten:silje': 'Silje Aas',
  'employee:ansattporten:ahmed': 'Ahmed Rahimi',
};

interface Release {
  daysAgo: number;
  by: string;
  reason: string;
}

const definition = (
  now: Date,
  tenant: string,
  id: string,
  name: string,
  spec: Record<string, unknown>,
  releases: Release[],
): DefinitionWithHistory => {
  const versions: VersionSummary[] = releases.map((r, i) => ({
    version: i + 1,
    publishedBy: `employee:ansattporten:${r.by}`,
    publishedAt: daysAgo(now, r.daysAgo, 9 + i, (i * 17) % 60),
    reason: r.reason,
  }));
  const last = versions.at(-1) as VersionSummary;
  const latest: PublishedDefinition = {
    kind: 'Service',
    tenant,
    id,
    ...last,
    definition: {
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant, id, name, version: last.version },
      spec,
    },
  };
  return { kind: 'Service', tenant, id, latest, versions };
};

const norway = (primary: string, fallback?: string) => ({
  primary,
  ...(fallback ? { fallback } : {}),
  residency: 'norway',
});

export const withPublisherNames = (definitions: DefinitionWithHistory[]) =>
  definitions.map((d): DefinitionWithHistory => {
    const named = <T extends VersionSummary>(v: T): T => {
      const name = examplePeopleNames[v.publishedBy];
      return name ? { ...v, publishedByName: name } : v;
    };
    return { ...d, latest: named(d.latest), versions: d.versions.map(named) };
  });

export const exampleExtraServices = (now = new Date()): DefinitionWithHistory[] => [
  definition(
    now,
    '999888777',
    'kunnskapsassistenten',
    'Kunnskapsassistenten',
    {
      purpose: 'Svarer ansatte om evalueringer og rapporter i Kudos, med kontrollerte kilder.',
      riskClass: 'limited',
      audience: ['employees'],
      output: { kind: 'answer', withSources: true },
      strategy: {
        id: 'agent-loop',
        version: 1,
        config: {
          maxIterations: 10,
          budget: { seconds: 60 },
          instructions:
            'Svar ansatte om evalueringer og rapporter. Bruk bare Kudos. Merk hver påstand med kilde.',
        },
      },
      knowledge: { datasets: [{ dataset: 'digdir/kudos' }], runtimeDocuments: false },
      model: norway('aivar/borealis-27b'),
      exposure: { chat: true, mcp: true, rest: true },
    },
    [
      { daysAgo: 60, by: 'kari', reason: 'Første versjon' },
      { daysAgo: 4, by: 'kari', reason: 'Ruter foran søk og én kontroll til slutt' },
    ],
  ),
  definition(
    now,
    '999888777',
    'klarsprak-nettsider',
    'Klarspråk for nettsidene',
    {
      purpose: 'Foreslår klarere tekst for nye sider før de publiseres, og viser forskjellen.',
      riskClass: 'minimal',
      audience: ['employees'],
      output: { kind: 'document' },
      model: norway('aivar/borealis-27b'),
      exposure: { rest: true },
    },
    [{ daysAgo: 15, by: 'lise', reason: 'Første versjon' }],
  ),
  definition(
    now,
    '999888777',
    'avtaleendringer',
    'Endringer i avtaler',
    {
      purpose: 'Finner endringene mellom to versjoner av en avtale og vurderer hva de betyr.',
      riskClass: 'limited',
      audience: ['employees'],
      output: { kind: 'document' },
      model: norway('aivar/borealis-27b'),
      exposure: { rest: true, mcp: true },
    },
    [{ daysAgo: 11, by: 'per', reason: 'Første versjon' }],
  ),
  definition(
    now,
    '999888777',
    'arkivgjennomgang',
    'Arkivgjennomgang',
    {
      purpose:
        'Går hver natt gjennom avsluttede saker, klassifiserer dem og samler funnene i en tabell.',
      riskClass: 'limited',
      output: { kind: 'document' },
      model: norway('aivar/qwen3-8'),
      exposure: { rest: true },
      triggers: [{ kind: 'schedule', cron: '0 2 * * *' }],
    },
    [{ daysAgo: 25, by: 'ahmed', reason: 'Første versjon, nattlig kjøring' }],
  ),
  definition(
    now,
    '999888777',
    'personalhandboka',
    'Personalhåndboka',
    {
      purpose: 'Svarer ansatte om ferie, permisjon og reiser ut fra personalhåndboka.',
      riskClass: 'minimal',
      audience: ['employees'],
      output: { kind: 'answer', withSources: true },
      strategy: { id: 'rag-single-shot', version: 1, config: {} },
      model: norway('aivar/borealis-27b'),
      exposure: { chat: true },
    },
    [{ daysAgo: 20, by: 'lise', reason: 'Første versjon' }],
  ),
  definition(
    now,
    '999888777',
    'soknadsuttrekk',
    'Søknadsuttrekk',
    {
      purpose: 'Henter ut søker, beløp og manglende vedlegg fra tilskuddssøknader.',
      riskClass: 'limited',
      input: { accepts: ['application/pdf', 'text/plain'], ocr: true },
      output: {
        kind: 'fields',
        fields: [
          { name: 'soker', label: 'Søker', type: 'string', description: 'Navnet på søkeren' },
          {
            name: 'orgnr',
            label: 'Organisasjonsnummer',
            type: 'string',
            description: 'Ni siffer',
          },
          { name: 'belop', label: 'Omsøkt beløp', type: 'number', description: 'I kroner' },
          {
            name: 'mangler',
            label: 'Manglende vedlegg',
            type: 'list',
            description: 'Vedlegg som mangler',
          },
        ],
      },
      variants: [
        { id: 'default', aliases: [], overrides: {} },
        {
          id: 'kort',
          title: { nb: 'Bare beløp og søker', en: 'Amount and applicant only' },
          model: 'aivar/qwen3-8',
          aliases: ['hurtig'],
          overrides: {},
        },
      ],
      strategy: { id: 'step-flow', version: 1, config: { flow: 'soknadsflyt@2' } },
      tools: ['enhetsregisteret@1'],
      model: norway('aivar/qwen3-8', 'aivar/borealis-27b'),
      exposure: { rest: true },
      triggers: [{ kind: 'document-arrives', folder: 'soknader' }],
    },
    [
      { daysAgo: 74, by: 'per', reason: 'Første versjon for vårens søknadsrunde' },
      { daysAgo: 52, by: 'per', reason: 'Leser skannede søknader med OCR' },
      { daysAgo: 31, by: 'kari', reason: 'La til variant som bare henter beløp og søker' },
      { daysAgo: 9, by: 'kari', reason: 'Sjekker organisasjonsnummer mot Enhetsregisteret' },
    ],
  ),
  definition(
    now,
    '999888777',
    'horingsoppsummering',
    'Høringsoppsummering',
    {
      purpose: 'Oppsummerer høringssvar og grupperer dem etter tema og avsender.',
      riskClass: 'limited',
      audience: ['employees'],
      output: { kind: 'document' },
      knowledge: { datasets: [{ dataset: '999888777/horing-2026-7' }], runtimeDocuments: true },
      strategy: {
        id: 'agent-loop',
        version: 1,
        config: { maxIterations: 12, budget: { seconds: 120 } },
      },
      model: { primary: 'foundry-openai/gpt-4.1', residency: 'eu' },
      exposure: { chat: true, rest: true },
    },
    [
      { daysAgo: 60, by: 'lise', reason: 'Laget for høring 2026/7' },
      { daysAgo: 18, by: 'lise', reason: 'Grupperer svarene etter avsendertype' },
    ],
  ),
  definition(
    now,
    '999888777',
    'klagesvar',
    'Klagesvar',
    {
      purpose: 'Lagde utkast til svar på enkle klager. Erstattet av Vedtaksutkast.',
      riskClass: 'high',
      output: { kind: 'document' },
      model: { primary: 'foundry-openai/gpt-4.1', residency: 'eu' },
      exposure: { rest: true },
    },
    [
      { daysAgo: 210, by: 'ola', reason: 'Pilot for klager på tilskudd' },
      { daysAgo: 120, by: 'ola', reason: 'Strammere mal for begrunnelse' },
    ],
  ),
  definition(
    now,
    '999777666',
    'byggesak-veileder',
    'Byggesaksveilederen',
    {
      purpose: 'Svarer innbyggere på spørsmål om når de må søke, gebyrer og frister i byggesaker.',
      riskClass: 'limited',
      audience: ['public'],
      output: { kind: 'answer', withSources: true },
      knowledge: { datasets: [{ dataset: '999777666/byggesak' }], runtimeDocuments: false },
      tools: ['lovdata@1.4'],
      strategy: { id: 'rag-single-shot', version: 1, config: {} },
      model: norway('aivar/borealis-27b'),
      exposure: { chat: true },
    },
    [
      { daysAgo: 95, by: 'silje', reason: 'Første versjon på nettsiden' },
      { daysAgo: 40, by: 'silje', reason: 'Nye gebyrsatser for 2026' },
      { daysAgo: 6, by: 'silje', reason: 'Svarer på nynorsk når innbyggeren skriv nynorsk' },
    ],
  ),
  definition(
    now,
    '999777666',
    'saksframlegg-kort',
    'Saksframlegg i kortversjon',
    {
      purpose: 'Lager en kort, lettlest versjon av saksframlegg til politiske møter.',
      riskClass: 'minimal',
      output: { kind: 'document' },
      tools: ['digdir.klarsprak@2.3'],
      model: norway('aivar/borealis-27b'),
      exposure: { rest: true },
    },
    [{ daysAgo: 22, by: 'silje', reason: 'Prøver ut før kommunestyremøtet i desember' }],
  ),
  definition(
    now,
    '999666555',
    'arsrapport-analyse',
    'Årsrapportanalyse',
    {
      purpose: 'Leser årsrapporter og fyller ut en tabell med mål, resultater og avvik.',
      riskClass: 'limited',
      output: { kind: 'fields', fields: [] },
      knowledge: { datasets: [{ dataset: 'digdir/kudos' }], runtimeDocuments: true },
      model: { primary: 'foundry-openai/gpt-4.1-mini', residency: 'eu' },
      exposure: { rest: true },
    },
    [
      { daysAgo: 140, by: 'ahmed', reason: 'Første versjon' },
      { daysAgo: 100, by: 'ahmed', reason: 'Egne kolonner for avvik' },
      { daysAgo: 70, by: 'ahmed', reason: 'Byttet til GPT-4.1 mini' },
      { daysAgo: 33, by: 'ahmed', reason: 'Tar med tildelingsbrevet som kilde' },
      { daysAgo: 12, by: 'ahmed', reason: 'Kortere begrunnelser i tabellen' },
    ],
  ),
  definition(
    now,
    '999666555',
    'regelverkshjelpen',
    'Regelverkshjelpen',
    {
      purpose: 'Svarer ansatte om økonomiregelverket i staten, med henvisning til paragraf.',
      riskClass: 'limited',
      output: { kind: 'answer', withSources: true },
      tools: ['lovdata@1.4'],
      model: norway('aivar/borealis-27b', 'aivar/qwen3-8'),
      exposure: { chat: true, mcp: true },
    },
    [
      { daysAgo: 48, by: 'ahmed', reason: 'Første versjon' },
      { daysAgo: 3, by: 'ahmed', reason: 'Henviser til paragraf og ledd' },
    ],
  ),
];

export const exampleLifecycles = (
  now = new Date(),
): Record<string, Omit<ServiceLifecycleView, 'state'> & { state: 'paused' | 'archived' }> => ({
  'nettsider-nynorsk': {
    state: 'paused',
    reason: 'Nattens oversettelse feilet, og ordlisten ga feil i sidene om tilskudd.',
    by: 'employee:ansattporten:ola',
    byName: 'Ola Hansen',
    at: new Date(Math.min(now.getTime(), Date.parse(daysAgo(now, 0, 8, 12)))).toISOString(),
  },
  klagesvar: {
    state: 'archived',
    reason: 'Erstattet av Vedtaksutkast.',
    by: 'employee:ansattporten:ola',
    byName: 'Ola Hansen',
    at: daysAgo(now, 90, 14, 30),
  },
});

export const exampleExtraEnvironments = {
  soknadsuttrekk: {
    prod: { version: 4, previousVersion: 3 },
    test: { description: 'Følger siste publisering' },
    'pilot-sorbyen': { version: 3, description: 'Pilot i seksjon Sør, låst til utgave 3' },
  },
  horingsoppsummering: { prod: { version: 2, previousVersion: 1 } },
  'byggesak-veileder': {
    prod: { version: 2, previousVersion: 1 },
    test: { description: 'Kundesenteret tester nynorsk-svar' },
  },
};

export const exampleNewDrafts = (now = new Date()) => ({
  innbyggerveileder: {
    at: daysAgo(now, 1, 15, 40),
    definition: {
      apiVersion: 'genai/v1',
      kind: 'Service',
      metadata: { tenant: '999888777', id: 'innbyggerveileder', name: 'Innbyggerveilederen' },
      spec: {
        purpose: 'Svarer innbyggere på spørsmål om tilskuddsordningene, med lenke til kilden.',
        riskClass: 'limited',
        audience: ['public'],
        output: { kind: 'answer', withSources: true },
        knowledge: { datasets: [{ dataset: '999888777/veiledere' }], runtimeDocuments: false },
        model: norway('aivar/borealis-27b'),
        exposure: { chat: true },
      },
    },
  },
});

const hostedClient = (
  tenant: string,
  id: string,
  service: string,
  hostnames: string[],
  now: Date,
): ClientView => ({
  definition: {
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant, id, name: 'Assistent på eget nettsted' },
    spec: {
      service,
      kind: 'browser',
      channels: ['openai', 'conversations', 'feedback'],
      allowedOrigins: [],
      hosted: true,
      hostnames: hostnames.map((hostname) => ({ hostname, environment: 'prod' })),
    },
  },
  version: 3,
  updatedAt: daysAgo(now, 4, 11, 20),
  updatedBy: 'employee:ansattporten:lise',
  deliveries: [],
});

export const exampleHostedClients = (now = new Date()): ClientView[] => [
  hostedClient(
    '999888777',
    'horing-assistent',
    'horingsoppsummering',
    ['horingsoppsummering.apps.genki-test.digdir.cloud'],
    now,
  ),
  hostedClient(
    '999777666',
    'byggesak-nettside',
    'byggesak-veileder',
    ['byggesak.provekommunen.example.no'],
    now,
  ),
];

const claim = (
  id: string,
  client: string,
  hostname: string,
  fields: Partial<HostnameView>,
  now: Date,
  age: number,
): HostnameView => ({
  id,
  hostname,
  client,
  environment: 'prod',
  redirectTo: null,
  apex: false,
  assigned: false,
  managed: false,
  state: 'active',
  failure: null,
  records: [],
  checkedAt: daysAgo(now, 0, 7, 45),
  createdAt: daysAgo(now, age, 9, 30),
  ...fields,
});

const challenge = (hostname: string): DnsRecordView[] => [
  { type: 'TXT', name: `_genki-challenge.${hostname}`, value: 'genki-verify-7Qm2xK' },
  { type: 'TXT', name: `asuid.${hostname}`, value: '5F2C0E7A9B1D4C3E8F6A' },
  { type: 'CNAME', name: hostname, value: 'genki-assistant.norwayeast.azurecontainerapps.io' },
];

export const exampleHostnames = (now = new Date()): HostnameView[] => [
  claim(
    'claim-horing-1',
    'horing-assistent',
    'horingsoppsummering.apps.genki-test.digdir.cloud',
    { assigned: true, managed: true },
    now,
    40,
  ),
  claim(
    'claim-horing-2',
    'horing-assistent',
    'horing.testetaten.example.no',
    { state: 'pending-dns', records: challenge('horing.testetaten.example.no'), checkedAt: null },
    now,
    0,
  ),
  claim(
    'claim-horing-3',
    'horing-assistent',
    'ki.testetaten.example.no',
    { state: 'binding', records: challenge('ki.testetaten.example.no') },
    now,
    1,
  ),
  claim(
    'claim-horing-4',
    'horing-assistent',
    'hoering.testetaten.example.no',
    {
      state: 'failed',
      failure: 'not_verified: TXT record _genki-challenge was not found after 72 hours',
      records: challenge('hoering.testetaten.example.no'),
    },
    now,
    6,
  ),
  claim(
    'claim-horing-5',
    'horing-assistent',
    'www.horing.testetaten.example.no',
    { redirectTo: 'horing.testetaten.example.no', state: 'pending-dns', checkedAt: null },
    now,
    0,
  ),
  claim(
    'claim-byggesak-1',
    'byggesak-nettside',
    'byggesak.provekommunen.example.no',
    { assigned: true },
    now,
    80,
  ),
  claim(
    'claim-byggesak-2',
    'byggesak-nettside',
    'byggesak-gammel.provekommunen.example.no',
    { state: 'failed', failure: 'expired: the certificate could not be renewed' },
    now,
    120,
  ),
];
