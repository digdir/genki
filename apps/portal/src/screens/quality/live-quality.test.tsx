// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { latestRunFact, type EvalRun } from '../../api/quality';
import { mockAnsattporten } from '../../auth';
import { mockFetch, type MockExtras } from '../../mock';
import type { QualityMockOptions } from '../../mock/quality';
import { kari } from '../../test-utils';

interface Call {
  method: string;
  path: string;
  body: unknown;
  reason: string | null;
}

const base = '#/services/rapportassistenten/quality';

// A test can make the case list answer slowly, so the screen shows it loading as a slow API would.
let slowCases = false;

const editor = '?view=testsets';

const openLive = async (
  tab = editor,
  quality: QualityMockOptions = {},
  extras: Omit<MockExtras, 'features'> = {},
  respond: (path: string) => Response | undefined = () => undefined,
) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    ...extras,
    features: { quality },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const reason = new Headers(init?.headers).get('change-reason');
    calls.push({
      method: init?.method ?? 'GET',
      path: url.replace(/^\/api/, ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      reason: reason === null ? null : decodeURIComponent(reason),
    });
    if (slowCases && (init?.method ?? 'GET') === 'GET' && /\/cases(\?|$)/.test(url))
      await new Promise((done) => setTimeout(done, 30));
    return respond(url.replace(/^\/api/, '')) ?? inner(input, init);
  };
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `${base}${tab}`;
  render(<App auth={auth} fetch={fetch} live />);
  await screen.findByRole('tab', { name: 'Kvalitet', selected: true });
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { calls, writes, fetch };
};

beforeEach(() => {
  slowCases = false;
  window.location.hash = '';
});
afterEach(cleanup);

describe('live candidates', () => {
  it('rejects a candidate', async () => {
    const { writes } = await openLive();
    const section = await screen.findByRole('region', { name: 'Forslag til testtilfeller' });
    await within(section).findByText('Hva var ventetiden på telefon i fjor?');
    fireEvent.click(within(section).getByRole('button', { name: 'Avvis' }));
    expect(await within(section).findByText('Ingen forslag venter.')).toBeTruthy();
    expect(writes().at(-1)).toMatchObject({
      path: '/tenants/999888777/testcase-candidates/fb-1a2b3c4d/review',
      body: { decision: 'reject' },
    });
  });
});

describe('latestRunFact', () => {
  const run = (over: Partial<EvalRun>): EvalRun => ({
    id: 'r',
    status: 'completed',
    testSet: 's',
    version: 'draft',
    startedAt: '2026-10-01T10:00:00Z',
    passed: 7,
    total: 10,
    ...over,
  });

  it('says Ikke kjørt without a finished run and uses the newest finished run otherwise', () => {
    expect(latestRunFact([])).toBe('Ikke kjørt');
    expect(latestRunFact([run({ status: 'running', passed: null, total: null })])).toBe(
      'Ikke kjørt',
    );
    expect(
      latestRunFact([
        run({}),
        run({ id: 'n', startedAt: '2026-10-02T10:00:00Z', passed: 9, total: 10 }),
      ]),
    ).toBe('9 av 10 (90 %)');
  });
});
