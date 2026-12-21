// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from './api';
import { EngineSwitchSection } from './screens/config/EngineSwitch';

document.getAnimations ??= () => [];
afterEach(cleanup);

interface Call {
  method: string;
  path: string;
  body: unknown;
  reason: string;
}

// 'pending' never answers, for a screen that is still loading.
type Handler = (call: Call) => [number, unknown] | 'pending';

const platform = (routes: Record<string, Handler>) => {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const path = `${url.pathname.replace(/^\/api/, '')}${url.search}`;
    const method = init?.method ?? 'GET';
    const call = {
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      reason: decodeURIComponent(new Headers(init?.headers).get('change-reason') ?? ''),
    };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    const answer: [number, unknown] | 'pending' = handler
      ? handler(call)
      : [404, { title: 'Not found' }];
    if (answer === 'pending') return new Promise<Response>(() => undefined);
    const [status, body] = answer;
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, api: createApiClient({ baseUrl: '/api', fetch, token: () => 'ops' }) };
};

const dataset = 'digdir/genki-docs';
const base = `/operator/datasets/${encodeURIComponent(dataset)}`;
const embedding = { model: 'foundry/text-embedding-3-small', dimensions: 1536 };

const engineOn = (endpoint: string, extra: Record<string, unknown> = {}) => ({
  dataset,
  endpoint,
  engine: 'pgvector',
  title: 'Postgres med pgvector',
  builtin: true,
  runsAt: 'platform',
  embedding,
  capabilities: { supported: [], missing: [] },
  usedBy: [],
  canSwitch: true,
  retentionDays: 14,
  ...extra,
});

const entry = (id: string, spec: Record<string, unknown>) => ({
  id,
  kind: 'knowledge-endpoint',
  scope: 'platform',
  origin: 'api',
  version: 1,
  spec,
});

const endpoints = {
  data: [
    entry('kudos-elastic', {
      engine: 'elasticsearch',
      baseURL: 'https://kudos-ts.example',
      sharing: { tenants: '*' },
    }),
    entry('knowledge-pg', {
      engine: 'pgvector',
      options: { connection: 'knowledge' },
      sharing: { tenants: '*' },
    }),
    entry('elastic-digdir', { engine: 'elasticsearch', baseURL: 'https://elastic.example' }),
  ],
};

const switchView = (state: string, extra: Record<string, unknown> = {}) => ({
  id: `engine-switch:platform:${dataset}:s1`,
  sid: 's1',
  version: 1,
  dataset,
  from: 'kudos-elastic',
  to: 'knowledge-pg',
  method: 'reingest',
  state,
  estimate: { costNok: { min: 0, max: 1 }, durationMinutes: { min: 1, max: 5 } },
  progress: { percent: state === 'running' ? 40 : 100, documents: 120, total: 300 },
  attempt: 1,
  startedAt: '2026-11-04T12:00:00Z',
  startedBy: 'operator:entra:ola',
  updatedAt: '2026-11-04T12:01:00Z',
  generation: 'g-20261104-3a9f1c',
  minimumReasonLength: 10,
  canRollback: false,
  ...extra,
});

/** A switch that moves through the given states, one per read. */
const sequence = (...states: [string, Record<string, unknown>?][]) => {
  let i = 0;
  return (): [number, unknown] => {
    const [state, extra] = states[Math.min(i++, states.length - 1)] ?? ['running'];
    return [200, switchView(state, extra)];
  };
};

const estimate = (reingest: Record<string, unknown> = {}) => ({
  dataset,
  from: 'kudos-elastic',
  to: 'knowledge-pg',
  estimate: true,
  basis: { documents: 301, counted: true },
  copy: { available: false, costNok: { min: 0, max: 0 }, durationMinutes: { min: 0, max: 0 } },
  reingest: {
    available: true,
    costNok: { min: 1, max: 3 },
    durationMinutes: { min: 2, max: 6 },
    ...reingest,
  },
});
const estimateRoute = `GET ${base}/engine-switches/estimate?to=knowledge-pg&method=reingest`;

const startMove = async (reason = 'Flytter dokumentasjonen til kunnskapsdatabasen') => {
  fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
  await screen.findByText(/Innlesing på nytt/);
  fireEvent.change(screen.getByLabelText('Begrunnelse'), { target: { value: reason } });
  fireEvent.click(screen.getByRole('button', { name: 'Start flyttingen' }));
};

describe('engine switch of a platform dataset in the console', () => {
  it('a platform dataset moves to a knowledge endpoint and is followed to ready', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
      [`POST ${base}/engine-switches`]: () => [202, switchView('running')],
      [`GET ${base}/engine-switches/s1`]: sequence(
        ['running'],
        ['comparing'],
        ['ready', { failedDocuments: 2 }],
      ),
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={1} />);

    expect(await screen.findByText(/Søkemotor nå: kudos-elastic/)).toBeTruthy();
    await startMove();

    const start = calls.find((c) => c.method === 'POST');
    expect(start?.body).toEqual({ to: 'knowledge-pg', method: 'reingest', embedding });
    expect(start?.reason).toBe('Flytter dokumentasjonen til kunnskapsdatabasen');
    expect(await screen.findByText('Klar til å tas i bruk')).toBeTruthy();
    expect(screen.getByText(/g-20261104-3a9f1c/)).toBeTruthy();
    expect(screen.getByText('2 dokumenter kunne ikke leses inn')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ta i bruk' })).toBeTruthy();
  });

  it('only knowledge endpoints are offered as the target', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    const target = screen.getByLabelText('Til søkemotor');
    expect(
      within(target)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['knowledge-pg']);
  });

  it('a dataset already on the knowledge database says so and offers no move', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('knowledge-pg')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    expect(await screen.findByText('Dokumentsamlingen ligger i kunnskapsdatabasen.')).toBeTruthy();
    expect(screen.queryByText(/Det finnes ingen søkemotor i kunnskapsdatabasen/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Flytt til kunnskapsdatabasen' })).toBeNull();
  });

  it('a pgvector endpoint without options is offered, since its connection defaults to the knowledge server', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [
        200,
        {
          data: [
            entry('kunnskapsserveren', { engine: 'pgvector', sharing: { tenants: '*' } }),
            entry('elastic-digdir', {
              engine: 'elasticsearch',
              baseURL: 'https://elastic.example',
            }),
          ],
        },
      ],
      [`GET ${base}/engine-switches/estimate?to=kunnskapsserveren&method=reingest`]: () => [
        200,
        { ...estimate(), to: 'kunnskapsserveren' },
      ],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    const target = screen.getByLabelText('Til søkemotor');
    expect(
      within(target)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['kunnskapsserveren']);
  });

  it('activating asks for a reason and then shows the knowledge endpoint as the engine', async () => {
    let engine = engineOn('kudos-elastic', { activeSwitch: switchView('ready') });
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engine],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
      [`POST ${base}/engine-switches/s1/activate`]: () => [202, switchView('activating')],
      [`GET ${base}/engine-switches/s1`]: () => {
        engine = engineOn('knowledge-pg', {
          previous: {
            endpoint: 'kudos-elastic',
            title: 'Postgres med pgvector',
            keptUntil: '2026-11-18T12:00:00Z',
            switch: `engine-switch:platform:${dataset}:s1`,
          },
        });
        return [200, switchView('active', { canRollback: true })];
      },
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={1} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Ta i bruk' }));
    expect(calls.some((c) => c.path.endsWith('/activate'))).toBe(false);
    expect(await screen.findByText(/Skriv en begrunnelse på minst 10 tegn/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Søket svarer like godt fra kunnskapsdatabasen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ta i bruk' }));

    expect(await screen.findByText(/Søkemotor nå: knowledge-pg/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/activate'))?.reason).toBe(
      'Søket svarer like godt fra kunnskapsdatabasen',
    );
  });

  it('roll back is offered while the old engine is kept', async () => {
    let engine = engineOn('knowledge-pg', {
      previous: {
        endpoint: 'kudos-elastic',
        title: 'Postgres med pgvector',
        keptUntil: '2026-11-18T12:00:00Z',
        switch: `engine-switch:platform:${dataset}:s1`,
      },
    });
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engine],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
      [`POST ${base}/engine-switches/s1/rollback`]: () => {
        engine = engineOn('kudos-elastic');
        return [200, switchView('rolled_back')];
      },
    });
    render(<EngineSwitchSection api={api} base={base} />);

    expect(await screen.findByText(/kudos-elastic beholdes til 18\.11\.2026/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Søket ble dårligere etter flyttingen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Rull tilbake til kudos-elastic' }));

    expect(await screen.findByText(/Søkemotor nå: kudos-elastic/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/rollback'))?.reason).toBe(
      'Søket ble dårligere etter flyttingen',
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Rull tilbake til kudos-elastic' })).toBeNull(),
    );
  });

  it('a refused start shows its reason', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
      [`POST ${base}/engine-switches`]: () => [
        409,
        {
          title: 'Vektormodellen foundry/text-embedding-3-small er ikke satt opp på plattformen.',
          status: 409,
          errors: [
            {
              path: 'embedding',
              message:
                'Vektormodellen foundry/text-embedding-3-small er ikke satt opp på plattformen.',
            },
          ],
        },
      ],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    await startMove();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Vektormodellen foundry/text-embedding-3-small er ikke satt opp på plattformen.',
    );
    expect(screen.getByText(/Søkemotor nå: kudos-elastic/)).toBeTruthy();
  });

  it('the estimate shows before a move starts', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, estimate()],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    expect(
      await screen.findByText('Innlesing på nytt: 1–3 kr, 2–6 min (301 dokumenter)'),
    ).toBeTruthy();
  });

  it('a move the estimate refuses cannot start', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [
        200,
        estimate({ available: false, reason: 'søkefraser kan ikke fylle et datasett her ennå' }),
      ],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    expect(await screen.findByText(/søkefraser kan ikke fylle/)).toBeTruthy();
    const start = screen.getByRole('button', { name: 'Start flyttingen' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('the comparison shows when the switch is ready', async () => {
    const comparison = {
      testSets: ['genki-docs-sporsmal'],
      cases: 10,
      k: 5,
      hitAt5: [0.9, 0.8],
      meanRank: [1.4, 1.3],
      latencyMs: [120, 80],
      errors: [0, 0],
      verdict: 'worse',
      examples: [],
    };
    const { api } = platform({
      [`GET ${base}/engine`]: () => [
        200,
        engineOn('kudos-elastic', {
          activeSwitch: switchView('ready', { comparison, minimumReasonLength: 20 }),
        }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    expect(
      await screen.findByText(
        'Treff blant de fem første: kudos-elastic 90 %, knowledge-pg 80 % (10 spørsmål)',
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Den nye søkemotoren treffer dårligere/)).toBeTruthy();
  });

  it("an agency's dataset is moved through its own routes", async () => {
    const agency = '/tenants/405003309/datasets/notater';
    const { api, calls } = platform({
      [`GET ${agency}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [`GET ${agency}/engine-switches/estimate?to=knowledge-pg&method=reingest`]: () => [
        200,
        estimate(),
      ],
      [`POST ${agency}/engine-switches`]: () => [202, switchView('running')],
      [`GET ${agency}/engine-switches/s1`]: () => [200, switchView('ready')],
    });
    render(<EngineSwitchSection api={api} base={agency} pollMs={1} />);

    await startMove();

    expect(await screen.findByText('Klar til å tas i bruk')).toBeTruthy();
    const start = calls.find((c) => c.method === 'POST');
    expect(start?.path).toBe(`${agency}/engine-switches`);
  });

  it('a running move can be cancelled with a reason', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [
        200,
        engineOn('kudos-elastic', { activeSwitch: switchView('running') }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [`GET ${base}/engine-switches/s1`]: () => [200, switchView('running')],
      [`POST ${base}/engine-switches/s1/cancel`]: () => [200, switchView('cancelled')],
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={60_000} />);

    fireEvent.change(await screen.findByLabelText('Begrunnelse'), {
      target: { value: 'Startet mot feil søkemotor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt flyttingen' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/cancel'))?.reason).toBe(
        'Startet mot feil søkemotor',
      ),
    );
  });

  it('the console shows how many documents were already in the generation', async () => {
    const running = switchView('running', {
      progress: { percent: 12, documents: 370, total: 3_000, already: 39_103 },
    });
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic', { activeSwitch: running })],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [`GET ${base}/engine-switches/s1`]: () => [200, running],
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={60_000} />);

    expect(
      await screen.findByText(/12 % \(370 av 3\s000 dokumenter, 39\s103 var allerede med\)/),
    ).toBeTruthy();
  });

  it('the console shows the documents already in the generation when the run sends no job', async () => {
    const running = switchView('running', {
      progress: { percent: 0, documents: 0, already: 46_000 },
    });
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic', { activeSwitch: running })],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [`GET ${base}/engine-switches/s1`]: () => [200, running],
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={60_000} />);

    expect(
      await screen.findByText(/0 % \(0 av 0 dokumenter, 46\s000 var allerede med\)/),
    ).toBeTruthy();
  });

  it("the console shows when a running switch's admission runs out, and warns in its last 4 hours", async () => {
    const running = switchView('running', { admissionRunsOutAt: '2026-11-15T07:56:00Z' });
    const routes = {
      [`GET ${base}/engine`]: (): [number, unknown] => [
        200,
        engineOn('kudos-elastic', { activeSwitch: running }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': (): [number, unknown] => [
        200,
        endpoints,
      ],
      [`GET ${base}/engine-switches/s1`]: (): [number, unknown] => [200, running],
    };
    const early = platform(routes);
    render(
      <EngineSwitchSection
        api={early.api}
        base={base}
        pollMs={60_000}
        now={() => new Date('2026-11-14T12:00:00Z')}
      />,
    );
    const calm = await screen.findByText(/Innlesingen er sluppet inn til 15\.11\.2026.*08:56/);
    expect(calm.closest('[data-color="warning"]')).toBeNull();
    cleanup();

    const late = platform(routes);
    render(
      <EngineSwitchSection
        api={late.api}
        base={base}
        pollMs={60_000}
        now={() => new Date('2026-11-15T05:00:00Z')}
      />,
    );
    const warned = await screen.findByText(
      /Innlesingen er sluppet inn bare til 15\.11\.2026.*08:56/,
    );
    expect(warned.closest('[data-color="warning"]')).not.toBeNull();
  });

  it('the console admits a running switch again with a reason', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [
        200,
        engineOn('kudos-elastic', {
          activeSwitch: switchView('running', { admissionRunsOutAt: '2026-11-15T07:56:00Z' }),
        }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [`POST ${base}/engine-switches/s1/readmit`]: () => [
        200,
        switchView('running', { admissionRunsOutAt: '2026-11-16T05:00:00Z' }),
      ],
    });
    render(
      <EngineSwitchSection
        api={api}
        base={base}
        pollMs={60_000}
        now={() => new Date('2026-11-15T05:00:00Z')}
      />,
    );

    fireEvent.change(await screen.findByLabelText('Begrunnelse'), {
      target: { value: 'Fyllingen av Kudos tar mer enn et døgn' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Slipp inn igjen' }));

    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/readmit'))?.reason).toBe(
        'Fyllingen av Kudos tar mer enn et døgn',
      ),
    );
    expect(
      await screen.findByText(/Innlesingen er sluppet inn til 16\.11\.2026.*06:00/),
    ).toBeTruthy();
  });

  it("a failed fill shows the worker's error under a Norwegian lead", async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [
        200,
        engineOn('kudos-elastic', {
          activeSwitch: switchView('failed', {
            error: { message: 'listing the source failed after its retries', percent: 0 },
          }),
        }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    expect(
      await screen.findByText('Innlesingen stoppet. Feilmeldingen fra plattformen:'),
    ).toBeTruthy();
    expect(screen.getByText('listing the source failed after its retries')).toBeTruthy();
  });

  it("an agency's dataset is offered only knowledge endpoints shared with it", async () => {
    const agency = '/tenants/405003309/datasets/notater';
    const { api } = platform({
      [`GET ${agency}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [
        200,
        {
          data: [
            entry('knowledge-pg', {
              engine: 'pgvector',
              options: { connection: 'knowledge' },
              sharing: { tenants: '*' },
            }),
            entry('knowledge-testdep', {
              engine: 'pgvector',
              options: { connection: 'knowledge' },
              sharing: { tenants: ['405003309'] },
            }),
            entry('knowledge-intern', { engine: 'pgvector', options: { connection: 'knowledge' } }),
          ],
        },
      ],
      [`GET ${agency}/engine-switches/estimate?to=knowledge-pg&method=reingest`]: () => [
        200,
        estimate(),
      ],
    });
    render(<EngineSwitchSection api={api} base={agency} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    const target = screen.getByLabelText('Til søkemotor');
    expect(
      within(target)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['knowledge-pg', 'knowledge-testdep']);
  });

  it("a refused estimate shows the platform's reason", async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic')],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [
        404,
        { title: 'Søkemotoren knowledge-pg finnes ikke for denne virksomheten.', status: 404 },
      ],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Søkemotoren knowledge-pg finnes ikke for denne virksomheten.',
    );
  });
});

describe('copying a dataset into the knowledge database in the console', () => {
  const large = { model: 'foundry/text-embedding-3-large-1536', dimensions: 1536 };
  const copyEstimate = (model?: string) => ({
    ...estimate({ available: false, reason: 'Datasettet har ingen innlesing å kjøre.' }),
    basis: { documents: 10064, counted: true, chunks: 621244, tokens: 447000000 },
    copy: {
      available: true,
      costNok: model ? { min: 430, max: 700 } : { min: 0, max: 1 },
      durationMinutes: { min: 80, max: 140 },
    },
    embeddings: [{ model: 'foundry/text-embedding-3-small', dimensions: 1536 }, large],
  });
  const kudos = { embedding: null };

  it('the console starts a copy with the chosen model when only copy is available, priced once it is chosen', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic', kudos)],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, copyEstimate()],
      [`${estimateRoute}&model=${encodeURIComponent(large.model)}`]: () => [
        200,
        copyEstimate(large.model),
      ],
      [`POST ${base}/engine-switches`]: () => [202, switchView('running', { method: 'copy' })],
      [`GET ${base}/engine-switches/s1`]: () => [200, switchView('running', { method: 'copy' })],
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={1} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    // Until a model is chosen, the copy has no price to show.
    expect(await screen.findByText('Velg en modell for å se hva kopien koster.')).toBeTruthy();
    expect(screen.queryByText(/^Kopi:/)).toBeNull();
    const start = screen.getByRole('button', { name: 'Start flyttingen' }) as HTMLButtonElement;
    // A dataset with no embedding of its own waits for a model.
    expect(start.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Embeddingmodell'), { target: { value: large.model } });
    expect(
      // Numbers are grouped as in Norwegian: 10 064.
      await screen.findByText(
        /^Kopi: 430–700 kr, 80–140 min \(10\s064 dokumenter, 621\s244 biter\)$/,
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Kopierer Kudos fra Elasticsearch' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start flyttingen' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      to: 'knowledge-pg',
      method: 'copy',
      embedding: large,
    });
  });

  it('a copy of named documents is started from the console with their ids', async () => {
    const { api, calls } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic', kudos)],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => [200, copyEstimate()],
      [`${estimateRoute}&model=${encodeURIComponent(large.model)}`]: () => [
        200,
        copyEstimate(large.model),
      ],
      [`POST ${base}/engine-switches`]: () => [202, switchView('running', { method: 'copy' })],
      [`GET ${base}/engine-switches/s1`]: () => [200, switchView('running', { method: 'copy' })],
    });
    render(<EngineSwitchSection api={api} base={base} pollMs={1} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    fireEvent.change(await screen.findByLabelText('Embeddingmodell'), {
      target: { value: large.model },
    });
    fireEvent.change(screen.getByLabelText('Bare disse dokumentene (valgfritt)'), {
      target: { value: '377252, 33 2447 ' },
    });
    // Choosing the model reloads only the price: the form stays as filled in.
    expect(await screen.findByText(/^Kopi: /)).toBeTruthy();
    expect(
      (screen.getByLabelText('Bare disse dokumentene (valgfritt)') as HTMLInputElement).value,
    ).toBe('377252, 33 2447 ');
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Kopierer tre Kudos-dokumenter' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start flyttingen' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      to: 'knowledge-pg',
      method: 'copy',
      embedding: large,
      documents: ['377252', '33', '2447'],
    });
  });

  it('the re-ingest note does not show while a copy estimate loads', async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [200, engineOn('kudos-elastic', kudos)],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
      [estimateRoute]: () => 'pending',
    });
    render(<EngineSwitchSection api={api} base={base} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Flytt til kunnskapsdatabasen' }));
    expect(await screen.findByLabelText('Til søkemotor')).toBeTruthy();
    expect(screen.queryByText(/leses inn på nytt fra kilden/)).toBeNull();
  });

  it("the console shows a copy's copied, skipped and failed counts", async () => {
    const { api } = platform({
      [`GET ${base}/engine`]: () => [
        200,
        engineOn('kudos-elastic', {
          ...kudos,
          activeSwitch: switchView('ready', {
            method: 'copy',
            failedDocuments: 2,
            copy: { copied: 9755, skipped: { no_uuid: 218, same_uuid: 89 }, failed: 2 },
          }),
        }),
      ],
      'GET /operator/catalog/entries?kind=knowledge-endpoint': () => [200, endpoints],
    });
    render(<EngineSwitchSection api={api} base={base} />);

    expect(
      await screen.findByText(
        /^Kopiert: 9\s755 · hoppet over: 307 \(218 uten UUID, 89 med samme UUID\) · feilet: 2$/,
      ),
    ).toBeTruthy();
  });
});
