// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createFormat } from '@genai/i18n';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigEntry } from '../../api';
import type { EvalRun } from '../../api/quality';
import type { TaskRow } from '../../types';
import { translator } from '../../i18n';
import { mockFetch } from '../../mock';
import { renderLive } from '../../test-utils';
import { changeOf, compareEditions, type EditionComparison } from './compare';
import { startEditions } from './compare-store';
import { gateName, judgeGate } from './quality-gates';

const v3On = {
  features: { flags: { tenant: { serviceV3: true as const } }, quality: { example: true } },
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const table = () =>
  screen.findByRole('table', { name: 'I bruk mot testutgaven' }, { timeout: 12000 });

const row = (t: HTMLElement, label: string) =>
  within(t).getByRole('rowheader', { name: label }).closest('tr') as HTMLTableRowElement;

const cells = (r: HTMLTableRowElement) =>
  [...r.querySelectorAll('td')].map((c) => (c.textContent ?? '').replace(/\s/g, ' '));

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('Kvalitet on the v3 service page', () => {
  it(
    'leads with I bruk against the testutgave on the service’s own runs, with the basis',
    {
      timeout: 30000,
    },
    async () => {
      await renderLive('#/services/rapportassistenten/quality', v3On);
      const t = await table();
      await waitFor(() => expect(cells(row(t, 'Andel bestått'))[0]).toBe('86 %'));
      expect(cells(row(t, 'Andel bestått')).slice(0, 2)).toEqual(['86 %', '90 %']);
      expect(cells(row(t, 'Andel bestått'))[2]).toMatch(/▲\s*4 poeng/);
      expect(cells(row(t, 'Med kilde')).slice(0, 2)).toEqual(['Ikke målt', 'Ikke målt']);
      expect(screen.getByText(/^Målt .* kl\. /)).toBeTruthy();
    },
  );

  it('shows «Ikke målt» for a service without runs, never another service’s score', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On, (url, method) =>
      method === 'GET' && /\/services\/rapportassistenten\/eval-runs$/.test(url)
        ? json({ data: [] })
        : undefined,
    );
    const t = await table();
    await waitFor(() =>
      expect(cells(row(t, 'Andel bestått')).slice(0, 2)).toEqual(['Ikke målt', 'Ikke målt']),
    );
    expect(t.textContent).not.toMatch(/%/);
    expect(screen.getAllByText('Ikke målt').length).toBeGreaterThan(1);
  });

  it('does not carry the scores over when the page moves to another service', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    const t = await table();
    await waitFor(() => expect(cells(row(t, 'Andel bestått'))[0]).toBe('86 %'));
    window.location.hash = '#/services/motereferat/quality';
    await screen.findByText('Ingen testspørsmål ennå.', undefined, { timeout: 12000 });
    expect(document.body.textContent).not.toMatch(/86\s%/);
    expect(screen.queryByRole('table', { name: 'I bruk mot testutgaven' })).toBeNull();
  });

  it('with no testspørsmål says so in one line and offers to save one from Prøv', async () => {
    await renderLive('#/services/motereferat/quality', v3On);
    await screen.findByText('Ingen testspørsmål ennå.', undefined, { timeout: 12000 });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre et spørsmål fra Prøv' }));
    const rail = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    expect(within(rail).getByRole('tab', { name: 'Prøv tjenesten', selected: true })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Spørsmål for spørsmål' })).toBeNull();
  });

  it('does not show the «I bruk · Kommer» section', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    expect(screen.queryByText('Kommer')).toBeNull();
  });

  it('shows the feedback on the page and keeps Forbedringer as its own entry', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    expect(
      await screen.findByRole('region', { name: 'Tilbakemeldinger fra brukerne' }),
    ).toBeTruthy();
    expect(screen.getByText('Forbedringer', { selector: 'summary, summary *' })).toBeTruthy();
  });

  const dayAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const run = (id: string, excerpt: string, name: string): TaskRow => ({
    id,
    status: 'completed',
    service: 'rapportassistenten',
    capability: '999888777/rapportassistenten/default',
    excerpt,
    createdAt: dayAgo(2),
    endedAt: dayAgo(2),
    actor: { kind: 'person', id: `employee:mock:${id}`, name },
  });
  const openFeedback = async () => {
    const urls = await renderLive('#/services/rapportassistenten/quality', {
      ...v3On,
      feedback: [
        {
          question: 'Hvor mange tilsyn hadde vi i fjor?',
          rating: 'down',
          comment: 'Gamle tall.',
          reasons: ['Utdatert'],
          at: dayAgo(1),
        },
        { question: 'Hva sier evalueringene?', rating: 'up', at: dayAgo(1) },
      ],
      tasks: [
        run('r-1', 'Spørsmålet fra kjøringen', 'Lise Dahl'),
        run('r-2', 'Et annet spørsmål', 'Ola Hansen'),
      ],
    });
    await table();
    const fb = await screen.findByRole('region', { name: 'Tilbakemeldinger fra brukerne' });
    await within(fb).findByText('«Gamle tall.»');
    return { fb, urls };
  };

  it(
    'shows the question and comment of every feedback item whatever the count',
    { timeout: 30000 },
    async () => {
      const { fb } = await openFeedback();
      expect(within(fb).getByText('Hvor mange tilsyn hadde vi i fjor?')).toBeTruthy();
      expect(within(fb).getByText('Hva sier evalueringene?')).toBeTruthy();
      expect(within(fb).getByText('Utdatert')).toBeTruthy();
      expect(within(fb).getByText('Anonymt. Navn fjernes fra teksten.')).toBeTruthy();
      expect(fb.textContent).not.toMatch(/for få|kl\. \d/);
    },
  );

  it('a feedback row gives no way to the run it came from', { timeout: 30000 }, async () => {
    const { fb, urls } = await openFeedback();
    const rows = within(fb).getAllByRole('listitem');
    for (const row of rows) expect(within(row).queryByRole('link')).toBeNull();
    expect(fb.textContent).not.toMatch(/r-1|Spørsmålet fra kjøringen/);
    expect(urls.filter((u) => u.includes('/tasks'))).toEqual(
      urls.filter((u) => u.includes('/tasks') && !u.includes('limit=500')),
    );
  });

  it('never shows who gave the feedback', { timeout: 30000 }, async () => {
    const { fb } = await openFeedback();
    expect(fb.textContent).not.toMatch(/Lise Dahl|Ola Hansen/);
  });

  it('lists question by question only the changed ones until Alle is chosen', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const heading = await screen.findByRole('heading', { name: 'Spørsmål for spørsmål' });
    const section = heading.closest('section') as HTMLElement;
    const cases = await within(section).findByRole('table', undefined, { timeout: 6000 });
    const changed = within(cases).getAllByRole('row').length;
    fireEvent.click(within(section).getByRole('radio', { name: /^Alle \d+$/ }));
    await waitFor(() => expect(within(cases).getAllByRole('row').length).toBeGreaterThan(changed));
  });

  it('names the requirements in the same words as the table and keeps mandatory ones locked', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const mandatory = (await screen.findByRole('checkbox', {
      name: /Andel bestått minst 80\s%/,
    })) as HTMLInputElement;
    expect(mandatory.checked).toBe(true);
    expect(mandatory.disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/andel-bestatt|judge\.criteria/);
  });
  it('says under a failed question why it failed', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const heading = await screen.findByRole('heading', { name: 'Spørsmål for spørsmål' });
    const section = heading.closest('section') as HTMLElement;
    const toggle = await within(section).findByRole(
      'button',
      { name: 'Hvilke funn gjelder klagebehandling i 2025?' },
      { timeout: 6000 },
    );
    expect(toggle.closest('th')?.textContent).toMatch(/Svarer uten kilde/);
  });

  it('a requirement shows its threshold and the value last measured on the testutgave', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const share = await screen.findByRole('checkbox', { name: /Andel bestått minst 80\s%/ });
    expect(share.closest('.v3-quality-gate')?.textContent).toMatch(/Testutgaven: 90\s%/);
    const refusal = screen.getByRole('checkbox', { name: /minst 90\s%/ });
    expect(refusal.closest('.v3-quality-gate')?.textContent).toMatch(
      /Testutgaven: 89\s% \(8 av 9\)/,
    );
  });

  it('shows the pass share per edition on the test set it was measured on, ending at I bruk', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    const t = await table();
    await waitFor(() => expect(cells(row(t, 'Andel bestått'))[0]).toBe('86 %'));
    expect(screen.getByText('Andel bestått per utgave på Evalueringer')).toBeTruthy();
    expect(screen.getByRole('img', { name: /utgave 7 86\s%$/ })).toBeTruthy();
  });

  it('lists every test set with its score and the edition it was measured on', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const section = (await screen.findByRole('heading', { name: 'Testsett' })).closest(
      'section',
    ) as HTMLElement;
    const sets = within(section).getAllByRole('button', { pressed: false });
    expect(sets.length).toBeGreaterThan(0);
    for (const set of sets) expect(set.textContent).toMatch(/\d+\s%.*\((utgave \d+|testutgave)\)/);
  });

  it('keeps the comparison of any two runs open and folds the automatic evaluations until asked', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await table();
    const runs = (await screen.findByRole('heading', { name: 'Kjøringer' })).closest(
      'section',
    ) as HTMLElement;
    expect(within(runs).getByRole('combobox', { name: 'A' })).toBeTruthy();
    expect(within(runs).getByRole('combobox', { name: 'B' })).toBeTruthy();
    const summary = within(runs).getByText('Automatiske vurderinger', { selector: 'summary' });
    const folded = summary.closest('details') as HTMLDetailsElement;
    expect(folded.open).toBe(false);
    fireEvent.click(summary);
    await waitFor(() => expect(folded.open).toBe(true));
    expect(within(folded).getByRole('heading', { name: 'Automatiske vurderinger' })).toBeTruthy();
  });

  it(
    'a running test set shows its progress and a way to cancel it',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/postsortering/quality', v3On);
      await table();
      expect(await screen.findByText(/^\d+ av \d+ saker ferdige$/)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Avbryt kjøringen' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Kjør/ })).toBeNull();
    },
  );
});

describe('quality gates in v3', () => {
  const gate = (spec: Record<string, unknown>) =>
    ({ id: 'g', scope: '999888777', version: 1, spec }) as unknown as ConfigEntry;
  const run = (metric: string, mean: number, ci: [number, number]) =>
    ({ metrics: { [metric]: { mean, ci, n: 20 } } }) as unknown as EvalRun;
  const compared = (draft: EvalRun, inUse: EvalRun): EditionComparison => ({
    testSet: 'ts',
    draft: { run: draft, values: {} },
    inUse: { run: inUse, values: {} },
    stale: false,
  });
  const noFall = (metric: string) => gate({ metric, kind: 'no-regression', maxRegression: 0.03 });

  it('lets a lower mean pass while the interval of the change still reaches the allowed fall', () => {
    const c = compared(run('refusal', 0.8, [0.7, 0.88]), run('refusal', 0.86, [0.8, 0.92]));
    expect(judgeGate(noFall('refusal'), c).state).toBe('passes');
  });

  it('stops only when the whole interval of the change falls more than allowed', () => {
    const c = compared(run('refusal', 0.6, [0.55, 0.65]), run('refusal', 0.9, [0.86, 0.94]));
    expect(judgeGate(noFall('refusal'), c).state).toBe('stops');
  });

  it('marks a failing gate scored by a judge as advisory, never as a blocker', () => {
    const c = compared(
      run('judge.criteria', 0.6, [0.55, 0.65]),
      run('judge.criteria', 0.9, [0.86, 0.94]),
    );
    expect(judgeGate(noFall('judge.criteria'), c).state).toBe('advisory');
  });

  it('marks a gate measured before the last change as such, not as «Ikke målt»', () => {
    const c = {
      ...compared(run('refusal', 0.9, [0.86, 0.94]), run('refusal', 0.9, [0.86, 0.94])),
      stale: true,
    };
    expect(judgeGate(noFall('refusal'), c).state).toBe('stale');
  });

  it('writes the threshold with the percent formatter of the language', () => {
    const at = gate({ metric: 'refusal', kind: 'threshold', threshold: 0.8 });
    const name = gateName(translator('en'), createFormat('en'), at);
    expect(name).toMatch(/ at least 80%$/);
  });
});

describe('starting a comparison', () => {
  it('advances to the started run even when the I bruk run fails to start, so a retry does not pay twice', async () => {
    const onStarted = vi.fn();
    const startRun = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('busy'));
    await expect(startEditions(['draft', 'published'], startRun, onStarted)).rejects.toThrow();
    expect(onStarted).toHaveBeenCalledTimes(1);
  });

  it('does not advance when no run started', async () => {
    const onStarted = vi.fn();
    await expect(
      startEditions(['draft'], vi.fn().mockRejectedValue(new Error('busy')), onStarted),
    ).rejects.toThrow();
    expect(onStarted).not.toHaveBeenCalled();
  });
});

describe('paid runs', () => {
  it('names the price on «Kjør» before any run starts', { timeout: 30000 }, async () => {
    const posted: string[] = [];
    await renderLive('#/services/rapportassistenten/quality', v3On, (url, method) => {
      if (/\/eval-runs$/.test(url) && method === 'POST') posted.push(url);
      return undefined;
    });
    const run = await screen.findByRole('button', { name: /^Kjør/ }, { timeout: 12000 });
    await waitFor(() => expect(run.textContent).toMatch(/^Kjør \(ca\. .*kr.*\)$/));
    expect(posted).toHaveLength(0);
  });
  it('offers no «Kjør» in the I bruk view', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/quality?edition=in-use', v3On);
    await table();
    expect(screen.queryByRole('button', { name: /^Kjør/ })).toBeNull();
  });

  it(
    '«Kjør» pressed again before the run shows starts no second run',
    { timeout: 30000 },
    async () => {
      const posted: string[] = [];
      await renderLive('#/services/rapportassistenten/quality', v3On, (url, method) => {
        if (/\/eval-runs$/.test(url) && method === 'POST') posted.push(url);
        if (/\/eval-runs$/.test(url) && method === 'GET' && posted.length)
          return new Promise<never>(() => undefined) as unknown as Response;
        return undefined;
      });
      const run = await screen.findByRole('button', { name: /^Kjør/ }, { timeout: 12000 });
      fireEvent.click(run);
      await waitFor(() => expect(posted.length).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 200));
      const once = posted.length;
      fireEvent.click(screen.getByRole('button', { name: /^Kjør/ }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(posted).toHaveLength(once);
      expect(once).toBeLessThanOrEqual(2);
    },
  );
});

describe('runs sent to Langfuse', () => {
  const connections = (url: string) =>
    /\/tracing\/connections$/.test(url)
      ? json({ data: [{ id: 'lokal', services: ['rapportassistenten'], residency: 'global' }] })
      : undefined;

  it(
    'a run from the new service page can be sent to Langfuse when the owner ticks it',
    { timeout: 30000 },
    async () => {
      const bodies: Record<string, unknown>[] = [];
      await renderLive('#/services/rapportassistenten/quality', v3On, (url, method, init) => {
        if (/\/eval-runs$/.test(url) && method === 'POST')
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (/\/eval-runs\/sending/.test(url))
          return json({ connection: { id: 'lokal', residency: 'global' }, judges: [] });
        return connections(url);
      });
      const send = await screen.findByRole(
        'checkbox',
        { name: 'Send kjøringen til Langfuse (lokal). Låste testtilfeller sendes aldri.' },
        { timeout: 12000 },
      );
      expect((send as HTMLInputElement).checked).toBe(false);
      fireEvent.click(send);
      fireEvent.click(screen.getByRole('button', { name: /^Kjør/ }));
      await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
      expect(bodies.every((b) => b.trace === true)).toBe(true);
    },
  );

  it('sends no run to Langfuse while the box is unticked', { timeout: 30000 }, async () => {
    const bodies: Record<string, unknown>[] = [];
    await renderLive('#/services/rapportassistenten/quality', v3On, (url, method, init) => {
      if (/\/eval-runs$/.test(url) && method === 'POST')
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return connections(url);
    });
    await screen.findByRole(
      'checkbox',
      { name: /Send kjøringen til Langfuse/ },
      { timeout: 12000 },
    );
    fireEvent.click(screen.getByRole('button', { name: /^Kjør/ }));
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    expect(bodies.some((b) => 'trace' in b)).toBe(false);
  });

  it(
    'the new service page says when judges differ and when a judge did not score',
    { timeout: 30000 },
    async () => {
      const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
      const posted: string[] = [];
      await renderLive('#/services/rapportassistenten/quality', v3On, (url, method, init) => {
        if (/\/eval-runs$/.test(url) && method === 'POST') posted.push(url);
        if (/\/eval-runs\/sending/.test(url))
          return json({
            connection: { id: 'lokal', residency: 'global' },
            judges: [{ id: 'lokal/tone', name: 'tone' }],
            refused: {
              reason: 'judges-differ',
              connection: 'lokal',
              notInUse: ['tone-eksperimenter'],
              unreadable: [],
            },
          });
        if (/\/services\/rapportassistenten\/eval-runs$/.test(url) && method === 'GET')
          return base(url, init)
            .then((r) => r.json() as Promise<{ data: EvalRun[] }>)
            .then(({ data }) =>
              json({
                data: data.map((r) => ({
                  ...r,
                  unsentJudges: [{ id: 'lokal/tone', name: 'tone' }],
                })),
              }),
            ) as unknown as Response;
        return connections(url);
      });
      expect(
        await screen.findByText(
          'Ikke sendt til Langfuse, så de automatiske vurderingene i Langfuse (tone) vurderte ikke denne kjøringen.',
          undefined,
          { timeout: 12000 },
        ),
      ).toBeTruthy();
      const send = await screen.findByRole('checkbox', { name: /Send kjøringen til Langfuse/ });
      fireEvent.click(send);
      expect(await screen.findByText(/^Kjøringen kan ikke starte\. Langfuse kjører/)).toBeTruthy();
      expect(screen.getByText('Fjern haken for å kjøre uten Langfuse.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /^Kjør/ }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(posted).toHaveLength(0);
    },
  );
});

describe('numbers that agree with each other', () => {
  const t = translator('nb');
  const f = createFormat('nb');

  it('computes the change from the rounded numbers it shows', () => {
    expect(changeOf(t, f, 'passed', 0.857, 0.904)?.text).toBe('4 poeng');
    expect(changeOf(t, f, 'time', 8.6, 9.4)?.text).toBe('Uendret');
  });

  it('compares the draft run measured on the current testutgave before a newer-looking older one', () => {
    const done = (id: string, endedAt: string, draftRevision: number) =>
      ({
        id,
        status: 'completed',
        version: 'draft',
        draftRevision,
        score: 0.9,
        startedAt: endedAt,
        endedAt,
      }) as unknown as EvalRun;
    const c = compareEditions(
      [done('old', '2026-12-02T11:40:00Z', 3), done('new', '2026-12-02T11:30:00Z', 5)],
      undefined,
      5,
    );
    expect(c.draft?.run.id).toBe('new');
    expect(c.stale).toBe(false);
  });
});
