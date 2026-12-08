import type {
  PlaygroundInput,
  PlaygroundInputField,
  PlaygroundModelOption,
  PlaygroundOptions,
  PlaygroundResult,
  PlaygroundRunRequest,
  PlaygroundRunResponse,
  PlaygroundServiceVersion,
  PlaygroundSetup,
  PlaygroundSource,
  PlaygroundStrategy,
  PlaygroundVariant,
  PlaygroundStreamEvent,
  RunStats,
} from '../api/playground';
import type { Figure } from '@genai/contracts/figures';
import { createFormat, type Format } from '@genai/i18n';
import { answerTokens, listCostPerAnswer } from '../model-cost';
import { notPricedLabel } from '../format';
import { isFree, kronerDigits } from '../models';
import { translator, type PlainKey, type T } from '../i18n';
import type { CatalogModel } from '../api/models';
import type { Residency, TimelineStep } from '../types';

const nbFormat = createFormat('nb');
const nbT = translator('nb');

export const sampleFileName = 'Søknad_2025_007.pdf';
export const evaluationQuestion = 'Hva sier evalueringene om digital veiledning?';
export const decisionQuestion =
  'Eksempel IL søker om 120 000 kr til nytt øvingslokale. Alle vilkår er oppfylt. Lag et vedtak.';
export const phoneQuestion = 'Hva står det i årsrapporten om ventetid på telefon?';

const draftOf = (
  setup: PlaygroundServiceVersion['setup'],
  version: number,
  strategy: PlaygroundStrategy,
) => ({
  latestVersion: version - 1,
  versions: [
    { version, draft: true, inUse: false, setup, strategy },
    { version: version - 1, draft: false, inUse: true, setup, strategy },
  ],
});

const agentLoop: PlaygroundStrategy = {
  id: 'agent-loop',
  version: 1,
  title: { nb: 'Agent (søker selv)', en: 'Agent (searches by itself)' },
  takesInstructions: true,
};

const stepFlow = (id: string, version: number, nb: string, en: string): PlaygroundStrategy => ({
  id: 'step-flow',
  version: 1,
  title: { nb: 'Fast arbeidsflyt', en: 'Fixed workflow' },
  takesInstructions: false,
  flow: { ref: `${id}@${version}`, id, version, title: { nb, en } },
});

export const examplePlaygroundOptions: PlaygroundOptions = {
  services: [
    {
      id: 'rapportassistenten',
      name: 'Rapportassistenten',
      chat: true,
      exampleQuestions: [evaluationQuestion, phoneQuestion],
      ...draftOf(
        {
          model: 'aivar/borealis-27b',
          datasets: ['digdir/kudos'],
          skills: [],
          blocks: ['hybridsok', 'rangering', 'personvernfilter', 'kildekrav'],
          output: 'text',
        },
        8,
        agentLoop,
      ),
    },
    {
      id: 'soknadsuttrekk',
      name: 'Søknadsuttrekk',
      ...draftOf(
        {
          model: 'aivar/qwen3-8',
          datasets: [],
          skills: [],
          blocks: ['personvernfilter', 'enhetsregisteret'],
          output: 'fields',
        },
        2,
        stepFlow('les-soknad', 2, 'Les søknaden', 'Read the application'),
      ),
    },
    {
      id: 'postsortering',
      name: 'Postsortering',
      ...draftOf(
        {
          model: 'aivar/qwen3-8',
          datasets: [],
          skills: ['sortere-post'],
          blocks: ['personvernfilter', 'saksnummer'],
          output: 'fields',
        },
        6,
        stepFlow('postsortering-flyt', 1, 'Sorter posten', 'Sort the mail'),
      ),
    },
  ],
  models: [
    {
      id: 'aivar/borealis-27b',
      name: 'Borealis 27B',
      dataLocation: 'norway',
      status: 'allowed',
      price: { inputPerThousand: 0.0119, outputPerThousand: 0.0952 },
    },
    {
      id: 'aivar/qwen3-8',
      name: 'Qwen3 8B',
      dataLocation: 'norway',
      status: 'allowed',
      price: { inputPerThousand: 0.0076, outputPerThousand: 0.0459 },
    },
    {
      id: 'foundry-openai/gpt-4.1',
      name: 'GPT-4.1 (Azure OpenAI)',
      dataLocation: 'eu',
      status: 'requires_approval',
      price: { inputPerThousand: 0.0184, outputPerThousand: 0.0736 },
      policy: {
        block: 'foundry-openai/gpt-4.1',
        rule: 'Data behandles i EU/EØS, men ikke i Norge. Digdir må godkjenne at Testetaten tar modellen i bruk før den kan prøves her.',
        ownedBy: 'Digdir',
        link: '#/building-blocks',
      },
    },
    {
      id: 'openai/gpt-5',
      name: 'GPT-5 (OpenAI)',
      dataLocation: 'global',
      status: 'not_allowed',
      price: null,
      policy: {
        block: 'openai/gpt-5',
        rule: 'Regelen er at data skal behandles i Norge eller EU/EØS. GPT-5 behandler data i USA. Regelen er plattforminnstillingen «Tillatt datalagring», som Digdir eier. Digdir kan endre den, og administratorer hos dere kan be Digdir om et unntak. Det gjelder også i prøveområdet.',
        ownedBy: 'Digdir',
        link: '#/settings',
      },
    },
    {
      id: 'foundry-openai/gpt-4o-2m-tps',
      name: 'GPT-4o',
      dataLocation: 'global',
      status: 'not_allowed',
      price: { inputPerThousand: 0.023, outputPerThousand: 0.092 },
      policy: {
        block: 'foundry-openai/gpt-4o-2m-tps',
        rule: 'Regelen er at data skal behandles i Norge eller EU/EØS. GPT-4o kan behandle data utenfor EU/EØS. Regelen er plattforminnstillingen «Tillatt datalagring», som Digdir eier.',
        ownedBy: 'Digdir',
        link: '#/settings',
      },
    },
  ],
  datasets: [
    { id: 'digdir/kudos', name: 'Kudos-rapporter' },
    { id: '999888777/nettsider', name: 'Nettsidene til Testetaten' },
    { id: '999888777/tilsynsrapporter-2025', name: 'Tilsynsrapporter 2025' },
    { id: '999888777/veiledere', name: 'Veiledere fra Statens eksempelverk' },
  ],
  skills: [
    { id: 'skrive-vedtaksbrev', name: 'Skrive vedtaksbrev' },
    { id: 'svare-innsynskrav', name: 'Svare på innsynskrav' },
    { id: 'sortere-post', name: 'Sortere post etter saksområde' },
    { id: 'oppsummere-horingssvar', name: 'Oppsummere høringssvar' },
    { id: 'klarsprak', name: 'Klarspråk i brev' },
  ],
  blocks: [
    { id: 'hybridsok', name: 'Hybridsøk' },
    { id: 'rangering', name: 'Rangering av treff' },
    { id: 'grafsok', name: 'Grafsøk' },
    { id: 'personvernfilter', name: 'Filtrering av personopplysninger' },
    { id: 'kildekrav', name: 'Kildekrav' },
    { id: 'lovdata', name: 'Lovdata' },
    { id: 'enhetsregisteret', name: 'Oppslag i Enhetsregisteret' },
    { id: 'saksnummer', name: 'Maskering av saksnummer' },
  ],
  testSets: [
    {
      id: 'rapport-sporsmal',
      name: 'Spørsmål om rapporter',
      cases: 40,
      service: 'rapportassistenten',
    },
    { id: 'rapport-avvis', name: 'Skal avvise', cases: 12, service: 'rapportassistenten' },
    { id: 'soknader-2025', name: 'Søknader 2025', cases: 25, service: 'soknadsuttrekk' },
    { id: 'vedtaksbrev', name: 'Testsett', cases: 10, skill: 'skrive-vedtaksbrev' },
  ],
  defaultBlocks: ['personvernfilter'],
  quota: { usedPercent: 94, monthlyTokens: 50_000_000 },
};

const modelFacts: Record<string, { pricePer1k: number; seconds: number }> = {
  'aivar/borealis-27b': { pricePer1k: 0.02, seconds: 3.4 },
  'aivar/qwen3-8': { pricePer1k: 0.01, seconds: 2.1 },
  'foundry-openai/gpt-4.1': { pricePer1k: 0.023, seconds: 5.1 },
  'openai/gpt-5': { pricePer1k: 0.043, seconds: 4.0 },
};

export const formatKr = (n: number | null, f: Format = nbFormat, t: T = nbT) =>
  n === null ? notPricedLabel(t) : f.currency(n, { digits: 2 });
export const addCost = (...costs: (number | null | undefined)[]) =>
  costs.some((c) => c === null) ? null : costs.reduce<number>((a, c) => a + (c ?? 0), 0);
export const formatSecondsShort = (ms: number, f: Format = nbFormat, t: T = nbT) =>
  t('common.seconds', { value: f.decimal(ms / 1000) });
export const formatCount = (n: number, f: Format = nbFormat) => f.number(Math.round(n));

export const locationShort = {
  norway: 'playground.locationNorway',
  eu: 'playground.locationEu',
  global: 'playground.locationGlobal',
} as const satisfies Record<Residency, PlainKey>;

export const shortModelName = (name: string) => name.replace(/\s*\(.*\)$/, '');

export const versionLabel = (v: PlaygroundServiceVersion, t: T = nbT) =>
  t(
    v.draft
      ? 'playground.versionDraft'
      : v.inUse
        ? 'playground.versionInUse'
        : 'playground.version',
    {
      version: v.version,
    },
  );

export const versionOf = (options: PlaygroundOptions, setup: PlaygroundSetup) => {
  const service = options.services.find((s) => s.id === setup.service?.id);
  const version = service?.versions.find((v) =>
    setup.service?.version === 'draft' ? v.draft : !v.draft && v.version === setup.service?.version,
  );
  return service && version ? { service, version } : undefined;
};

export const variantLabel = (variant: PlaygroundVariant, t: T = nbT) =>
  variant.title ?? (variant.id === 'default' ? t('playground.variantDefault') : variant.id);

export const variantOf = (options: PlaygroundOptions, setup: PlaygroundSetup) => {
  const variants = versionOf(options, setup)?.version.variants ?? [];
  return variants.find((v) => v.id === setup.service?.variant) ?? variants[0];
};

const serviceName = (options: PlaygroundOptions, setup: PlaygroundSetup, name: string, t: T) => {
  const variant = variantOf(options, setup);
  return variant ? `${name} (${variantLabel(variant, t)})` : name;
};

const nameIn = (list: { id: string; name: string; ref?: string }[], id: string) =>
  list.find((x) => x.id === id || x.ref === id)?.name ?? id;

export const modelOf = (options: PlaygroundOptions, id: string): PlaygroundModelOption =>
  options.models.find((m) => m.id === id) ?? {
    id,
    name: id,
    dataLocation: 'norway',
    status: 'allowed',
  };

export const setupChips = (options: PlaygroundOptions, setup: PlaygroundSetup, t: T = nbT) => {
  const chips: string[] = [];
  const found = versionOf(options, setup);
  if (found)
    chips.push(
      t('playground.chipService', {
        name: serviceName(options, setup, found.service.name, t),
        version: versionLabel(found.version, t).toLowerCase(),
      }),
    );
  chips.push(t('playground.chipModel', { name: modelOf(options, setup.model).name }));
  if (setup.datasets.length)
    chips.push(
      t('playground.chipDatasets', {
        names: setup.datasets.map((d) => nameIn(options.datasets, d)).join(', '),
      }),
    );
  if (setup.skills.length)
    chips.push(
      t('playground.chipSkills', {
        names: setup.skills.map((s) => nameIn(options.skills, s)).join(', '),
      }),
    );
  if (setup.blocks.length) chips.push(t('playground.chipBlocks', { count: setup.blocks.length }));
  chips.push(t(setup.output === 'fields' ? 'playground.chipExtract' : 'playground.chipChat'));
  return chips;
};

export const resultLabel = (options: PlaygroundOptions, setup: PlaygroundSetup, t: T = nbT) => {
  const found = versionOf(options, setup);
  const model = modelOf(options, setup.model).name;
  return found
    ? `${model} · ${serviceName(options, setup, found.service.name, t)}, ${versionLabel(found.version, t).toLowerCase()}`
    : model;
};

export const serviceSetup = (
  options: PlaygroundOptions,
  serviceId: string,
  version?: PlaygroundServiceVersion,
): PlaygroundSetup | undefined => {
  const service = options.services.find((s) => s.id === serviceId);
  const chosen = version ?? service?.versions[0];
  if (!service || !chosen) return undefined;
  return {
    service: { id: service.id, version: chosen.draft ? 'draft' : chosen.version },
    ...structuredClone(chosen.setup),
  };
};

const findId = (list: { id: string; name: string }[], idOrName: string) =>
  list.find((x) => x.id === idOrName || x.name === idOrName)?.id ?? idOrName;

const firstAllowed = (options: PlaygroundOptions) =>
  options.models.find((m) => m.status === 'allowed')?.id ?? options.models[0]?.id ?? '';

const defaultService = (options: PlaygroundOptions) =>
  options.services.find((s) => s.chat) ?? options.services[0];

export type PlaygroundContextKind = 'free' | 'service' | 'skill' | 'dataset';

export const initialSetup = (
  options: PlaygroundOptions,
  context: PlaygroundContextKind,
  name?: string,
): PlaygroundSetup => {
  const own = (patch: Partial<PlaygroundSetup>): PlaygroundSetup => ({
    model: firstAllowed(options),
    datasets: [],
    skills: [],
    blocks: options.defaultBlocks ?? [],
    output: 'text',
    ...patch,
  });
  if (context === 'skill' && name) return own({ skills: [findId(options.skills, name)] });
  if (context === 'dataset' && name) {
    const hybrid = options.blocks.find((b) => b.id === 'hybridsok');
    return own({
      datasets: [findId(options.datasets, name)],
      blocks: [...(hybrid ? [hybrid.id] : []), ...(options.defaultBlocks ?? [])],
    });
  }
  const wanted =
    context === 'service' && name ? findId(options.services, name) : defaultService(options)?.id;
  return (wanted ? serviceSetup(options, wanted) : undefined) ?? own({});
};

export const withNamedOptions = (
  options: PlaygroundOptions,
  context: PlaygroundContextKind,
  name?: string,
): PlaygroundOptions => {
  if (!name) return options;
  if (context === 'skill' && !options.skills.some((s) => s.id === name || s.name === name))
    return { ...options, skills: [...options.skills, { id: name, name }] };
  if (context === 'dataset' && !options.datasets.some((d) => d.id === name || d.name === name))
    return { ...options, datasets: [...options.datasets, { id: name, name }] };
  return options;
};

export const suggestionsFor = (options: PlaygroundOptions, setup: PlaygroundSetup) =>
  options.services.find((s) => s.id === setup.service?.id)?.exampleQuestions ?? [];

export const fileNameOf = (input: Extract<PlaygroundInput, { file: unknown }>) =>
  typeof input.file === 'string'
    ? input.file.slice(input.file.lastIndexOf('/') + 1)
    : (input.file.name ?? sampleFileName);

export const questionOf = (input: PlaygroundInput, t: T = nbT) =>
  'fields' in input
    ? [
        Object.values(input.fields)
          .map((v) => (Array.isArray(v) ? v.join(', ') : String(v)))
          .join(' · '),
        input.text ?? '',
      ]
        .filter(Boolean)
        .join('\n')
    : 'text' in input
      ? input.text
      : t('playground.extractQuestion', { file: fileNameOf(input) });

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const inputFieldsOf = (definition: unknown): PlaygroundInputField[] => {
  const fields = asObject(asObject(asObject(definition).spec).input).fields;
  return Array.isArray(fields)
    ? fields
        .map(asObject)
        .filter((f) => typeof f.id === 'string' && typeof f.kind === 'string')
        .map((f) => f as unknown as PlaygroundInputField)
    : [];
};

export const withOptionsFrom = (
  fields: PlaygroundInputField[],
  resolved: PlaygroundInputField[] | undefined,
) =>
  fields.map((f) => {
    const options = f.optionsFrom && resolved?.find((r) => r.id === f.id)?.options;
    return options?.length ? { ...f, options } : f;
  });

export const sourceTitle = (source: PlaygroundSource) =>
  source.title ?? source.document ?? source.chunkId;

const kudosDocument =
  /^(?:digdir:\/\/doc\/|https:\/\/kudos\.dfo\.no\/dokument\/)(\d{1,10})(?:[/?#].*)?$/;

export const sourceUrl = (source: PlaygroundSource) => {
  const url = source.url?.trim();
  const legacy = url ? kudosDocument.exec(url)?.[1] : source.document;
  if (legacy && /^\d{1,10}$/.test(legacy))
    return source.title
      ? `https://kudos.dfo.no/dokumenter?query=${encodeURIComponent(source.title)}`
      : undefined;
  if (url && /^https?:\/\//.test(url)) return url;
  return undefined;
};

/**
 * The source's PDF at its page, from an http(s) file address only; for a source with no page, its
 * web page at the element it starts in, `#<id>` percent-encoded (issue 1351).
 */
export const sourcePageLink = (source: PlaygroundSource) => {
  if (source.page === undefined) {
    const page = sourceUrl(source)?.split('#', 1)[0];
    const id = source.elementId;
    return page && id ? `${page}#${encodeURIComponent(id)}` : undefined;
  }
  const file = source.fileUrl?.trim();
  if (!file || !/^https?:\/\//i.test(file)) return undefined;
  return `${file.split('#', 1)[0]}#page=${source.page}`;
};

export const sourceExcerpt = (source: PlaygroundSource) =>
  (source.excerpt ?? source.text ?? '').trim() || undefined;

export const sourceFacts = (source: PlaygroundSource, f: Format = nbFormat, t: T = nbT) => {
  if (source.tool) return t('playground.sourceTool');
  const date = source.publishedAt ? new Date(source.publishedAt) : undefined;
  return date && !Number.isNaN(date.getTime())
    ? t('playground.sourcePublished', { date: f.date(date, 'long') })
    : undefined;
};

export const sourceDataset = (source: PlaygroundSource) => {
  const qualifiedId = [source.document, source.chunkId].find((id) => id?.includes('::'));
  return qualifiedId?.split('::')[0];
};

const valueText = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(valueText).join(', ')
    : value === null || value === undefined
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);

export const fieldEntries = (fields: Record<string, unknown>) =>
  Object.entries(fields).map(([name, value]) => ({ name, value: valueText(value) }));

export const searchNoteText = (count: number, t: T = nbT) =>
  t('playground.searchNoteText', { count });

let runCounter = 0;

const source = (chunkId: string, title: string, document: string, page: number, score: number) => ({
  chunkId,
  title,
  document,
  headers: [`side ${page}`],
  position: page,
  score,
});

const decimal = (n: number) => n.toFixed(2).replace('.', ',');

type StepLanguage = 'nb' | 'en';

const stepWords = {
  nb: {
    trigger: 'Spørsmål i prøveområdet',
    received: 'Oppgaven ble mottatt',
    plan: 'Planla søket',
    planned: (n: number) => `Genererte ${n} søk`,
    costLabel: 'Kostnad',
    underOre: 'under 0,01 kr',
    searches: 'Søk',
    search: 'Søk',
    hits: (n: number) => `${n} treff`,
    best: 'Etter rangering (relevans 0 til 1)',
    relevance: (n: string) => `relevans ${n}`,
    note: 'Søkemerknad',
    skipped: (n: number) => `${n} dokumenter hoppet over`,
    skippedBy: 'Søkemotoren hoppet over',
    read: (n: number) => `Leste ${n} tekstbiter`,
    from: (n: number) => `fra ${n} ${n === 1 ? 'dokument' : 'dokumenter'}`,
    readFile: 'Leste filen',
    pages: '4 sider',
    model: 'Modellkall',
    modelLabel: 'Modell',
    inOut: (i: string, o: string) => `${i} inn, ${o} ut`,
    answer: 'Svar',
    withSources: (n: number) => `Svar med ${n} ${n === 1 ? 'kilde' : 'kilder'}`,
    delivered: 'Svaret ble levert',
    phasePlan: 'Planlegg',
    phaseSearch: 'Søk og les',
    phaseAssess: 'Vurder grunnlaget',
    phaseAnswer: 'Svar',
    assessed: 'Vurderte grunnlaget',
    enough: (n: number) =>
      `Grunnlaget holder: ${n} ${n === 1 ? 'kilde dekker' : 'kilder dekker'} spørsmålet`,
    notEnough: 'Grunnlaget holder ikke ennå, søker videre',
    rank: 'Ranger treff',
    kept: (n: number, of: number) => `Beholdt ${n} av ${of} treff`,
    found: 'Treff fra søket',
    deliver: 'Lever svar med kilder',
  },
  en: {
    trigger: 'Question in the playground',
    received: 'The task was received',
    plan: 'Planned the search',
    planned: (n: number) => `Generated ${n} ${n === 1 ? 'search' : 'searches'}`,
    costLabel: 'Cost',
    underOre: 'under NOK 0.01',
    searches: 'Searches',
    search: 'Search',
    hits: (n: number) => `${n} hits`,
    best: 'After ranking (relevance 0 to 1)',
    relevance: (n: string) => `relevance ${n}`,
    note: 'Search note',
    skipped: (n: number) => `${n} documents skipped`,
    skippedBy: 'The search engine skipped',
    read: (n: number) => `Read ${n} chunks`,
    from: (n: number) => `from ${n} ${n === 1 ? 'document' : 'documents'}`,
    readFile: 'Read the file',
    pages: '4 pages',
    model: 'Model call',
    modelLabel: 'Model',
    inOut: (i: string, o: string) => `${i} in, ${o} out`,
    answer: 'Answer',
    withSources: (n: number) => `Answer with ${n} ${n === 1 ? 'source' : 'sources'}`,
    delivered: 'The answer was delivered',
    phasePlan: 'Plan',
    phaseSearch: 'Search and read',
    phaseAssess: 'Assess the basis',
    phaseAnswer: 'Answer',
    assessed: 'Assessed the basis',
    enough: (n: number) =>
      `The basis holds: ${n} ${n === 1 ? 'source covers' : 'sources cover'} the question`,
    notEnough: 'The basis does not hold yet, searching again',
    rank: 'Rank the hits',
    kept: (n: number, of: number) => `Kept ${n} of ${of} hits`,
    found: 'Hits from the search',
    deliver: 'Deliver the answer with sources',
  },
};

type RunShape = 'agent' | 'recipe' | 'plain';

interface Call {
  input: number;
  output: number;
  cost: number | null;
}

interface SearchRound {
  query: string;
  hits: PlaygroundSource[];
  found: PlaygroundSource[];
  chunks: number;
  enough: boolean;
  assess?: Call;
}

interface RunPlan {
  shape: RunShape;
  rounds: SearchRound[];
  plan?: Call;
  answer: Call;
  speed: number;
}

const roundTo = (n: number) => Math.round(n * 10) / 10;

const enFormat = createFormat('en');

const costText = (cost: number, language: StepLanguage) =>
  cost < 0.01
    ? stepWords[language].underOre
    : (language === 'en' ? enFormat : nbFormat).currency(cost, { digits: 2 });

const callBlock = (call: Call, language: StepLanguage) => {
  const w = stepWords[language];
  const f = language === 'en' ? enFormat : nbFormat;
  const rows: [string, string][] = [
    ['Tokens', w.inOut(formatCount(call.input, f), formatCount(call.output, f))],
  ];
  if (call.cost !== null) rows.push([w.costLabel, costText(call.cost, language)]);
  return { kind: 'kv' as const, rows };
};

const exampleSteps = (
  result: PlaygroundResult,
  question: string,
  modelName: string,
  extract: boolean,
  language: StepLanguage,
  plan: RunPlan,
): { steps: TimelineStep[]; stats: RunStats; timeMs: number } => {
  const w = stepWords[language];
  const sources = result.sources;
  const documents = new Set(sources.map((s) => s.title ?? s.chunkId)).size;
  const agent = plan.shape === 'agent';
  const recipe = plan.shape === 'recipe';
  const chunks = plan.rounds.reduce((sum, r) => sum + r.chunks, 0);
  let at = 0;
  const timed = (step: Omit<TimelineStep, 'at'> & { durationSeconds: number }): TimelineStep => {
    const out = { ...step, at: roundTo(at), durationSeconds: roundTo(step.durationSeconds) };
    at += out.durationSeconds;
    return out;
  };
  const steps: TimelineStep[] = [
    {
      id: 'e0',
      type: 'trigger',
      title: w.trigger,
      summary: w.received,
      at: 0,
      blocks: question ? [{ kind: 'quote', text: question }] : [],
    },
  ];
  const hitList = (hits: PlaygroundSource[]): TimelineStep['blocks'][number] => ({
    kind: 'list',
    label: w.best,
    items: [...hits]
      .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .map((s): [string, string] => [
        sourceTitle(s),
        s.score === undefined ? '' : w.relevance(decimal(s.score)),
      ]),
  });
  const note = (): TimelineStep | undefined =>
    result.searchNotes.length
      ? {
          id: 'e-note',
          type: 'searchnote',
          title: w.note,
          summary: w.skipped(result.searchNotes.length),
          at: roundTo(at),
          warning: true,
          blocks: [
            {
              kind: 'list',
              label: w.skippedBy,
              items: result.searchNotes.map((n): [string, string] => [n.document, n.reason]),
            },
          ],
          ...(agent ? { phase: w.phaseSearch, iteration: 1 } : {}),
        }
      : undefined;
  if (sources.length && !extract) {
    if (agent && plan.plan)
      steps.push(
        timed({
          id: 'e-plan',
          type: 'plan',
          title: w.plan,
          summary: w.planned(plan.rounds.length),
          durationSeconds: plan.speed * (0.2 + plan.plan.input / 900),
          tokens: plan.plan.input + plan.plan.output,
          model: modelName,
          blocks: [
            { kind: 'list', label: w.searches, items: plan.rounds.map((r) => r.query) },
            callBlock(plan.plan, language),
          ],
          raw: { kind: 'plan', queries: plan.rounds.map((r) => r.query) },
          phase: w.phasePlan,
        }),
      );
    plan.rounds.forEach((round, i) => {
      const iteration = agent ? { phase: w.phaseSearch, iteration: i + 1 } : {};
      const total = round.hits.length * 4 + 2;
      steps.push(
        timed({
          id: `e-search-${i + 1}`,
          type: 'search',
          title: w.search,
          summary: `«${round.query}» · ${w.hits(total)}`,
          durationSeconds: 0.3,
          blocks: [
            {
              kind: 'list',
              label: w.found,
              items: round.found.map((s): [string, string] => [sourceTitle(s), '']),
            },
          ],
          raw: {
            kind: 'retrieval',
            query: round.query,
            hits: round.found.map((s) => ({ id: s.chunkId })),
          },
          ...iteration,
        }),
      );
      const skipped = i === 0 ? note() : undefined;
      if (skipped) steps.push(skipped);
      steps.push(
        timed({
          id: `e-rank-${i + 1}`,
          type: 'rank',
          title: w.rank,
          summary: w.kept(round.hits.length, total),
          durationSeconds: 0.2,
          blocks: [hitList(round.hits)],
          ...iteration,
        }),
      );
      if (!recipe)
        steps.push(
          timed({
            id: `e-read-${i + 1}`,
            type: 'read',
            title: w.read(round.chunks),
            summary: w.from(new Set(round.hits.map((s) => s.title ?? s.chunkId)).size),
            durationSeconds: 0.2,
            blocks: [],
            ...iteration,
          }),
        );
      if (agent && round.assess)
        steps.push(
          timed({
            id: `e-assess-${i + 1}`,
            type: 'assess',
            title: w.assessed,
            summary: round.enough ? w.enough(sources.length) : w.notEnough,
            durationSeconds: plan.speed * (0.15 + round.assess.input / 3000),
            tokens: round.assess.input + round.assess.output,
            model: modelName,
            blocks: [callBlock(round.assess, language)],
            phase: w.phaseAssess,
            iteration: i + 1,
          }),
        );
    });
  }
  if (extract)
    steps.push(
      timed({
        id: 'e-read',
        type: 'read',
        title: w.readFile,
        summary: w.pages,
        durationSeconds: 0.5,
        blocks: [],
      }),
    );
  const answer = plan.answer;
  const f = language === 'en' ? enFormat : nbFormat;
  const inOut = w.inOut(formatCount(answer.input, f), formatCount(answer.output, f));
  steps.push(
    timed({
      id: 'e-model',
      type: 'model',
      title: w.model,
      summary: `${modelName} · ${inOut}`,
      durationSeconds: plan.speed * (0.4 + answer.input / 6000 + answer.output / 120),
      tokens: answer.input + answer.output,
      model: modelName,
      ...(agent ? { phase: w.phaseAnswer } : {}),
      blocks: [callBlock(answer, language)],
    }),
  );
  if (recipe && sources.length)
    steps.push(
      timed({
        id: 'e-deliver',
        type: 'deliver',
        title: w.deliver,
        summary: w.withSources(sources.length),
        durationSeconds: 0.1,
        blocks: [],
      }),
    );
  const total = roundTo(at);
  steps.push({
    id: 'e-result',
    type: 'result',
    title: w.answer,
    summary: sources.length ? w.withSources(sources.length) : w.delivered,
    at: total,
    blocks: [],
  });
  const assessed = plan.rounds.filter((r) => r.assess).length;
  return {
    timeMs: Math.round(total * 1000),
    steps,
    stats: {
      iterations: agent ? plan.rounds.length : 0,
      toolCalls: 0,
      chunksRead: extract ? 0 : chunks,
      documents: extract ? 1 : documents,
      warnings: result.searchNotes.length ? [searchNoteText(result.searchNotes.length)] : [],
      inputTokens: result.tokensIn,
      outputTokens: result.tokensOut,
      byModel: [
        {
          model: modelName,
          inputTokens: result.tokensIn,
          outputTokens: result.tokensOut,
          calls: 1 + (plan.plan ? 1 : 0) + assessed,
        },
      ],
    },
  };
};

const hashOf = (text: string) => {
  let h = 7;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type Doc = [string, string, number];

interface Subject {
  match: RegExp;
  word: string;
  phrase: string;
  source: Doc;
  evaluation: Doc;
  figure?: string;
}

const subjects: Subject[] = [
  {
    match: /barnehage/iu,
    word: 'tilsyn barnehager',
    phrase: 'tilsynet med barnehagene',
    source: ['tb-25', 'Tilsyn med barnehager, sluttrapport 2025', 9],
    evaluation: ['ev-tb', 'Evaluering av barnehagetilsynet (2024)', 14],
  },
  {
    match: /tilsyn/iu,
    word: 'tilsyn',
    phrase: 'tilsynene',
    source: ['ts-25', 'Tilsynsrapport 2025', 4],
    evaluation: ['ev-ts', 'Evaluering av tilsynsordningen (2025)', 8],
    figure: 'Det ble gjennomført 312 tilsyn i 2025, 18 flere enn i 2024 [1].',
  },
  {
    match: /klage/iu,
    word: 'klagebehandling',
    phrase: 'klagebehandlingen',
    source: ['kb-25', 'Klagestatistikk 2025', 3],
    evaluation: ['kb-24', 'Evaluering av klagebehandlingen (2024)', 11],
    figure: 'Det kom inn 1 284 klager i 2025, omtrent like mange som året før [1].',
  },
  {
    match: /saksbehandlingstid|ventetid/iu,
    word: 'saksbehandlingstid',
    phrase: 'saksbehandlingstiden',
    source: ['sb-24', 'Måling av saksbehandlingstid 2024', 6],
    evaluation: ['ev-sb', 'Evaluering av saksbehandlingen i regionene (2022)', 21],
    figure: 'Gjennomsnittlig saksbehandlingstid var 41 dager i 2024, ned fra 47 dager i 2023 [1].',
  },
  {
    match: /tilskudd/iu,
    word: 'tilskudd',
    phrase: 'tilskuddsforvaltningen',
    source: ['tu-24', 'Tilskuddsrapport 2024', 7],
    evaluation: ['tf-24', 'Evaluering av tilskuddsforvaltningen (2024)', 15],
    figure: 'Det ble utbetalt 212 millioner kroner i tilskudd i 2024 [1].',
  },
  {
    match: /digitali/iu,
    word: 'digitalisering',
    phrase: 'digitaliseringen',
    source: ['dg-24', 'Digitaliseringsrapport 2024', 8],
    evaluation: ['ev-dg', 'Evaluering av digitaliseringsprogrammet (2024)', 16],
  },
  {
    match: /internkontroll/iu,
    word: 'internkontroll',
    phrase: 'internkontrollen',
    source: ['ik-23', 'Gjennomgang av internkontrollen (2023)', 7],
    evaluation: ['ev-ik', 'Evaluering av internkontrollen (2023)', 10],
  },
  {
    match: /sykefravær/iu,
    word: 'sykefravær',
    phrase: 'sykefraværet',
    source: ['sf-24', 'Årsrapport 2024, kapittel om personal', 31],
    evaluation: ['ev-ia', 'Evaluering av IA-arbeidet (2024)', 5],
    figure: 'Sykefraværet var 6,1 prosent i 2024, ned fra 6,8 prosent året før [1].',
  },
  {
    match: /fornøyd|brukerundersøk|bruker/iu,
    word: 'brukertilfredshet',
    phrase: 'brukertilfredsheten',
    source: ['bu-25', 'Brukerundersøkelse 2025', 6],
    evaluation: ['ev-bd', 'Evaluering av brukerdialogen (2025)', 9],
    figure: '78 prosent av brukerne var fornøyde i 2025, mot 74 prosent i 2024 [1].',
  },
  {
    match: /evaluering.*(publisert|ble)/iu,
    word: 'evalueringer',
    phrase: 'evalueringsarbeidet',
    source: ['ev-23', 'Oversikt over evalueringer 2023', 2],
    evaluation: ['ev-23', 'Oversikt over evalueringer 2023', 2],
    figure: 'Det ble publisert 14 evalueringer i 2023 [1].',
  },
];

const fallbackSubject: Subject = {
  match: /$^/u,
  word: 'evalueringer',
  phrase: 'området',
  source: ['ar-24', 'Årsrapport 2024', 18],
  evaluation: ['hf-24', 'Sammenstilling av evalueringer 2024', 3],
};

const evaluationReports: Doc[] = [
  ['ev-dv', 'Evaluering av digital veiledning (2023)', 12],
  ['ev-kv', 'Evaluering av kvalitetssystemet (2022)', 17],
  ['ev-ro', 'Evaluering av regionreformen i etaten (2021)', 24],
  ['ev-sm', 'Sluttevaluering av samhandlingsprosjektet (2024)', 6],
  ['hf-24', 'Sammenstilling av evalueringer 2024', 3],
];

const otherDocuments: Doc[] = [
  ['ar-23', 'Årsrapport 2023', 22],
  ['tb-24', 'Tildelingsbrev 2024', 5],
  ['ks-21', 'Kanalstrategi for veiledning 2021–2025', 4],
  ['rr-24', 'Riksrevisjonens merknader 2024', 22],
  ['vp-25', 'Virksomhetsplan 2025', 11],
  ['uk-22', 'Utredning om kanalvalg (2022)', 3],
];

interface Angle {
  match: RegExp;
  word: string;
  long: (s: string) => string;
  short: (s: string) => string;
  source: Doc;
}

const angles: Angle[] = [
  {
    match: /svakhet|kritikk|svak|problem/iu,
    word: 'svakheter',
    long: (s) =>
      `Evalueringene peker på to svakheter ved ${s}. Oppfølgingen varierer mye mellom regionene [1], og resultatene måles for sjelden til at endringer synes [2].`,
    short: (s) => `Oppfølgingen av ${s} varierer mye mellom regionene [1].`,
    source: ['rr-24', 'Riksrevisjonens merknader 2024', 22],
  },
  {
    match: /anbefal/iu,
    word: 'anbefalinger',
    long: (s) =>
      `Rapportene gir to anbefalinger for ${s}: felles maler for vurderingene [1] og en årlig gjennomgang av resultatene [2].`,
    short: (s) => `Rapportene anbefaler felles maler for ${s} [1].`,
    source: ['an-24', 'Anbefalinger fra evalueringsutvalget (2024)', 5],
  },
  {
    match: /utvikl|siden 20|endret/iu,
    word: 'utvikling',
    long: (s) =>
      `${capitalized(s)} har endret seg i to trinn siden 2020: kortere ventetid etter digitaliseringen i 2021 [1], og jevnere kvalitet etter de nye rutinene i 2023 [2].`,
    short: (s) => `${capitalized(s)} ble bedre etter digitaliseringen i 2021 [1].`,
    source: ['ut-23', 'Utviklingsrapport 2020 til 2023', 12],
  },
  {
    match: /hvilken rapport|mest om/iu,
    word: 'rapport',
    long: (s) =>
      `Mest om ${s} står i fagrapporten, kapittel 4 [1]. Årsrapporten har en kortere omtale [2].`,
    short: (s) => `Mest om ${s} står i fagrapporten, kapittel 4 [1].`,
    source: ['ar-24', 'Årsrapport 2024', 18],
  },
  {
    match: /hovedfunn|funn|sier evalueringene|konklu/iu,
    word: 'hovedfunn',
    long: (s) =>
      `Hovedfunnet er at ${s} har blitt bedre siden 2022 [1]. Effekten er minst i små kommuner med få ansatte [2].`,
    short: (s) => `${capitalized(s)} har blitt bedre siden 2022 [1].`,
    source: ['hf-24', 'Sammenstilling av evalueringer 2024', 3],
  },
];

const gapAnswer = (topic: string, short: boolean) =>
  short
    ? `Dokumentene sier lite om ${topic}. Den nærmeste rapporten omtaler det bare kort [1].`
    : `Dokumentene sier lite om ${topic}. Den nærmeste rapporten omtaler det bare kort [1], og en annen peker på hva som bør måles videre [2].`;

const figureQuestion = /hvor mange|hvor mye|hvor stor|andel|gjennomsnitt/iu;

const poolAnswer = (question: string, short: boolean) => {
  const subject = subjects.find((s) => s.match.test(question));
  const about = subject ?? fallbackSubject;
  const evaluating = /evaluer/iu.test(question);
  const seed = hashOf(question);
  const lead = evaluating ? about.evaluation : about.source;
  const anotherEvaluation = (): Doc => {
    const pool = evaluationReports.filter((d) => d[0] !== lead[0]);
    return pool[seed % pool.length] as Doc;
  };
  if (figureQuestion.test(question)) {
    const text = subject?.figure ?? gapAnswer(topicOf(question), true);
    return { text, sources: [lead], queries: [`${about.word} tall`, `${about.word} statistikk`] };
  }
  const angle = angles.find((a) => a.match.test(question));
  if (!angle && !subject)
    return {
      text: gapAnswer(topicOf(question), short),
      sources: [
        lead,
        evaluating ? anotherEvaluation() : (otherDocuments[seed % otherDocuments.length] as Doc),
      ],
      queries: ['evalueringer oversikt', 'utredning måling'],
    };
  const chosen = angle ?? (angles.at(-1) as Angle);
  const second =
    evaluating && !/evaluer/iu.test(chosen.source[1]) ? anotherEvaluation() : chosen.source;
  return {
    text: short ? chosen.short(about.phrase) : chosen.long(about.phrase),
    sources: [lead, second[0] === lead[0] ? anotherEvaluation() : second],
    queries: [`${about.word} ${chosen.word}`, evaluating ? `evaluering ${about.word}` : about.word],
  };
};

const tokenizerOf = (id: string) =>
  /nora/iu.test(id) ? 1.04 : /qwen/iu.test(id) ? 0.98 : /gpt/iu.test(id) ? 0.96 : 1;

const phrasings: [RegExp, [RegExp, string][]][] = [
  [
    /nora/iu,
    [
      [/peker på/gu, 'trekker fram'],
      [/Hovedfunnet er at/gu, 'Det viktigste funnet er at'],
      [/Rapportene gir/gu, 'Rapportene kommer med'],
    ],
  ],
  [
    /qwen/iu,
    [
      [/peker på/gu, 'viser'],
      [/Hovedfunnet er at/gu, 'Funnet er at'],
    ],
  ],
  [
    /gpt/iu,
    [
      [/peker på/gu, 'fremhever'],
      [/har blitt bedre/gu, 'er blitt bedre'],
    ],
  ],
];

const phrasedFor = (model: string, text: string) =>
  (phrasings.find(([match]) => match.test(model))?.[1] ?? []).reduce(
    (out, [from, to]) => out.replace(from, to),
    text,
  );

const numberWords: Record<string, number> = {
  én: 1,
  en: 1,
  ett: 1,
  to: 2,
  tre: 3,
  fire: 4,
  fem: 5,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const lengthRuleOf = (instructions: string) => {
  const limits = [
    ...instructions.matchAll(
      /(?:høyst|maks(?:imalt)?|at most|no more than|i)\s+(\d+|\p{L}+)\s+(?:setning|sentence)/giu,
    ),
  ]
    .map((m) => Number(m[1]) || numberWords[(m[1] ?? '').toLowerCase()])
    .filter((n): n is number => n !== undefined && n > 0);
  const sentences = limits.length ? Math.min(...limits) : undefined;
  return {
    sentences,
    short:
      sentences === 1 ||
      /(?:svært|veldig|ekstra|helt) kort|så kort som mulig|kortest mulig|very (?:short|brief)/iu.test(
        instructions,
      ),
  };
};

const firstSentences = (text: string, n: number) => {
  let count = 0;
  for (const end of text.matchAll(/(?<=[\p{L}\]]\.)\s+/gu)) {
    count += 1;
    if (count === n) return text.slice(0, end.index);
  }
  return text;
};

const stopWords = new Set(
  'hva sier om i de det den er og for med av på til hvilke hvilken hvordan hvor ble gitt har vi en et som fra at mest står noe kan mange mye stor hadde gikk går the what about in of and'.split(
    ' ',
  ),
);

const keyTermsOf = (question: string) => {
  const words = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/u)
    .filter((w) => w && !stopWords.has(w));
  const rest = words.filter((w) => !/^evaluer/u.test(w));
  return [...rest, ...(rest.length < words.length ? ['evalueringer'] : [])].join(' ');
};

const topicOf = (question: string) =>
  /\b(?:om|about)\s+(.+?)[?.!]*$/iu.exec(question)?.[1] ?? keyTermsOf(question);

const instructionsOf = (setup: PlaygroundSetup) => {
  const definition = setup.service?.definition as
    { spec?: { strategy?: { config?: { instructions?: unknown } } } } | undefined;
  const configured = definition?.spec?.strategy?.config?.instructions;
  return [
    setup.instructions ?? '',
    typeof configured === 'string' ? configured : '',
    ...Object.values(setup.service?.files ?? {}),
  ].join('\n');
};

const strategyIdOf = (options: PlaygroundOptions, setup: PlaygroundSetup) => {
  const definition = setup.service?.definition as
    { spec?: { strategy?: { id?: string } } } | undefined;
  return (
    definition?.spec?.strategy?.id ??
    options.services
      .find((s) => s.id === setup.service?.id)
      ?.versions.find((v) => v.version === setup.service?.version)?.strategy?.id
  );
};

const speedOf = (name: string) => {
  const size = Number(/(\d+)\s*B\b/u.exec(name)?.[1]);
  return Number.isFinite(size) && size > 0 ? 0.6 + size / 40 : 1.2;
};

const roundsOf = (
  cited: PlaygroundSource[],
  queries: string[],
  agent: boolean,
  seed: number,
  datasetName: string,
  evaluating: boolean,
): SearchRound[] => {
  const count = agent ? answerTokens.agentRounds : 1;
  const own = new Set(cited.flatMap((s) => [s.chunkId, s.title]));
  return Array.from({ length: count }, (_, r) => {
    const query = queries[r] ?? `${queries[0] ?? ''} rapport`;
    const found = count === 1 ? cited : cited.filter((_, i) => i % count === r);
    const jitter = (hashOf(query) % 7) / 100;
    const others = [0, 1, 2]
      .map((k) => otherDocuments[(seed + r * 3 + k) % otherDocuments.length] as Doc)
      .filter((d) => !own.has(d[0]) && !own.has(d[1]))
      .slice(0, 2)
      .map(([id, title, page], k) =>
        source(id, title, datasetName, page, Math.round((0.68 - k * 0.09 - jitter) * 100) / 100),
      );
    const isEvaluation = (s: PlaygroundSource) => /evaluer/iu.test(s.title ?? '');
    const lead = cited.find(isEvaluation) ?? cited[0];
    const top = Math.max(0, ...found.map((s) => s.score ?? 0));
    const best =
      found.length && (!evaluating || found.some(isEvaluation))
        ? found
        : [
            ...(lead
              ? [
                  {
                    ...lead,
                    score:
                      Math.round(
                        (found.length ? Math.min(0.95, top + 0.03) : (lead.score ?? 0.8) - 0.07) *
                          100,
                      ) / 100,
                  },
                ]
              : []),
            ...found,
          ];
    return {
      query,
      hits: [...best, ...others],
      found: [...others.slice(0, 1), ...best, ...others.slice(1)],
      chunks: answerTokens.chunksPerRound,
      enough: r === count - 1,
    };
  });
};

const units: [string, string, string][] = [
  ['Digitaliseringsdirektoratet', 'Digdir', '991825827'],
  ['Datatilsynet', '', '974761467'],
  ['Direktoratet for forvaltning og økonomistyring', 'DFØ', '986252932'],
  ['Statsbygg', '', '971278374'],
];

export const exampleOrganisationFigure: Figure = {
  title: {
    nb: 'Virksomheter under Digitaliserings- og forvaltningsdepartementet',
    en: 'Units under the Ministry of Digitalisation and Public Governance',
  },
  table: {
    columns: [
      { key: 'name', label: { nb: 'Navn', en: 'Name' } },
      { key: 'abbreviation', label: { nb: 'Forkortelse', en: 'Abbreviation' } },
      { key: 'orgnr', label: { nb: 'Org.nr.', en: 'Org. no.' } },
    ],
    rows: units.map(([name, abbreviation, orgnr]) => ({
      name,
      abbreviation: abbreviation || null,
      orgnr,
    })),
  },
  tree: {
    root: 'Digitaliserings- og forvaltningsdepartementet',
    items: units.map(([name, abbreviation]) => (abbreviation ? `${name} (${abbreviation})` : name)),
  },
  source: {
    cite: {
      nb: 'Kilde: Enhetsregisteret, per 4.12.2026.',
      en: 'Source: Enhetsregisteret, as of 2026-12-04.',
    },
    credit: {
      nb: 'Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av Brønnøysundregistrene.',
      en: 'Contains data under the Norwegian licence for Open Government data (NLOD) distributed by the Brønnøysund Register Centre.',
    },
  },
};

export const exampleResult = (
  options: PlaygroundOptions,
  setup: PlaygroundSetup,
  input: PlaygroundInput,
  runId = `tp${++runCounter}`,
  language: StepLanguage = 'nb',
): PlaygroundResult => {
  const model = modelOf(options, setup.model);
  const facts = modelFacts[setup.model];
  const rule = lengthRuleOf(instructionsOf(setup));
  const short = rule.short || /qwen/iu.test(setup.model);
  const question = questionOf(input);
  const seed = hashOf(question);
  const datasetName = setup.datasets[0] ? nameIn(options.datasets, setup.datasets[0]) : '';
  const extract = setup.output === 'fields';
  let result: Pick<
    PlaygroundResult,
    'text' | 'fields' | 'sources' | 'searchNotes' | 'citations' | 'figures'
  > = {
    sources: [],
    searchNotes: [],
  };
  let fixed: [number, number] | undefined;
  let queries: string[] = [question.toLowerCase().replace(/[?.!]+$/u, '')];
  if (extract) {
    result.fields = {
      'Søkers navn': 'Eksempel IL',
      Organisasjonsnummer: '912 345 678',
      'Omsøkt beløp': short ? '1 200 000 kr (usikker: tallet står to steder)' : '1 200 000 kr',
      Formål: 'Nytt øvingslokale',
      Kontaktperson: 'Holdes utenfor loggen',
    };
    fixed = [2980, 140];
  } else if (
    setup.skills.includes('skrive-vedtaksbrev') &&
    /vedtak|søker|tilskudd/i.test(question)
  ) {
    result.text = short
      ? 'Vedtak om tilskudd til Eksempel IL\n\nDere får 120 000 kroner i tilskudd til nytt øvingslokale. Alle vilkår i forskriften § 4 er oppfylt.\n\nDere kan klage innen tre uker.'
      : 'Vedtak om tilskudd til Eksempel IL, sak 2026/1234\n\nDere får 120 000 kroner i tilskudd til nytt øvingslokale.\n\nVi har lagt vekt på at alle vilkårene i forskrift om tilskudd § 4 er oppfylt.\n\nDere kan klage på vedtaket. Klagefristen er tre uker fra dere mottok dette brevet.';
    result.sources = [
      { chunkId: 'lovdata-1', title: 'Forskrift om tilskudd § 4', document: 'Lovdata' },
    ];
    queries = ['tilskudd vilkår forskrift'];
  } else if (/statens organisering/i.test(question)) {
    result.text =
      'Under Digitaliserings- og forvaltningsdepartementet ligger fire virksomheter (figur 1).';
    result.figures = [exampleOrganisationFigure];
    queries = [];
  } else if (setup.datasets.length && /veiledning/i.test(question)) {
    result.text = short
      ? 'Evalueringene peker på to ting:\n1. Digital veiledning virker best sammen med mulighet for å snakke med en person [1].\n2. Brukerne vil ha korte svar med lenke til regelverket [2].'
      : 'Evalueringene peker på tre ting:\n1. Digital veiledning virker best når den kombineres med mulighet for å snakke med en person [1].\n2. Brukerne vil ha korte svar med lenke til regelverket [2].\n3. Ventetiden på telefon gikk ned der chat ble innført, men bare når chatten kunne svare på de vanligste spørsmålene [3].';
    result.sources = [
      source(
        'ev-12',
        'Evaluering av digital veiledning i Testetaten (2023)',
        datasetName,
        12,
        0.91,
      ),
      source('ks-4', 'Kanalstrategi for veiledning 2021–2025', datasetName, 4, 0.88),
      ...(short ? [] : [source('bu-7', 'Brukerundersøkelse om chat (2022)', datasetName, 7, 0.74)]),
    ];
    result.searchNotes = [
      { document: 'Skannet årsrapport 2019.pdf', reason: 'no_text' },
      { document: 'Budsjett 2024.xlsx', reason: 'unsupported_type' },
      { document: 'Personalsak 2023.docx', reason: 'outside_access' },
    ];
    queries = [keyTermsOf(question), 'veiledning chat telefon'];
  } else if (setup.datasets.length) {
    const answer = poolAnswer(question, short);
    result.text = answer.text;
    const jitter = (seed % 7) / 100;
    result.sources = answer.sources.map(([id, title, page], i) =>
      source(id, title, datasetName, page + (hashOf(question + id) % 6), 0.9 - i * 0.09 - jitter),
    );
    queries = [...new Set([keyTermsOf(question), ...answer.queries])].filter(Boolean);
  } else {
    result = {
      ...result,
      text: 'Oppsettet har ingen datasett, så svaret bygger bare på modellen og har ingen kilder. Legg til et datasett under «Endre oppsett» for svar med kilder.',
    };
    fixed = [answerTokens.direct, 80];
  }
  if (result.text) {
    const phrased = phrasedFor(setup.model, result.text);
    const cut = rule.sentences ? firstSentences(phrased, rule.sentences) : phrased;
    result.text = cut.replace(/[ \t]+(\[\d+\])/gu, '$1');
    const cited = new Set([...result.text.matchAll(/\[(\d+)\]/gu)].map((m) => Number(m[1])));
    if (cited.size) result.sources = result.sources.filter((_, i) => cited.has(i + 1));
  }
  if (setup.datasets.length && result.sources.length)
    result.citations = result.sources.map((s, i) => ({ index: i + 1, chunkId: s.chunkId }));
  const strategy = strategyIdOf(options, setup);
  const shape: RunShape =
    strategy === 'agent-loop' ? 'agent' : strategy === 'step-flow' ? 'recipe' : 'plain';
  const searched = result.sources.length > 0 && !extract;
  const agent = shape === 'agent' && searched;
  const factor = tokenizerOf(setup.model);
  const call = (input: number, output: number): Call => {
    const tokens = { input: Math.round(input * factor), output: Math.round(output * factor) };
    return { ...tokens, cost: model.price ? listCostPerAnswer(model.price, tokens) : null };
  };
  const rounds = searched
    ? roundsOf(result.sources, queries, agent, seed, datasetName, /evaluer/iu.test(question))
    : [];
  if (agent)
    rounds.forEach((round) => {
      round.assess = call(answerTokens.perAgentRound - 30 + (hashOf(round.query) % 61), 20);
    });
  const planCall = agent
    ? call(
        Math.max(200, answerTokens.plan + (question.length - answerTokens.typicalQuestion) * 4),
        30,
      )
    : undefined;
  const answerCall = fixed
    ? call(...fixed)
    : call(
        answerTokens.base +
          rounds.length * answerTokens.chunksPerRound * answerTokens.perChunk +
          question.length * answerTokens.perQuestionChar,
        140 + (result.text ?? '').length / 4,
      );
  const calls = [planCall, ...rounds.map((r) => r.assess), answerCall].filter(
    (c): c is Call => c !== undefined,
  );
  const tokensIn = calls.reduce((sum, c) => sum + c.input, 0);
  const tokensOut = calls.reduce((sum, c) => sum + c.output, 0);
  const costNok = model.price
    ? listCostPerAnswer(model.price, { input: tokensIn, output: tokensOut })
    : facts
      ? ((tokensIn + tokensOut) / 1000) * facts.pricePer1k
      : null;
  const modelName = shortModelName(model.name);
  const base: PlaygroundResult = {
    runId,
    ...result,
    timeMs: 0,
    tokensIn,
    tokensOut,
    costNok,
    dataLocation: model.dataLocation,
    byModel: [{ model: modelName, inputTokens: tokensIn, outputTokens: tokensOut, costNok }],
  };
  const { timeMs, ...trace } = exampleSteps(base, question, modelName, extract, language, {
    shape,
    rounds,
    ...(planCall ? { plan: planCall } : {}),
    answer: answerCall,
    speed: speedOf(model.name),
  });
  return { ...base, timeMs, ...trace };
};

const chunksOf = (text: string, size = 40) => {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
};

export const exampleStreamEvents = (
  options: PlaygroundOptions,
  request: PlaygroundRunRequest,
  language: StepLanguage = 'nb',
): PlaygroundStreamEvent[] => {
  const response = exampleRun(options, request, language);
  const { compare, quota, ...first } = response;
  const runs: ['setup' | 'compareWith', PlaygroundResult][] = [
    ['setup', first],
    ...(compare ? [['compareWith', compare] as ['compareWith', PlaygroundResult]] : []),
  ];
  const events: PlaygroundStreamEvent[] = [];
  for (const [setup, result] of runs) {
    events.push(
      { event: 'started', setup, runId: result.runId, startedAt: new Date().toISOString() },
      { event: 'status', setup, status: 'running' },
    );
    for (const step of result.steps ?? []) {
      if (step.type === 'result') continue;
      if (step.type === 'model')
        events.push({ event: 'step', setup, step: { ...step, state: 'running' } });
      for (const text of step.type === 'model' ? chunksOf(result.text ?? '') : [])
        events.push({ event: 'delta', setup, text, channel: 'answer' });
      events.push({ event: 'step', setup, step });
    }
    const last = result.steps?.at(-1);
    if (last?.type === 'result') events.push({ event: 'step', setup, step: last });
    if (result.stats) events.push({ event: 'stats', setup, stats: result.stats });
    events.push(
      { event: 'result', setup, result },
      { event: 'status', setup, status: 'completed' },
    );
  }
  events.push({ event: 'done', quota });
  return events;
};

export const sseOf = (events: PlaygroundStreamEvent[]) =>
  events.map(({ event, ...data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');

export const exampleRun = (
  options: PlaygroundOptions,
  request: PlaygroundRunRequest,
  language: StepLanguage = 'nb',
): PlaygroundRunResponse => ({
  ...exampleResult(options, request.setup, request.input, undefined, language),
  ...(request.compareWith
    ? { compare: exampleResult(options, request.compareWith, request.input, undefined, language) }
    : {}),
  quota: options.quota,
});

export const quotaTokensText = (tokens: number, f: Format = nbFormat, t: T = nbT) =>
  tokens >= 1_000_000
    ? t('playground.quotaMillions', { value: formatCount(tokens / 1_000_000, f) })
    : t('playground.quotaTokens', { value: formatCount(tokens, f) });

const versionKeyOf = (v: { version: number; draft: boolean }) =>
  v.draft ? 'draft' : String(v.version);

export const emptyStart = '';

export const startKeyOf = (setup: PlaygroundSetup) =>
  setup.service
    ? `${encodeURIComponent(setup.service.id)}/${String(setup.service.version)}`
    : emptyStart;

export const startChoices = (options: PlaygroundOptions, t: T = nbT) => [
  ...options.services.flatMap((service) =>
    service.versions.map((version) => ({
      key: `${encodeURIComponent(service.id)}/${versionKeyOf(version)}`,
      label: version.draft
        ? t('playground.startDraft', { name: service.name })
        : t('playground.startVersion', { name: service.name, version: version.version }),
    })),
  ),
  { key: emptyStart, label: t('playground.startEmpty') },
];

export const startLabel = (options: PlaygroundOptions, setup: PlaygroundSetup, t: T = nbT) =>
  startChoices(options, t).find((c) => c.key === startKeyOf(setup))?.label ??
  t('playground.startEmpty');

export const setupFromStart = (
  options: PlaygroundOptions,
  key: string,
  current: PlaygroundSetup,
): PlaygroundSetup => {
  const [id, version] = key.split('/');
  const service = id ? options.services.find((s) => s.id === decodeURIComponent(id)) : undefined;
  const chosen = service?.versions.find((v) => versionKeyOf(v) === version);
  const fromService = service && chosen ? serviceSetup(options, service.id, chosen) : undefined;
  return (
    fromService ?? {
      model: current.model,
      datasets: [],
      skills: [],
      blocks: options.defaultBlocks ?? [],
      output: 'text',
    }
  );
};

const startModel = (options: PlaygroundOptions, setup: PlaygroundSetup) =>
  variantOf(options, setup)?.model ?? versionOf(options, setup)?.version.setup.model;

export type SetupChange =
  | { kind: 'model'; to: string }
  | { kind: 'instructions' }
  | { kind: 'dataset'; id: string; on: boolean };

export const instructionsChanged = (setup: PlaygroundSetup, base: string | undefined) =>
  setup.instructions !== undefined &&
  setup.instructions.trim() !== '' &&
  setup.instructions !== (base ?? '');

export const changedFromStart = (
  options: PlaygroundOptions,
  setup: PlaygroundSetup,
  base?: string,
): SetupChange[] => {
  const found = versionOf(options, setup);
  if (!found) return [];
  const model = startModel(options, setup);
  const before = found.version.setup.datasets;
  return [
    ...(model !== undefined && model !== setup.model
      ? [{ kind: 'model' as const, to: setup.model }]
      : []),
    ...(instructionsChanged(setup, base) ? [{ kind: 'instructions' as const }] : []),
    ...setup.datasets
      .filter((d) => !before.includes(d))
      .map((id) => ({ kind: 'dataset' as const, id, on: true })),
    ...before
      .filter((d) => !setup.datasets.includes(d))
      .map((id) => ({ kind: 'dataset' as const, id, on: false })),
  ];
};

export const changeText = (options: PlaygroundOptions, change: SetupChange, t: T = nbT) =>
  change.kind === 'model'
    ? t('playground.changeModel', { name: shortModelName(modelOf(options, change.to).name) })
    : change.kind === 'instructions'
      ? t('playground.changeInstructions')
      : t(change.on ? 'playground.changeDatasetOn' : 'playground.changeDatasetOff', {
          name: nameIn(options.datasets, change.id),
        });

export const startWord = (options: PlaygroundOptions, setup: PlaygroundSetup, t: T = nbT) => {
  const found = versionOf(options, setup);
  if (!found) return t('playground.startEmpty').toLowerCase();
  return found.version.draft
    ? t('playground.fromDraft')
    : t('playground.fromVersion', { version: found.version.version });
};

export const changesLine = (
  options: PlaygroundOptions,
  setup: PlaygroundSetup,
  base: string | undefined,
  t: T = nbT,
) => {
  const changes = changedFromStart(options, setup, base);
  return changes.length
    ? t('playground.changesFromStart', {
        count: changes.length,
        start: startWord(options, setup, t),
        list: changes.map((c) => changeText(options, c, t)).join(', '),
      })
    : undefined;
};

export const strategyOf = (options: PlaygroundOptions, setup: PlaygroundSetup) =>
  variantOf(options, setup)?.strategy ?? versionOf(options, setup)?.version.strategy;

export const takesInstructions = (options: PlaygroundOptions, setup: PlaygroundSetup) =>
  strategyOf(options, setup)?.takesInstructions !== false;

export const workText = (
  strategy: PlaygroundStrategy,
  language: 'nb' | 'en',
  t: T = nbT,
  short = false,
) => {
  const title = strategy.title[language];
  const flow = strategy.flow;
  if (!flow) return title;
  const name = flow.title[language];
  return short
    ? t('playground.workFlowShort', { flow: name, version: flow.version })
    : t('playground.workFlow', { strategy: title, flow: name, version: flow.version });
};

export const priceText = (model: PlaygroundModelOption, f: Format = nbFormat, t: T = nbT) =>
  isFree(model.price)
    ? t('modelWords.free')
    : model.price
      ? t('playground.pricePerMillion', {
          input: f.number(model.price.inputPerThousand * 1000, kronerDigits),
          output: f.number(model.price.outputPerThousand * 1000, kronerDigits),
        })
      : notPricedLabel(t);

export type SetupPart = 'model' | 'instructions' | 'knowledge';

const sameList = (x: string[], y: string[]) =>
  x.length === y.length && x.every((v) => y.includes(v));

export const effectiveInstructions = (setup: PlaygroundSetup, base: string | undefined) =>
  setup.instructions !== undefined && setup.instructions.trim() !== ''
    ? setup.instructions
    : (base ?? '');

export const setupDifferences = (
  a: PlaygroundSetup,
  b: PlaygroundSetup,
  baseA?: string,
  baseB?: string,
): SetupPart[] => [
  ...(a.model === b.model ? [] : ['model' as const]),
  ...(effectiveInstructions(a, baseA) === effectiveInstructions(b, baseB)
    ? []
    : ['instructions' as const]),
  ...(sameList(a.datasets, b.datasets) ? [] : ['knowledge' as const]),
];

export const sentenceCount = (text: string) => {
  let count = 0;
  let open = false;
  for (const char of text) {
    if (char === '.' || char === '!' || char === '?') {
      if (open) count += 1;
      open = false;
    } else if (char.trim()) open = true;
  }
  return count + (open ? 1 : 0);
};

export const pickerModelsOf = (
  options: PlaygroundOptions,
  catalog: CatalogModel[] = [],
  t: T = nbT,
): CatalogModel[] =>
  options.models.map((m) => {
    const known = catalog.find((c) => c.id === m.id);
    const name = known?.name ?? m.name;
    return {
      capabilities: [],
      ...known,
      id: m.id,
      name: m.candidate ? t('playground.candidateName', { name }) : name,
      residency: known?.residency ?? m.dataLocation,
      available: m.status === 'allowed',
      ...(m.status === 'allowed' ? {} : { reason: m.status }),
    };
  });

export interface TimelineBar {
  step: TimelineStep;
  left: number;
  width: number;
}

export const timelineBars = (steps: TimelineStep[]): TimelineBar[] => {
  const total = Math.max(0, ...steps.map((s) => s.at + (s.durationSeconds ?? 0)));
  const share = (n: number) => (total > 0 ? Math.min(100, (n / total) * 100) : 0);
  return steps.map((step) => {
    const left = share(Math.max(0, step.at));
    return {
      step,
      left,
      width: Math.max(1, Math.min(100 - left, share(step.durationSeconds ?? 0))),
    };
  });
};

export const timedSteps = (steps: TimelineStep[]) =>
  steps.filter((s) => (s.durationSeconds ?? 0) > 0);

export const withInstructions = (setup: PlaygroundSetup, text: string): PlaygroundSetup => {
  const next = { ...setup };
  delete next.instructions;
  return text.trim() || setup.service ? { ...next, instructions: text } : next;
};

export const runnableSetup = (setup: PlaygroundSetup): PlaygroundSetup => {
  if (setup.instructions === undefined || setup.instructions.trim()) return setup;
  const next = { ...setup };
  delete next.instructions;
  return next;
};
