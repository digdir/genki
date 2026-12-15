import { describe, expect, it } from 'vitest';
import { playgroundPath, playgroundRun } from './browser.ts';
import {
  assessCompletion,
  assessFacets,
  assessCatalog,
  assessHealth,
  assessInternal,
  assessKeyAdmission,
  assessModels,
  assessOpenapi,
  assessPage,
  assessStream,
  assessPlayground,
  assessPlaygroundScreen,
  assessProblemLanguage,
  assessRefusal,
  assessScopeRefusal,
  assessScreen,
  assessSignedOut,
  assessSourcesUnique,
  assessStatus,
  assessTimeline,
  Budget,
  clip,
  costOf,
  fileNameOf,
  inLanes,
  isTransient,
  outcomeOf,
  modelChecksRan,
  overallOutcome,
  parseJsonOr,
  parseSse,
  runFailedOf,
  runModelCheck,
  sourcesOfAnswer,
  tiersToRun,
  withKnownIssue,
  type CheckResult,
  type ScreenObservation,
  type HttpResult,
  type ModelCheckDeps,
  type Tier,
  type Verdict,
} from './assess.ts';

const sha = '96305c019aafa0db6f985cea5e6499a7f0fee357';
const allTiers: Tier[] = ['free', 'cheap', 'core'];

const http = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResult => ({
  status,
  headers,
  text: typeof body === 'string' ? body : JSON.stringify(body),
});

const mini = 'foundry-openai/gpt-5.4-mini';

const completion = (over: Record<string, unknown> = {}) => ({
  choices: [{ message: { role: 'assistant', content: 'Svar [1].' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 },
  sources: [{ index: 1, title: 'Rapport' }, { title: 'Annen' }],
  ...over,
});

const sse = (...frames: unknown[]) =>
  [...frames.map((f) => `data: ${JSON.stringify(f)}`), 'data: [DONE]', ''].join('\n\n');

const check = (over: Partial<CheckResult>): CheckResult => ({
  id: 'x',
  tier: 'free',
  outcome: 'pass',
  detail: '',
  attempts: 1,
  tasks: [],
  ...over,
});

describe('catalog', () => {
  it('fails when the operator catalog lists a skipped entry, and names it', () => {
    const v = assessCatalog(http(200, { data: [], skipped: ['dataset digdir/kudos'] }), 'entries');
    expect(v.ok).toBe(false);
    expect(v.detail).toContain('dataset digdir/kudos');
  });

  it('names a skipped entry that carries its problems by its kind and id', () => {
    const v = assessCatalog(
      http(200, {
        skipped: [
          { kind: 'dataset', id: 'digdir/kudos', problems: [{ path: 'datasets', message: 'x' }] },
        ],
      }),
      'entries',
    );
    expect(v.detail).toContain('1 catalog entries skipped: dataset digdir/kudos');
  });

  it('passes when nothing is skipped', () => {
    expect(assessCatalog(http(200, { data: [], skipped: [] }), 'entries').ok).toBe(true);
  });

  it('reads catalog.skipped from /health without a key', () => {
    const skipped = { status: 'degraded', catalog: { skipped: [{ kind: 'dataset' }] } };
    expect(assessCatalog(http(200, skipped), 'health').ok).toBe(false);
    expect(assessCatalog(http(200, { status: 'ok', catalog: { skipped: [] } }), 'health').ok).toBe(
      true,
    );
  });

  it('a leftover model nobody uses does not fail the check', () => {
    const body = { skipped: [{ kind: 'model', id: 'nimbrel-cortex/cortex', unused: true }] };
    expect(assessCatalog(http(200, body), 'entries')).toMatchObject({
      ok: true,
      detail: '/operator/catalog/entries: no catalog entry skipped that something uses (1 unused)',
    });
  });

  it('fails when the route does not answer 200', () => {
    expect(assessCatalog(http(403, {}), 'entries')).toMatchObject({
      ok: false,
      detail: '/operator/catalog/entries answered 403',
    });
  });
});

describe('health', () => {
  it('passes when /health reports the deployed SHA', () => {
    const v = assessHealth(http(200, { status: 'ok', version: sha, lockdown: true }), sha);
    expect(v).toMatchObject({
      ok: true,
      version: sha,
      lockdown: true,
      detail: '96305c01, lockdown',
    });
  });

  it('fails when /health reports another SHA than the one deployed', () => {
    const v = assessHealth(http(200, { status: 'ok', version: 'a'.repeat(40) }), sha);
    expect(v).toMatchObject({ ok: false, detail: '/health reports aaaaaaaa, expected 96305c01' });
  });

  it('takes whatever SHA /health reports when none is expected', () => {
    expect(assessHealth(http(200, { status: 'ok', version: sha }), undefined).ok).toBe(true);
  });

  it('fails when /health reports a version that is not a commit', () => {
    expect(assessHealth(http(200, { status: 'ok', version: 'bootstrap' }), undefined).ok).toBe(
      false,
    );
  });

  it('passes a /health degraded only by a skipped catalog entry, so the model checks still run', () => {
    const body = {
      status: 'degraded',
      version: sha,
      modelDiscovery: { state: 'ok' },
      catalog: { skipped: [{ kind: 'dataset', id: 'digdir/kudos' }] },
    };
    expect(assessHealth(http(200, body), sha).ok).toBe(true);
  });

  it('fails a /health degraded while model discovery has not succeeded', () => {
    const body = { status: 'degraded', version: sha, modelDiscovery: { state: 'retrying' } };
    expect(assessHealth(http(200, body), sha).ok).toBe(false);
  });

  it('fails when /health does not answer 200 ok', () => {
    expect(assessHealth(http(503, 'down'), sha)).toMatchObject({
      ok: false,
      detail: '/health answered 503',
    });
  });
});

describe('OpenAPI and pages', () => {
  it('passes an OpenAPI document with the same version and the completions route', () => {
    const doc = { info: { version: sha }, paths: { '/v1/chat/completions': {}, '/health': {} } };
    expect(assessOpenapi(http(200, doc), sha)).toEqual({ ok: true, detail: '2 routes' });
  });

  it('fails when the OpenAPI document has another version than /health', () => {
    const doc = { info: { version: 'b'.repeat(40) }, paths: { '/v1/chat/completions': {} } };
    expect(assessOpenapi(http(200, doc), sha).ok).toBe(false);
  });

  it('fails when the OpenAPI document lacks the route the smoke test calls', () => {
    expect(assessOpenapi(http(200, { info: { version: sha }, paths: {} }), sha).ok).toBe(false);
  });

  it('fails when the OpenAPI document does not answer', () => {
    expect(assessOpenapi(http(500, ''), sha).ok).toBe(false);
  });

  it('passes a page only on 200', () => {
    expect(assessPage(http(200, '<html>')).ok).toBe(true);
    expect(assessPage(http(302, '')).ok).toBe(false);
  });
});

describe('models', () => {
  const rows = (ids: string[], extra: Record<string, unknown> = {}) => ({
    data: ids.map((id) => ({
      id,
      _datasets: [{ tenant: '312521172', 'dataset-config-key': 'kudos' }],
      ...extra,
    })),
  });

  it('passes when the key sees every variant, and reads the first variant’s dataset', () => {
    const v = assessModels(http(200, rows(['smoke__default', 'smoke__retrieve-only'])), 'smoke', [
      'default',
      'retrieve-only',
    ]);
    expect(v).toMatchObject({ ok: true, dataset: { tenant: '312521172', key: 'kudos' } });
  });

  it('names a variant the key does not see', () => {
    const v = assessModels(http(200, rows(['smoke__default'])), 'smoke', ['default', 'model-x']);
    expect(v).toMatchObject({ ok: false, detail: 'missing smoke__model-x' });
  });

  it('names a paused variant', () => {
    const v = assessModels(http(200, rows(['smoke__default'], { status: 'paused' })), 'smoke', [
      'default',
    ]);
    expect(v).toMatchObject({ ok: false, detail: 'paused: default' });
  });

  it('gives no dataset for a service that searches none', () => {
    const v = assessModels(http(200, { data: [{ id: 'smoke__default' }] }), 'smoke', ['default']);
    expect(v.ok).toBe(true);
    expect(v.dataset).toBeUndefined();
  });

  it('fails when the key is refused', () => {
    expect(assessModels(http(401, {}), 'smoke', ['default']).ok).toBe(false);
  });
});

describe('facets', () => {
  it('accepts a value found in any of the facet fields', () => {
    const body = {
      fields: [
        { field: 'orgs_short', options: [{ value: 'DFØ', count: 3 }] },
        { field: 'orgs_long', options: [{ value: 'Datatilsynet', count: 9 }] },
      ],
    };
    expect(assessFacets(http(200, body), ['DFØ', 'Datatilsynet'])).toEqual({
      ok: true,
      detail: 'DFØ in orgs_short; Datatilsynet in orgs_long',
    });
  });

  it('fails when an organisation a question names is in no facet field', () => {
    const body = {
      fields: [{ field: 'orgs_long', options: [{ value: 'Datatilsynet', count: 9 }] }],
    };
    expect(assessFacets(http(200, body), ['DFØ', 'Datatilsynet'])).toMatchObject({
      ok: false,
      detail: 'no facet value DFØ',
    });
  });

  it('fails when the facets do not answer', () => {
    expect(assessFacets(http(404, {}), ['DFØ']).ok).toBe(false);
  });
});

describe('which failures are transient', () => {
  it.each([429, 502, 503, 504])('retries a %i', (status) => {
    expect(isTransient(http(status, ''))).toBe(true);
  });

  it('retries a 500 that says the model failed', () => {
    expect(isTransient(http(500, { error: { model_failed: true } }))).toBe(true);
  });

  it('does not retry a 500 that is not a model failure', () => {
    expect(isTransient(http(500, { error: { failure_code: 'strategy_error' } }))).toBe(false);
  });

  it.each([400, 401, 403, 404])('does not retry a %i', (status) => {
    expect(isTransient(http(status, ''))).toBe(false);
  });
});

describe('completions', () => {
  const asked = { answer: true, minCitations: 1, model: mini };
  const served = { 'genai-task': 't-1', 'genai-model': mini };

  it('passes a completed answer with a cited source, tokens and the expected model', () => {
    expect(assessCompletion(http(200, completion(), served), asked)).toMatchObject({
      ok: true,
      task: 't-1',
      tokens: { input: 900, output: 40 },
    });
  });

  it('fails a model that refuses its parameters, and retries it as a possible provider blip', () => {
    const refused = http(500, {
      error: { message: 'the service failed', failure_code: 'model_error', model_failed: true },
    });
    expect(assessCompletion(refused, asked)).toMatchObject({
      ok: false,
      retry: true,
      detail: '500 model_error: the service failed',
    });
  });

  it('never retries a refusal of the key', () => {
    expect(
      assessCompletion(http(403, { error: { code: 'agent_not_authorized' } }), asked),
    ).toMatchObject({ ok: false, retry: false });
  });

  it('fails an answer that did not finish with stop', () => {
    const body = completion({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] });
    expect(assessCompletion(http(200, body, served), asked).ok).toBe(false);
  });

  it('fails an empty answer where one is expected', () => {
    const body = completion({ choices: [{ message: { content: ' ' }, finish_reason: 'stop' }] });
    expect(assessCompletion(http(200, body, served), asked).detail).toBe('empty answer');
  });

  it('fails an answer without token usage', () => {
    const body = completion({ usage: undefined });
    expect(assessCompletion(http(200, body, served), asked).detail).toBe('no token usage');
  });

  it('fails an answer without a cited source', () => {
    const body = completion({ sources: [{ title: 'uncited' }] });
    expect(assessCompletion(http(200, body, served), asked)).toMatchObject({
      ok: false,
      retry: true,
    });
  });

  it('fails when another model answered than the variant names, without retrying', () => {
    const v = assessCompletion(http(200, completion(), { 'genai-model': 'other' }), asked);
    expect(v).toMatchObject({ ok: false });
    expect(v.retry).toBeUndefined();
  });

  it('passes but says so when genki names no single model, as when the run also embedded', () => {
    const v = assessCompletion(http(200, completion(), { 'genai-task': 't-1' }), asked);
    expect(v).toMatchObject({
      ok: true,
      detail: '2 sources, 900/40 tokens, model not named by genai-model',
    });
  });

  it('accepts a retrieve-only run with sources and no answer text', () => {
    const body = completion({
      choices: [{ message: { content: '' }, finish_reason: 'stop' }],
      no_answer: true,
    });
    expect(assessCompletion(http(200, body), { answer: false, minSources: 1 }).ok).toBe(true);
  });

  it('fails a retrieve-only run with fewer sources than expected', () => {
    const body = completion({ sources: [] });
    expect(assessCompletion(http(200, body), { answer: false, minSources: 1 }).ok).toBe(false);
  });
});

describe('streams', () => {
  const ok = [
    { choices: [{ delta: { role: 'assistant' } }] },
    { choices: [{ delta: {} }], genai_step: { stage: 'search', tool: 'search' } },
    { choices: [{ delta: {} }], sources: [{ index: 1, title: 'R' }] },
    { choices: [{ delta: { content: 'Svar [1].' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }] },
  ];

  it('reads every data frame and the end marker, ignoring keep-alive comments', () => {
    const parsed = parseSse(`: keep-alive\n\n${sse(...ok)}`);
    expect(parsed.done).toBe(true);
    expect(parsed.frames).toHaveLength(5);
  });

  it('passes a stream with steps, a cited source and stop', () => {
    expect(assessStream(http(200, sse(...ok)), { answer: true, minCitations: 1 }).ok).toBe(true);
  });

  it('fails a stream that ends in error', () => {
    const failed = [
      ok[0],
      { choices: [{ delta: {}, finish_reason: 'error' }], error: { failure_code: 'model_error' } },
    ];
    expect(assessStream(http(200, sse(...failed)), { answer: true })).toMatchObject({
      ok: false,
      detail: 'stream ended in error model_error',
    });
  });

  it('fails a stream cut off before the end marker', () => {
    const cut = ok.map((f) => `data: ${JSON.stringify(f)}`).join('\n\n');
    expect(assessStream(http(200, cut), { answer: true }).detail).toBe(
      'stream did not finish with stop',
    );
  });

  it('fails a stream without an answer', () => {
    const silent = ok.filter((f) => !JSON.stringify(f).includes('Svar'));
    expect(assessStream(http(200, sse(...silent)), { answer: true }).detail).toBe('empty answer');
  });

  it('fails a stream without step frames', () => {
    const noSteps = ok.filter((f) => !('genai_step' in f));
    expect(assessStream(http(200, sse(...noSteps)), { answer: true }).detail).toBe(
      'no step frames',
    );
  });

  it('fails a stream with fewer cited sources than expected', () => {
    expect(assessStream(http(200, sse(...ok)), { answer: true, minCitations: 2 }).ok).toBe(false);
  });

  it('fails a stream the API refused', () => {
    expect(assessStream(http(403, {}), { answer: true })).toMatchObject({
      ok: false,
      retry: false,
    });
  });
});

describe('timelines', () => {
  const timeline = (items: string[], label = 'Found in the search') => ({
    status: 'completed',
    inputTokens: 1200,
    stats: { byModel: [{ model: 'foundry-openai/gpt-5.4-mini', inputTokens: 1200 }] },
    steps: [{ type: 'search', blocks: items.length ? [{ kind: 'tags', label, items }] : [] }],
  });

  it.each([401, 403])('is unavailable, not failed, when the key gets %i', (status) => {
    expect(assessTimeline(http(status, {}), { tokens: true })).toMatchObject({ unavailable: true });
  });

  it('fails on another error status', () => {
    const v = assessTimeline(http(404, {}), { tokens: true });
    expect(v).toMatchObject({ ok: false });
    expect(v.unavailable).toBeUndefined();
  });

  it('passes when every expected organisation is detected', () => {
    const t = timeline([
      'orgs_long: Datatilsynet, suggested to the agent',
      'orgs_short: DFØ, suggested to the agent',
    ]);
    expect(
      assessTimeline(http(200, t), { detected: ['Datatilsynet', 'DFØ'], tokens: true }).ok,
    ).toBe(true);
  });

  it('reads the detection label in bokmål too', () => {
    const t = timeline(['orgs_long: Datatilsynet, foreslått for agenten'], 'Gjenkjent i søket');
    expect(assessTimeline(http(200, t), { detected: ['Datatilsynet'], tokens: true }).ok).toBe(
      true,
    );
  });

  it('fails when an expected organisation is not detected', () => {
    const t = timeline(['orgs_long: Datatilsynet, suggested to the agent']);
    expect(
      assessTimeline(http(200, t), { detected: ['Datatilsynet', 'DFØ'], tokens: true }),
    ).toMatchObject({ ok: false, detail: 'not detected: DFØ' });
  });

  it('fails a detection on a question that names nothing', () => {
    const t = timeline(['concerned_years: 2000, ranked higher']);
    expect(assessTimeline(http(200, t), { detected: [], tokens: true }).ok).toBe(false);
  });

  const searched = (queries: string[], tags: string[]) => ({
    ...timeline([]),
    steps: [
      {
        type: 'search',
        blocks: [
          { kind: 'list', label: 'Search', items: queries },
          { kind: 'tags', label: 'Found in the search', items: tags },
        ],
      },
    ],
  });
  const amount = 'Hva koster et gebyr på 2000 kroner?';

  it('passes a year the model wrote into its own search on a question that names none', () => {
    const t = searched([amount, 'gebyrbeløp 2022 statistikk'], ['title: 2022, ranked higher']);
    expect(assessTimeline(http(200, t), { detected: [], question: amount, tokens: true }).ok).toBe(
      true,
    );
  });

  it('fails an amount in the question read as a year', () => {
    const t = searched([amount, 'gebyr på 2000 kroner'], ['title: 2000, ranked higher']);
    expect(
      assessTimeline(http(200, t), { detected: [], question: amount, tokens: true }),
    ).toMatchObject({ ok: false, detail: 'unexpected detection title: 2000, ranked higher' });
  });

  it('fails a detection that no search names, as an alias of a word in the question', () => {
    const question = 'Hva sier DFØ om veiledning?';
    const t = searched(
      [question],
      ['orgs_long: Direktoratet for forvaltning og økonomistyring, ranked higher'],
    );
    expect(assessTimeline(http(200, t), { detected: [], question, tokens: true }).ok).toBe(false);
  });

  it('fails a run that did not complete', () => {
    const t = { ...timeline([]), status: 'failed' };
    expect(assessTimeline(http(200, t), { tokens: true }).detail).toBe('status failed');
  });

  it('fails a timeline without steps', () => {
    const t = { ...timeline([]), steps: [] };
    expect(assessTimeline(http(200, t), { tokens: true }).detail).toBe('no steps');
  });

  it('fails a timeline without input tokens', () => {
    const t = { ...timeline([]), inputTokens: undefined };
    expect(assessTimeline(http(200, t), { tokens: true }).ok).toBe(false);
  });

  it('fails a timeline without token stats per model, as on 96305c01', () => {
    const t = { ...timeline([]), stats: { byModel: [] } };
    expect(assessTimeline(http(200, t), { tokens: true }).detail).toBe(
      'no token stats per model on the timeline',
    );
  });

  const failed = (blocks: object[]) => ({
    status: 'failed',
    steps: [{ type: 'model', blocks }],
  });

  it('passes a failed run whose timeline shows the provider’s status', () => {
    const t = failed([
      { kind: 'quote', text: 'The model refused the request' },
      { kind: 'quote', label: 'The provider answered 400', text: 'temperature: Extra inputs' },
    ]);
    expect(assessTimeline(http(200, t), { tokens: true, failed: true }).ok).toBe(true);
  });

  it('reads the provider label in bokmål too', () => {
    const t = failed([{ kind: 'note', text: 'Leverandøren svarte 400' }]);
    expect(assessTimeline(http(200, t), { tokens: true, failed: true }).ok).toBe(true);
  });

  it('fails a failed run whose timeline hides the provider’s status, as on 96305c01', () => {
    const t = failed([{ kind: 'quote', text: 'step failed' }]);
    expect(assessTimeline(http(200, t), { tokens: true, failed: true }).detail).toBe(
      'a failed run shows no provider status',
    );
  });

  it('fails when a run that failed shows as completed', () => {
    expect(assessTimeline(http(200, timeline([])), { tokens: true, failed: true }).detail).toBe(
      'status completed, expected failed',
    );
  });
});

describe('outcomes', () => {
  it('calls a first-try pass a pass', () => {
    expect(outcomeOf([true])).toBe('pass');
  });

  it('calls a pass on retry flaky', () => {
    expect(outcomeOf([false, true])).toBe('flaky');
  });

  it('calls two failures a failure', () => {
    expect(outcomeOf([false, false])).toBe('fail');
  });

  it('counts a flaky check as passed in the run', () => {
    expect(overallOutcome([check({ outcome: 'flaky' })], allTiers)).toBe('pass');
  });

  it('fails the run on any failed check', () => {
    expect(overallOutcome([check({ outcome: 'fail' }), check({})], allTiers)).toBe('fail');
  });

  it('does not count a timeline the credential cannot read against a green run', () => {
    const unread = check({ outcome: 'skip', skipReason: 'credential' });
    expect(overallOutcome([check({}), unread], allTiers)).toBe('pass');
  });

  it.each(['budget', 'time', 'key', 'tier', 'unavailable'] as const)(
    'calls a run with a check skipped for %s partial',
    (skipReason) => {
      expect(overallOutcome([check({ outcome: 'skip', skipReason })], allTiers)).toBe('partial');
    },
  );

  it('calls a run without the core tier partial', () => {
    expect(overallOutcome([check({})], ['free', 'cheap'])).toBe('partial');
  });

  it('says a model check ran only when a check outside the free tier was not skipped', () => {
    expect(modelChecksRan([check({}), check({ tier: 'cheap', outcome: 'skip' })])).toBe(false);
    expect(modelChecksRan([check({}), check({ tier: 'cheap', outcome: 'fail' })])).toBe(true);
    expect(modelChecksRan([check({ tier: 'core', outcome: 'pass' })])).toBe(true);
  });
});

describe('daily cap', () => {
  it('runs every tier up to the cap', () => {
    expect(tiersToRun('all', 6, 6)).toEqual({ tiers: allTiers });
  });

  it('runs only the free tier past the cap, and says why', () => {
    expect(tiersToRun('all', 7, 6)).toEqual({
      tiers: ['free'],
      note: '7 smoke runs today, over the cap of 6, so only the free tier ran.',
    });
  });

  it('runs only the free tier when it cannot count today’s runs', () => {
    expect(tiersToRun('cheap', undefined, 6).tiers).toEqual(['free']);
  });

  it('runs the free and cheap tiers when only those are asked for', () => {
    expect(tiersToRun('cheap', 0, 6).tiers).toEqual(['free', 'cheap']);
  });

  it('runs every wanted tier when uncapped, whatever the count', () => {
    expect(tiersToRun('all', 99, 6, false)).toEqual({ tiers: allTiers });
    expect(tiersToRun('all', undefined, 6, false)).toEqual({ tiers: allTiers });
  });

  it('needs no note for a free run, whatever the count', () => {
    expect(tiersToRun('free', undefined, 6)).toEqual({ tiers: ['free'] });
    expect(tiersToRun('free', 99, 6)).toEqual({ tiers: ['free'] });
  });
});

describe('budget', () => {
  it('prices input and output tokens separately', () => {
    expect(costOf({ input: 1000, output: 100 }, { input: 0.001, output: 0.01 })).toBeCloseTo(2);
  });

  it('has no cost without a price or without tokens', () => {
    expect(costOf({ input: 1, output: 1 }, undefined)).toBeUndefined();
    expect(costOf(undefined, { input: 1, output: 1 })).toBeUndefined();
  });

  it('counts the measured cost when it is higher than the estimate', () => {
    const budget = new Budget(1);
    budget.reserve(0.2);
    budget.settle(0.2, 0.7);
    expect(budget.spent).toBeCloseTo(0.7);
  });

  it('counts the estimate when the measured cost is lower', () => {
    const budget = new Budget(1);
    budget.reserve(0.2);
    budget.settle(0.2, 0.05);
    expect(budget.spent).toBeCloseTo(0.2);
  });

  it('allows a check that brings the run exactly to the cap', () => {
    const budget = new Budget(1);
    budget.reserve(0.5);
    expect(budget.allows(0.5)).toBe(true);
    expect(budget.allows(0.51)).toBe(false);
  });
});

describe('a model check', () => {
  const deps = (over: Partial<ModelCheckDeps> = {}): ModelCheckDeps => ({
    budget: new Budget(2.5),
    price: { input: 0.0001, output: 0.001 },
    deadline: 1_000_000,
    attemptMs: 150_000,
    retryMs: 20_000,
    now: () => 0,
    wait: async () => undefined,
    ...over,
  });
  const attempts = (...verdicts: Verdict[]) => {
    const queue = [...verdicts];
    return async () => queue.shift() ?? { ok: false, detail: 'called too often' };
  };
  const blip: Verdict = { ok: false, detail: '503', retry: true, task: 't-1' };
  const passed: Verdict = {
    ok: true,
    detail: 'ok',
    task: 't-2',
    tokens: { input: 1000, output: 100 },
  };
  const refused: Verdict = { ok: false, detail: '403', retry: false };

  it('passes on the first try without waiting', async () => {
    let waited = 0;
    const r = await runModelCheck(
      'cheap',
      'm',
      0.1,
      attempts(passed),
      deps({ wait: async () => void waited++ }),
    );
    expect(r).toMatchObject({ outcome: 'pass', attempts: 1, tasks: ['t-2'] });
    expect(waited).toBe(0);
  });

  it('retries a retryable failure once, keeping both runs, and calls it flaky', async () => {
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(blip, passed), deps());
    expect(r).toMatchObject({ outcome: 'flaky', attempts: 2, tasks: ['t-1', 't-2'] });
  });

  it('never retries a failure that is not retryable', async () => {
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(refused, passed), deps());
    expect(r).toMatchObject({ outcome: 'fail', attempts: 1, detail: '403' });
  });

  it('fails after two retryable failures', async () => {
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(blip, blip), deps());
    expect(r).toMatchObject({ outcome: 'fail', attempts: 2 });
  });

  it('skips a check whose first try would pass the budget', async () => {
    const budget = new Budget(0.05);
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(passed), deps({ budget }));
    expect(r).toMatchObject({ outcome: 'skip', skipReason: 'budget', attempts: 0 });
  });

  it('fails without a retry when the retry would pass the budget', async () => {
    const budget = new Budget(0.15);
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(blip, passed), deps({ budget }));
    expect(r).toMatchObject({ outcome: 'fail', attempts: 1 });
  });

  it('skips a check that could not finish before the run’s deadline', async () => {
    const r = await runModelCheck(
      'cheap',
      'm',
      0.1,
      attempts(passed),
      deps({ now: () => 900_000 }),
    );
    expect(r).toMatchObject({ outcome: 'skip', skipReason: 'time', attempts: 0 });
  });

  it('fails without a retry when the retry could not finish before the deadline', async () => {
    const r = await runModelCheck(
      'cheap',
      'm',
      0.1,
      attempts(blip, passed),
      deps({ now: () => 840_000 }),
    );
    expect(r).toMatchObject({ outcome: 'fail', attempts: 1 });
  });

  it('never lets checks that run at once start past the per-run budget', async () => {
    const budget = new Budget(0.25);
    const slow = async (): Promise<Verdict> => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { ok: true, detail: 'ok' };
    };
    const results = await Promise.all(
      [1, 2, 3].map((n) =>
        runModelCheck('cheap', `m${n}`, 0.1, slow, deps({ budget, price: undefined })),
      ),
    );
    expect(results.map((r) => r.outcome)).toEqual(['pass', 'pass', 'skip']);
    expect(results[2]).toMatchObject({ skipReason: 'budget' });
    expect(budget.spent).toBeCloseTo(0.2);
  });

  it('reports the measured cost and charges the budget at least the estimate', async () => {
    const budget = new Budget(2.5);
    const r = await runModelCheck('cheap', 'm', 0.1, attempts(passed), deps({ budget }));
    expect(r.costKr).toBeCloseTo(0.2);
    expect(budget.spent).toBeCloseTo(0.2);
  });
});

describe('checks run a few at a time', () => {
  const counted = () => {
    let running = 0;
    const seen = { most: 0 };
    const task = (value: number, ms: number) => async () => {
      running++;
      seen.most = Math.max(seen.most, running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running--;
      return value;
    };
    return { seen, task };
  };

  it('runs at most the given number at once', async () => {
    const { seen, task } = counted();
    await inLanes(2, [task(1, 15), task(2, 1), task(3, 1), task(4, 5)]);
    expect(seen.most).toBe(2);
  });

  it('keeps the results in the order given', async () => {
    const { task } = counted();
    expect(await inLanes(2, [task(1, 15), task(2, 1), task(3, 1), task(4, 5)])).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it('runs one at a time with one lane', async () => {
    const { seen, task } = counted();
    await inLanes(1, [task(1, 5), task(2, 5), task(3, 5)]);
    expect(seen.most).toBe(1);
  });

  it('copes with no tasks', async () => {
    expect(await inLanes(3, [])).toEqual([]);
  });
});

describe('text from genki', () => {
  it('stays on one table row', () => {
    expect(clip('a|b\nc')).toBe('a\\|b c');
  });

  it('keeps a backslash before a pipe from opening the cell', () => {
    expect(clip('a\\|b')).toBe('a\\\\\\|b');
  });

  it('mentions nobody', () => {
    expect(clip('@someone')).not.toMatch(/@[a-z]/);
  });

  it('is cut short', () => {
    expect(clip('x'.repeat(500)).length).toBeLessThanOrEqual(200);
  });

  it('cleans a long adversarial string in linear time', () => {
    const started = performance.now();
    clip(`${' \n|@'.repeat(200_000)}x`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('sources', () => {
  const source = (document_id: string, index?: number) => ({
    document_id,
    ...(index === undefined ? {} : { index }),
  });

  it('passes when each cited document is listed once', () => {
    expect(assessSourcesUnique([source('a', 1), source('b', 2), source('a')]).ok).toBe(true);
  });

  it('fails when a cited document is listed once per chunk, as on 96305c01', () => {
    const v = assessSourcesUnique([source('a', 1), source('a', 2), source('a', 3), source('b', 4)]);
    expect(v).toMatchObject({ ok: false, detail: '1 documents listed more than once (a x3)' });
  });

  it('reads the sources of a streamed answer from its frames', () => {
    const text = `data: ${JSON.stringify({ sources: [source('a', 1)] })}\n\ndata: [DONE]\n`;
    expect(sourcesOfAnswer(http(200, text), true)).toEqual([source('a', 1)]);
  });

  it('reads the sources of an answer from its body', () => {
    expect(sourcesOfAnswer(http(200, { sources: [source('b', 1)] }), false)).toEqual([
      source('b', 1),
    ]);
  });
});

describe('the playground', () => {
  it('passes an answered run and keeps its run id', () => {
    const v = assessPlayground(
      http(200, { runId: 'r-1', text: 'Svar', sources: [{}], tokensIn: 10, tokensOut: 2 }),
    );
    expect(v).toMatchObject({ ok: true, task: 'r-1', detail: '1 sources, 10/2 tokens' });
  });

  it('fails the residency refusal of 96305c01 with its path', () => {
    const v = assessPlayground(
      http(422, {
        title: 'Invalid setup',
        errors: [{ path: 'setup.knowledge', message: 'dataset is global, the model is eu' }],
      }),
    );
    expect(v).toMatchObject({ ok: false, retry: false });
    expect(v.detail).toBe(
      'playground answered 422 Invalid setup: setup.knowledge dataset is global, the model is eu',
    );
  });

  it('fails an empty answer and retries it', () => {
    expect(assessPlayground(http(200, { runId: 'r', text: ' ' }))).toMatchObject({
      ok: false,
      retry: true,
    });
  });
});

describe('validation', () => {
  it('passes a refusal at the expected path', () => {
    const r = http(422, { errors: [{ path: 'spec.strategy.config.temperature', message: 'x' }] });
    expect(assessRefusal(r, 'spec.strategy.config.temperature').ok).toBe(true);
  });

  it('passes a refusal below the expected path', () => {
    const r = http(422, { errors: [{ path: 'spec.strategy.id', message: 'x' }] });
    expect(assessRefusal(r, 'spec.strategy').ok).toBe(true);
  });

  it('fails a refusal at another path', () => {
    const r = http(422, { errors: [{ path: 'spec.model', message: 'x' }] });
    expect(assessRefusal(r, 'spec.strategy').detail).toBe('422 without spec.strategy (spec.model)');
  });

  it('fails when a broken definition is accepted', () => {
    expect(assessRefusal(http(200, { valid: true }), 'spec.strategy').ok).toBe(false);
  });
});

describe('expected statuses', () => {
  it('passes an expected refusal', () => {
    expect(assessStatus(http(403, {}), [403], 'an operator write')).toEqual({
      ok: true,
      detail: 'an operator write: 403',
    });
  });

  it('fails a write that should have been refused', () => {
    expect(assessStatus(http(201, {}), [403], 'publish').detail).toBe('publish: 201, expected 403');
  });
});

describe('internal smoke services', () => {
  const published = (visibility?: string) =>
    http(200, { latest: { definition: { spec: visibility ? { visibility } : {} } } });

  it('passes a smoke service the portal never lists because it is internal', () => {
    expect(assessInternal(published('internal'), 'smoke').ok).toBe(true);
  });

  it('fails a smoke service published without visibility internal', () => {
    expect(assessInternal(published(), 'smoke')).toEqual({
      ok: false,
      detail: 'smoke is not internal, so the portal lists it',
    });
  });
});

describe('scope refusals', () => {
  const problem = (status: number, type: string) => http(status, { type });

  it('passes a 403 with the test-runner scope type', () => {
    expect(assessScopeRefusal(problem(403, scope), scope, '/operator/x').ok).toBe(true);
  });

  it('fails a read that answered', () => {
    expect(assessScopeRefusal(http(200, {}), scope, '/operator/x').detail).toBe(
      '/operator/x: 200, expected 403',
    );
  });

  it('fails a 403 of another kind', () => {
    expect(assessScopeRefusal(problem(403, 'about:blank'), scope, '/operator/x').ok).toBe(false);
  });
});

describe('problem language', () => {
  const problem = (title: string) => http(404, { title });

  it('passes different titles with no Norwegian letters in English', () => {
    expect(assessProblemLanguage(problem('Fant ikke'), problem('Not found')).ok).toBe(true);
  });

  it('fails the same title in both languages', () => {
    expect(assessProblemLanguage(problem('Not found'), problem('Not found')).ok).toBe(false);
  });

  it('fails Norwegian in the English title', () => {
    expect(assessProblemLanguage(problem('Fant ikke'), problem('Ikke tilgjengelig på')).ok).toBe(
      false,
    );
  });
});

const scope = 'urn:genai:problem:test-runner-scope';

const plan = {
  screenErrorText: ['Kunne ikke hente dataene'],
  scopeRefusal: scope,
  unsafePlaygroundText: ['svarte ikke', 'There is nothing wrong with the setup'],
  signedOutHeadings: ['Du er logget ut', 'Økten din er utløpt'],
};

const screen = (over: Partial<ScreenObservation> = {}): ScreenObservation => ({
  app: 'portal',
  path: '#/overview',
  status: 200,
  api: [{ path: '/tenants/1/overview', status: 200 }],
  pageErrors: [],
  alerts: [],
  heading: true,
  text: 'Oversikt',
  ...over,
});

describe('screens', () => {
  it('passes a screen that loaded', () => {
    expect(assessScreen(screen(), plan).ok).toBe(true);
  });

  it('fails a screen whose API answered 5xx', () => {
    const v = assessScreen(screen({ api: [{ path: '/tenants/1/usage', status: 500 }] }), plan);
    expect(v.detail).toBe('API 500 /tenants/1/usage');
  });

  it('tolerates a 404 the screen asked for, and fails a 403', () => {
    expect(assessScreen(screen({ api: [{ path: '/x', status: 404 }] }), plan).ok).toBe(true);
    expect(assessScreen(screen({ api: [{ path: '/x', status: 403 }] }), plan).ok).toBe(false);
  });

  it('tolerates a read refused to the test-runner key, and fails another 403', () => {
    const refused = { path: '/operator/proposals', status: 403, problem: scope };
    expect(assessScreen(screen({ api: [refused] }), plan).detail).toBe(
      '1 API calls, 1 refused to the test-runner key',
    );
    const other = { ...refused, problem: 'urn:genai:problem:forbidden' };
    expect(assessScreen(screen({ api: [other] }), plan).ok).toBe(false);
  });

  it('fails an error shown on the page', () => {
    expect(assessScreen(screen({ alerts: ['Noe er galt'] }), plan).ok).toBe(false);
    expect(assessScreen(screen({ text: 'Kunne ikke hente dataene' }), plan).ok).toBe(false);
  });

  it('fails an uncaught page error', () => {
    expect(assessScreen(screen({ pageErrors: ['TypeError'] }), plan).ok).toBe(false);
  });

  it('fails a screen without a main heading', () => {
    expect(assessScreen(screen({ heading: false }), plan).detail).toBe('no main heading');
  });

  it('fails a page that did not load', () => {
    expect(assessScreen(screen({ status: 502 }), plan).detail).toBe('the page answered 502');
  });
});

describe('the playground screen', () => {
  const run = (status: number, text: string) =>
    screen({ api: [{ path: '/tenants/1/playground/runs/stream', status }], text });

  it('fails a 422 shown as the model not answering, as on 96305c01', () => {
    expect(assessPlaygroundScreen(run(422, 'Modellen svarte ikke. Prøv igjen.'), plan).detail).toBe(
      'the API answered 422 and the page says "svarte ikke"',
    );
  });

  it('fails a refused run even when the message is right', () => {
    expect(assessPlaygroundScreen(run(422, 'Ugyldig oppsett'), plan).detail).toBe(
      'the playground run answered 422',
    );
  });

  it('passes an answered run', () => {
    expect(assessPlaygroundScreen(run(200, 'Svar'), plan).ok).toBe(true);
  });

  it('fails an answered run when the page throws', () => {
    const crashed = { ...run(200, 'Svar'), pageErrors: ['TypeError: x is undefined'] };
    expect(assessPlaygroundScreen(crashed, plan).ok).toBe(false);
  });

  it('fails when no run was sent', () => {
    expect(assessPlaygroundScreen(screen(), plan).detail).toBe('no playground run was sent');
  });

  it('names the problem type and detail of a refused run', () => {
    const refused = screen({
      api: [
        {
          path: '/tenants/1/playground/runs/stream',
          status: 403,
          problem: 'urn:genai:problem:test-runner-scope',
          why: 'A test-runner key tries smoke- services in the playground.',
        },
      ],
    });
    expect(assessPlaygroundScreen(refused, plan).detail).toBe(
      'the playground run answered 403 urn:genai:problem:test-runner-scope A test-runner key tries smoke- services in the playground.',
    );
  });

  it('says why no run was sent when the steps failed', () => {
    const stuck = screen({ pageErrors: ['Error: no published version'] });
    expect(assessPlaygroundScreen(stuck, plan).detail).toBe(
      'no playground run was sent: Error: no published version',
    );
  });
});

describe('an expired session', () => {
  it('passes the signed-out page', () => {
    expect(assessSignedOut(screen({ text: 'Du er logget ut' }), plan).ok).toBe(true);
  });

  it('fails a screen error instead of the signed-out page', () => {
    expect(
      assessSignedOut(screen({ text: 'Du er logget ut. Kunne ikke hente dataene' }), plan).ok,
    ).toBe(false);
  });

  it('fails when the page shows neither', () => {
    expect(assessSignedOut(screen({ text: 'Oversikt' }), plan).ok).toBe(false);
  });
});

describe('known issues', () => {
  const check = (outcome: CheckResult['outcome']): CheckResult => ({
    id: 'timeline:agent-detect-dfo',
    tier: 'core',
    outcome,
    detail: 'not detected: DFØ',
    attempts: 2,
    tasks: [],
  });

  it('reports a failure with a known issue as known, not failed', () => {
    expect(withKnownIssue(check('fail'), '#442')).toMatchObject({
      outcome: 'known',
      knownIssue: '#442',
    });
  });

  it('says when a known issue starts passing', () => {
    expect(withKnownIssue(check('pass'), '#442').detail).toBe(
      'not detected: DFØ; known issue #442 now passes',
    );
  });

  it('keeps a flaky pass flaky and notes that the known issue passes', () => {
    expect(withKnownIssue(check('flaky'), '#442')).toMatchObject({
      outcome: 'flaky',
      knownIssue: '#442',
    });
  });

  it('keeps a skipped check skipped', () => {
    expect(withKnownIssue(check('skip'), '#442').outcome).toBe('skip');
  });

  it('leaves a check without a known issue alone', () => {
    expect(withKnownIssue(check('fail'), undefined).outcome).toBe('fail');
  });

  it('does not fail the run for a known failure', () => {
    expect(overallOutcome([withKnownIssue(check('fail'), '#442')], allTiers)).toBe('pass');
  });

  it('does not count a check the credential cannot reach yet against a green run', () => {
    expect(overallOutcome([{ ...check('skip'), skipReason: 'credential' }], allTiers)).toBe('pass');
  });
});

describe('run helpers', () => {
  it('treats a run as failed on a non-200 answer or a stream that ends in error', () => {
    expect(runFailedOf(http(422, {}), false)).toBe(true);
    expect(runFailedOf(http(200, completion()), false)).toBe(false);
    const errorFrame = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'error' }] })}\n\ndata: [DONE]\n\n`;
    expect(runFailedOf(http(200, errorFrame), true)).toBe(true);
  });

  it('falls back when a body is not JSON or is null', () => {
    expect(parseJsonOr('<html>', { services: [] })).toEqual({ services: [] });
    expect(parseJsonOr('null', { services: [] })).toEqual({ services: [] });
    expect(parseJsonOr('{"a":1}', {})).toEqual({ a: 1 });
  });

  it('turns a check id into a file name without slashes', () => {
    expect(fileNameOf('model:foundry-openai/gpt-5.4-mini')).toBe(
      'model-foundry-openai-gpt-5.4-mini',
    );
    expect(fileNameOf('../x')).not.toContain('/');
  });
});

describe('the key in lockdown', () => {
  const key = 'gp_test_abcdefghijklmnopqrstuvwxyz1234';
  const keys = (modelsInLockdown: boolean) =>
    http(200, {
      keys: [
        { prefix: 'gp_othe', lastFour: '9999', modelsInLockdown: true },
        { prefix: key.slice(0, 7), lastFour: key.slice(-4), modelsInLockdown },
      ],
    });
  const noKeys = http(200, { keys: [] });

  it('fails when the key may not use models in lockdown, and says how to fix it', () => {
    expect(assessKeyAdmission([keys(false)], key, true)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('rotate it from an Entra login'),
    });
    expect(assessKeyAdmission([keys(true)], key, true).ok).toBe(true);
  });

  it('passes outside lockdown, and fails when the key is in no key list', () => {
    expect(assessKeyAdmission([keys(false)], key, false).ok).toBe(true);
    expect(assessKeyAdmission([noKeys, noKeys], key, true).ok).toBe(false);
  });

  it('finds a tenant-wide key in the tenant key list when the service list lacks it', () => {
    expect(assessKeyAdmission([noKeys, keys(true)], key, true).ok).toBe(true);
    expect(assessKeyAdmission([noKeys, keys(false)], key, true)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('rotate it from an Entra login'),
    });
  });

  it('is unavailable when the key may not read a key list and is in none it can read', () => {
    expect(assessKeyAdmission([http(403, {}), noKeys], key, true).unavailable).toBe(true);
    expect(assessKeyAdmission([http(403, {}), keys(true)], key, true).ok).toBe(true);
  });
});

describe('the playground version', () => {
  it('opens the playground on the in-use edition of the smoke service', () => {
    expect(playgroundPath('smoke')).toBe('#/playground?service=smoke&edition=live');
  });

  const playgroundPage = (edition: { shown: boolean; published: boolean; checked: boolean }) => {
    const calls: string[] = [];
    let loaded = false;
    const inUse = {
      first: () => inUse,
      waitFor: async () => {
        if (!edition.shown) throw new Error('timeout waiting for the edition radio');
      },
      isDisabled: async () => !edition.published,
      isChecked: async () => edition.checked,
      check: async () => {
        calls.push('in use');
        loaded = true;
      },
    };
    const send = {
      waitFor: async () => {
        if (!loaded) throw new Error('timeout waiting for Send');
      },
      click: async () => void calls.push('send'),
    };
    const form = {
      locator: (q: string) =>
        q.startsWith('button') ? send : { fill: async () => void calls.push('fill') },
    };
    const page = {
      getByRole: (role: string, o: { name: RegExp }) => {
        expect(role).toBe('radio');
        expect(o.name.test('I bruk')).toBe(true);
        return inUse;
      },
      locator: () => ({ filter: () => ({ last: () => form }) }),
      waitForResponse: async () => undefined,
      waitForTimeout: async () => undefined,
    };
    if (edition.checked && edition.published) loaded = true;
    return { page: page as never, calls };
  };

  it('sends the question on the in-use edition the playground opened with', async () => {
    const { page, calls } = playgroundPage({ shown: true, published: true, checked: true });
    await playgroundRun('q')(page);
    expect(calls).toEqual(['fill', 'send']);
  });

  it('switches to the in-use edition before sending when the playground opened on the test edition', async () => {
    const { page, calls } = playgroundPage({ shown: true, published: true, checked: false });
    await playgroundRun('q')(page);
    expect(calls).toEqual(['in use', 'fill', 'send']);
  });

  it('sends nothing when the service has no published version', async () => {
    const { page, calls } = playgroundPage({ shown: true, published: false, checked: false });
    await expect(playgroundRun('q')(page)).rejects.toThrow('no published version');
    expect(calls).not.toContain('send');
  });

  it('sends nothing when the smoke service is not in the playground', async () => {
    const { page, calls } = playgroundPage({ shown: false, published: false, checked: false });
    await expect(playgroundRun('q')(page)).rejects.toThrow('not in it');
    expect(calls).not.toContain('send');
  });
});
