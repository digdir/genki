import {
  figuresOf,
  planFrom,
  scopeOf,
  scopePlan,
  textPart,
  type Event,
  type Part,
  type ResearchPlan,
  type ResearchScope,
} from '@genai/contracts';
import type { FlowStep, StepFlowDefinition } from '@genai/definitions';
import type { ChatRequest } from '@genai/port-model';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chunk,
  fakeModels,
  loadFlow,
  notices,
  run,
  stubRetrieval,
  textOf,
} from './harness.test-utils.js';
import type { FlowChunk, FlowRetrieval } from './services.js';

const shipped = loadFlow(
  join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'apps',
    'api',
    'config',
    'local',
    'techniques',
    'deep-research.yaml',
  ),
);

const technique = structuredClone(shipped);
for (const preset of technique.spec.technique?.presets ?? [])
  if (preset.models?.verifier) preset.models.verifier = 'cheap';

const sickLeave: Record<string, FlowChunk[]> = {
  Skatteetaten: [
    chunk('ske-58', {
      document: 'ske-2024',
      title: 'Årsrapport Skatteetaten 2024',
      content: 'Sykefraværet i Skatteetaten var 5,7 prosent i 2024.',
    }),
  ],
  UDI: [
    chunk('udi-12', {
      document: 'udi-2024',
      title: 'Årsrapport UDI 2024',
      content: 'UDI behandlet flere søknader om beskyttelse i 2024.',
    }),
  ],
  Mattilsynet: [],
};

const orgsIn = (filters: Record<string, unknown> | undefined) =>
  [filters?.orgs_long, filters?.orgs_short]
    .flat()
    .filter((o): o is string => typeof o === 'string');

const corpus = (byOrg: Record<string, FlowChunk[]> = sickLeave) => {
  const base = stubRetrieval(Object.values(byOrg).flat());
  const searched: { query: string; orgs: string[] }[] = [];
  const backend: FlowRetrieval = {
    ...(base.factory(undefined, undefined) as FlowRetrieval),
    retrieve: async (queries, options) => {
      const orgs = orgsIn(options.filters);
      searched.push({ query: queries[0] ?? '', orgs });
      if (orgs.length === 0) return { chunks: Object.values(byOrg).flat() };
      return { chunks: orgs.flatMap((o) => byOrg[o] ?? []) };
    },
    documents: async (query) =>
      Object.entries(byOrg)
        .filter(([org]) => {
          const asked = orgsIn(query.filters);
          return asked.length === 0 || asked.includes(org);
        })
        .flatMap(([org, chunks]) =>
          [...new Set(chunks.map((c) => c.document ?? ''))].map((id) => ({
            id,
            title: chunks.find((c) => c.document === id)?.title ?? id,
            fields: { orgs_long: [org], concerned_years: [2024] },
          })),
        )
        .filter((d) => query.ids?.includes(d.id) ?? true)
        .slice(0, query.limit),
    readDocument: async (id) =>
      Object.values(byOrg)
        .flat()
        .filter((c) => c.document === id),
  };
  return { ...base, searched, factory: () => backend };
};

const lastPrompt = (request: ChatRequest) => request.messages.at(-1)?.content ?? '';

const model =
  (options: { failFor?: string } = {}) =>
  (request: ChatRequest): string => {
    const prompt = lastPrompt(request);
    const kind = request.jsonSchema?.name;
    if (kind === 'columns')
      return JSON.stringify({ columns: [{ nb: 'Sykefravær', en: 'Sick leave' }] });
    if (kind === 'row') {
      const entity = /organisation «([^»]+)»/.exec(prompt)?.[1];
      if (entity === options.failFor) throw new Error('the row could not be read');
      return JSON.stringify({
        values: [
          /5,7 prosent/.test(prompt)
            ? { value: '5,7 %', sources: [1] }
            : { value: '', sources: [] },
        ],
      });
    }
    if (kind === 'answer_verdict') {
      const segments = [...prompt.matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));
      const sources = [...prompt.matchAll(/kind="source" id="([^"]+)"/g)].map((m) => m[1]);
      return JSON.stringify({
        supported: segments.map((id) => ({ id, sources })),
        unsupported: [],
        notClaims: [],
        gaps: [],
      });
    }
    return 'Skatteetaten oppgir 5,7 prosent sykefravær [1] (figur 1).';
  };

const scopeNaming = (orgs: string[], format: ResearchScope['format'] = 'answer-table') =>
  scopeOf({
    question: 'Lag en tabell over sykefraværet i 2024.',
    brief: 'Sykefraværet i 2024 per virksomhet.',
    term: 'sykefravær',
    include: [],
    exclude: [],
    subQuestions: ['Hva var sykefraværet?'],
    filters: { orgs, years: { from: 2024, to: 2024 } },
    format,
    estimate: { kr: 0, seconds: 0 },
  }) as ResearchScope;

const startedWith = (orgs: string[], format?: ResearchScope['format']) => ({
  plan: scopePlan(scopeNaming(orgs, format), 'thorough') as ResearchPlan,
});

const ask = { parts: [textPart('Lag en tabell over sykefraværet i 2024.')] };

const named = ['Skatteetaten', 'UDI', 'Mattilsynet'];

const perEntity = async (
  orgs: string[],
  settings: Record<string, unknown> = {},
  options: { failFor?: string; preset?: string; flow?: StepFlowDefinition } = {},
) => {
  const retrieval = corpus();
  const reply = model(options);
  const out = await run(
    {
      flows: [options.flow ?? technique],
      entry: 'deep-research@1',
      steering: startedWith(orgs),
      models: fakeModels({ primary: [reply], cheap: [reply] }),
      retrieval,
      strategy: { preset: options.preset ?? 'per-entity', settings },
    },
    ask,
  );
  return { ...out, retrieval };
};

const rowsOf = (result: unknown) => figuresOf(result as Part[])[0]?.table.rows ?? [];

const withoutPerEntity = (flow: StepFlowDefinition): StepFlowDefinition => {
  const today = structuredClone(flow);
  if (today.spec.settings)
    today.spec.settings.properties = Object.fromEntries(
      Object.entries(today.spec.settings.properties).filter(
        ([key]) => !['perEntity', 'maxEntities', 'excerptsPerEntity'].includes(key),
      ),
    );
  if (today.spec.technique)
    today.spec.technique.presets = today.spec.technique.presets.filter(
      (p) => p.id !== 'per-entity',
    );
  const strip = (steps: FlowStep[]) => {
    for (const step of steps) {
      if (step.id === 'scope' && step.params) {
        delete step.params.perEntity;
        delete step.params.maxEntities;
      }
      if (step.id === 'by-format') {
        step.switchOn = 'scope.format';
        step.cases = (step.cases ?? []).filter((c) => c.when !== 'per-entity');
      }
      for (const inner of [
        ...(step.cases ?? []).map((c) => c.steps),
        step.else ?? [],
        step.forEach?.steps ?? [],
        step.repeat?.steps ?? [],
      ])
        strip(inner);
    }
  };
  strip(today.spec.steps);
  return today;
};

const timeless = (events: Event[]) =>
  notices(events).map(({ ms: _ms, ...rest }) => rest as Record<string, unknown>);

describe('deep research, one organisation at a time', () => {
  it('every named organisation gets a row, with «ikke oppgitt» when its documents lack the figure', async () => {
    const out = await perEntity(named);

    expect(out.task.status).toBe('completed');
    const [figure] = figuresOf(out.result as Part[]);
    expect(figure?.title.nb).toBe('Funn per virksomhet');
    expect(figure?.table.columns.map((c) => c.label.nb)).toEqual(['Virksomhet', 'Sykefravær']);
    expect(figure?.table.rows).toEqual([
      { entity: 'Skatteetaten', c1: '5,7 %' },
      { entity: 'UDI', c1: 'ikke oppgitt' },
      { entity: 'Mattilsynet', c1: null },
    ]);
    expect(figure?.table.cites?.['0']?.c1).toEqual(['ske-58']);
    expect(figure?.table.cites?.['1']?.c1).toEqual(['udi-12']);
  });

  it('names the documents and searches behind «ikke oppgitt», and the organisations it found nothing for', async () => {
    const out = await perEntity(named);

    const text = textOf((out.result as Part[]).slice(0, 1));
    expect(text).toContain(
      'UDI: Sykefravær er ikke oppgitt i Årsrapport UDI 2024 (søkte etter «sykefravær» og «UDI sykefravær»).',
    );
    expect(text).toContain('Fant ingen dokumenter for Mattilsynet');
  });

  it('searches each organisation in its own documents only', async () => {
    const out = await perEntity(named);

    const own = out.retrieval.searched.filter((s) => s.orgs.length > 0);
    for (const org of named)
      expect(own.some((s) => s.orgs.length === 1 && s.orgs[0] === org)).toBe(true);
    expect(
      own.filter((s) => s.orgs.length === 1 && s.orgs[0] === 'UDI').map((s) => s.query),
    ).toEqual(expect.arrayContaining(['sykefravær', 'UDI sykefravær']));
  });

  it('reads nothing and asks no model for an organisation the search found nothing for', async () => {
    const out = await perEntity(named);

    const rows = out.models.seen.filter((s) => s.request.jsonSchema?.name === 'row');
    expect(rows.map((s) => /organisation «([^»]+)»/.exec(lastPrompt(s.request))?.[1])).toEqual([
      'Skatteetaten',
      'UDI',
    ]);
  });

  it('an organisation whose reading failed still gets a row and is named as not read', async () => {
    const out = await perEntity(named, {}, { failFor: 'Skatteetaten' });

    expect(rowsOf(out.result).map((r) => r.entity)).toEqual(named);
    expect(rowsOf(out.result)[0]?.c1).toBeNull();
    expect(textOf((out.result as Part[]).slice(0, 1))).toContain('Skatteetaten ble ikke lest.');
  });

  it('the entity cap is said in the answer when it cut the list', async () => {
    const out = await perEntity(named, { maxEntities: 2 });

    expect(rowsOf(out.result).map((r) => r.entity)).toEqual(['Skatteetaten', 'UDI']);
    expect(textOf((out.result as Part[]).slice(0, 1))).toContain(
      'Spørsmålet nevner 3 virksomheter. Tabellen tar med de 2 første, så Mattilsynet ble ikke lest.',
    );
  });

  it('checks the summary against the excerpts its markers were written from', async () => {
    const out = await perEntity(named);

    const parts = out.result as Part[];
    const cited = (parts[0]?.meta?.citations as { chunkId: string }[]).map((c) => c.chunkId);
    expect(cited).toContain('ske-58');
    expect(textOf(parts.slice(0, 1))).toContain('5,7 prosent sykefravær [1]');
    const check = out.models.seen.find(
      (s) =>
        s.request.jsonSchema?.name === 'answer_verdict' &&
        lastPrompt(s.request).includes('5,7 prosent sykefravær'),
    );
    expect(lastPrompt(check?.request as ChatRequest)).toContain(
      'title="Årsrapport Skatteetaten 2024" markers="[1]"',
    );
  });

  it('the per-entity mode is off by default and leaves today’s flow unchanged', async () => {
    const shippedRun = await perEntity(named, {}, { preset: 'standard' });
    const todayRun = await perEntity(
      named,
      {},
      { preset: 'standard', flow: withoutPerEntity(technique) },
    );

    expect(shippedRun.task.status).toBe('completed');
    expect(shippedRun.result).toEqual(todayRun.result);
    expect(timeless(shippedRun.events)).toEqual(timeless(todayRun.events));
    expect(shippedRun.models.seen.map((s) => s.request)).toEqual(
      todayRun.models.seen.map((s) => s.request),
    );
    expect(figuresOf(shippedRun.result as Part[])[0]?.title.nb).not.toBe('Funn per virksomhet');
  });

  it('a short answer runs as today even in the per-entity preset', async () => {
    const retrieval = corpus();
    const reply = model();
    const out = await run(
      {
        flows: [technique],
        entry: 'deep-research@1',
        steering: startedWith(named, 'answer'),
        models: fakeModels({ primary: [reply], cheap: [reply] }),
        retrieval,
        strategy: { preset: 'per-entity' },
      },
      ask,
    );

    expect(notices(out.events).some((n) => n.step === 'per-entity')).toBe(false);
    expect(figuresOf(out.result as Part[])).toEqual([]);
  });

  it('estimates one search and read per named organisation, within the preset kroner cap at its most', async () => {
    const preset = technique.spec.technique?.presets.find((p) => p.id === 'per-entity');
    const most = Array.from({ length: 12 }, (_, i) => `Etat ${i + 1}`);
    const estimate = async (orgs: string[]) => {
      const draft = (request: ChatRequest) =>
        request.jsonSchema?.name === 'research_scope'
          ? JSON.stringify({
              brief: 'Sykefraværet.',
              term: 'sykefravær',
              include: [],
              exclude: [],
              subQuestions: ['Hva var sykefraværet?'],
              types: [],
              yearFrom: 2024,
              yearTo: 2024,
              orgs,
              format: 'answer-table',
              formatNamed: false,
              ambiguous: false,
              question: '',
              options: [],
            })
          : 'ok';
      const out = await run({
        flows: [technique],
        entry: 'deep-research@1',
        models: fakeModels({ primary: [draft], cheap: [draft] }),
        retrieval: corpus(),
        strategy: { preset: 'per-entity' },
      });
      return planFrom(out.result as Part[])?.research?.estimate;
    };

    const two = await estimate(['Skatteetaten', 'UDI']);
    const twelve = await estimate(most);
    expect(two?.kr).toBeGreaterThan(0);
    expect(twelve?.kr).toBeGreaterThan(two?.kr ?? 0);
    expect(twelve?.seconds).toBeGreaterThan(two?.seconds ?? 0);
    expect(twelve?.kr).toBeLessThanOrEqual(preset?.budget?.kr ?? 0);
  });
});
