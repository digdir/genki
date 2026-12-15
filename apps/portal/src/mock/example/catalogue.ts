import type { CatalogItem, Permission } from '../../api/building-blocks';
import type { ConnectionView, ToolConnectionView } from '../../types';
import { defaultSettingsSchema } from '../../data/building-blocks';

const digdir = { type: 'digdir', name: 'Digdir' } as const;
const own = { type: 'own', name: 'Testetaten' } as const;

const tool = (
  item: Pick<CatalogItem, 'id' | 'name' | 'description' | 'publisher' | 'version' | 'status'> &
    Partial<CatalogItem> & { permissions: Permission[] },
): CatalogItem => ({
  kind: 'tool',
  dataLocation: 'norway',
  capabilities: [],
  usedBy: [],
  scores: [],
  settingsSchema: defaultSettingsSchema,
  tenantOverrides: {},
  settingsVersion: 0,
  right: 'manage-services',
  ...item,
});

export const exampleExtraTools = (now = new Date()): CatalogItem[] => [
  tool({
    id: 'enhetsregisteret',
    name: 'Enhetsregisteret',
    description: 'Slår opp organisasjoner i Enhetsregisteret. MCP-server.',
    publisher: digdir,
    version: '1.0',
    status: 'in_use',
    usedBy: [
      { id: 'soknadsuttrekk', name: 'Søknadsuttrekk' },
      { id: 'vedtaksutkast', name: 'Vedtaksutkast' },
    ],
    capabilities: [
      'Slår opp navn, adresse og roller ut fra organisasjonsnummer',
      'Kan ikke endre noe',
    ],
    permissions: [
      { type: 'network', value: 'data.brreg.example.no' },
      { type: 'secret', value: 'Ingen' },
      { type: 'data', value: 'Organisasjonsnummer', note: 'Åpne data' },
    ],
  }),
  tool({
    id: 'statens-organisering',
    name: 'Statens organisering',
    description: 'Svarer på hvilke virksomheter som hører under hvilket departement. MCP-server.',
    publisher: digdir,
    version: '2.1',
    status: 'available',
    isNew: true,
    capabilities: ['Finner overordnet departement', 'Lister underliggende virksomheter'],
    permissions: [
      { type: 'network', value: 'mcp.statensorganisering.example.no' },
      { type: 'secret', value: 'Ingen' },
      { type: 'data', value: 'Navn på virksomheter' },
    ],
  }),
  tool({
    id: 'eiendomsregister',
    name: 'Eiendomsopplysninger',
    description: 'Henter matrikkelopplysninger om en eiendom. REST-verktøy fra Prøvekommunen.',
    publisher: { type: 'shared', name: 'Prøvekommunen' },
    version: '0.9',
    status: 'available',
    capabilities: ['Henter gårds- og bruksnummer, areal og reguleringsplan'],
    permissions: [
      { type: 'network', value: 'eiendom.provekommunen.example.no' },
      { type: 'secret', value: 'eiendom-klient (Maskinporten)' },
      { type: 'data', value: 'Adresse eller matrikkelnummer' },
    ],
  }),
  tool({
    id: 'folkeregister-oppslag',
    name: 'Folkeregisteret, begrenset oppslag',
    description:
      'Bekrefter at en person er bosatt i Norge, uten å hente andre opplysninger. MCP-server.',
    publisher: { type: 'shared', name: 'Eksempeldirektoratet' },
    version: '1.2',
    status: 'requires_approval',
    approver: 'digdir',
    policyBlock: {
      rule: 'personalData.approver',
      ownedBy: 'Digdir',
      text: 'Verktøyet behandler personopplysninger. Digdir godkjenner hvem som kan bruke det.',
    },
    capabilities: ['Svarer ja eller nei på om personen er bosatt i Norge'],
    permissions: [
      { type: 'network', value: 'mcp.eksempeldirektoratet.example.no' },
      { type: 'secret', value: 'Ingen. Plattformen logger inn med Maskinporten.' },
      {
        type: 'data',
        value: 'Fødselsnummer',
        note: 'Sendes bare til oppslaget, aldri til modellen',
      },
    ],
  }),
  tool({
    id: 'fagsystem-tilskudd',
    name: 'Tilskuddssystemet',
    description: 'Henter og oppdaterer saker i tilskuddssystemet. MCP-server fra Testetaten.',
    publisher: own,
    version: '1.0',
    status: 'pending_approval',
    pendingRequest: {
      id: 'req-fagsystem-1',
      by: 'Per Olsen',
      at: new Date(now.getTime() - 26 * 3_600_000).toISOString(),
      reason: 'Vedtaksutkast skal kunne hente saken selv',
    },
    capabilities: ['Henter en sak med vedlegg', 'Setter status på en sak', 'Kan endre data'],
    permissions: [
      { type: 'network', value: 'tilskudd.testetaten.example.no' },
      { type: 'secret', value: 'tilskudd-mcp', note: 'Lagret i hemmelighetene til Testetaten' },
      { type: 'data', value: 'Saksnummer og saksstatus', note: 'Kan skrive tilbake til saken' },
    ],
  }),
];

export const exampleExtraConnections: ConnectionView[] = [
  {
    id: 'tilskudd',
    name: 'Tilskuddssystemet',
    endpoint: 'https://tilskudd.testetaten.example.no/mcp',
    version: '1.0',
    allow: [{ host: 'tilskudd.testetaten.example.no' }],
    auth: { kind: 'bearer', secret: 'tilskudd-mcp' },
    tools: [],
    pending: [
      { name: 'tilskudd.hent_sak', description: 'Henter en sak med vedlegg' },
      { name: 'tilskudd.sett_status', description: 'Setter status på en sak' },
    ],
  },
  {
    id: 'enhetsregisteret',
    name: 'Enhetsregisteret',
    endpoint: 'https://data.brreg.example.no/mcp',
    version: '1.0',
    allow: [{ host: 'data.brreg.example.no' }],
    auth: null,
    tools: [
      { name: 'enhet.oppslag', description: 'Slår opp en organisasjon ut fra organisasjonsnummer' },
      { name: 'enhet.roller', description: 'Lister roller i en organisasjon' },
    ],
    pending: [],
  },
];

const hoursAgo = (now: Date, hours: number) =>
  new Date(now.getTime() - hours * 3_600_000).toISOString();

export const exampleToolSyncs = (now = new Date()): ToolConnectionView[] => [
  { id: 'arkiv', name: 'Arkivsøk', lastSync: { at: hoursAgo(now, 2), ok: true } },
  {
    id: 'tilskudd',
    name: 'Tilskuddssystemet',
    lastSync: {
      at: hoursAgo(now, 5),
      ok: false,
      code: 'auth_failed',
      message: 'Tilskuddssystemet svarte 401. Tokenet kan være utløpt.',
    },
  },
  {
    id: 'enhetsregisteret',
    name: 'Enhetsregisteret',
    lastSync: { at: hoursAgo(now, 26), ok: true },
  },
];
