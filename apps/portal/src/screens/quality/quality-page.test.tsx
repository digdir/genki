// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import type { Improvement } from '../../api/quality';
import { mockAnsattporten } from '../../auth';
import { mockFetch, type MockExtras } from '../../mock';
import type { QualityMockOptions } from '../../mock/quality';
import { exampleQualityRunsFor, exampleRunningRunFor } from '../../mock/quality-example';
import { kari } from '../../test-utils';
import type { FeedbackItem, Organisation } from '../../types';
import { feedbackRowsToReserve } from './QualityPage';

const base = '#/services/rapportassistenten/quality';
const now = new Date('2026-11-17T12:00:00Z');

interface Call {
  method: string;
  path: string;
  body: unknown;
  reason: string | null;
}

const open = async (
  address = '',
  quality: QualityMockOptions = {},
  extras: Omit<MockExtras, 'features'> = {},
  respond: (path: string) => Response | undefined = () => undefined,
  organisations = kari.organisations,
  languages?: string[],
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
    return respond(url.replace(/^\/api/, '')) ?? inner(input, init);
  };
  const auth = mockAnsattporten({ ...kari, organisations });
  await auth.login();
  window.location.hash = `${base}${address}`;
  render(<App auth={auth} fetch={fetch} live {...(languages ? { languages } : {})} />);
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return { calls, writes, fetch };
};

const ready: Improvement & { service: string } = {
  id: 'imp-1',
  service: 'rapportassistenten',
  status: 'ready',
  change: { path: 'spec.instructions', before: 'Svar kort.', after: 'Svar kort med kilder.' },
  reasons: ['Tre tilbakemeldinger sier at kildene mangler.'],
  createdAt: '2026-11-16T09:00:00Z',
};

const reader: Organisation[] = [
  { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services', 'view-usage'] },
];

const section = async (name: string) =>
  (await screen.findAllByRole('region', { name }))[0] as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const example: QualityMockOptions = { example: true };

const runningRuns = (startedBy?: string) => {
  const running = exampleRunningRunFor('rapportassistenten', now);
  if (startedBy) {
    delete running.startedByYou;
    running.startedByName = startedBy;
  }
  return [running, ...exampleQualityRunsFor('rapportassistenten', 7, 2, now)];
};

const rowOf = (within_: HTMLElement, text: string) =>
  within(within_).getByText(text).closest('li, tr') as HTMLElement;

const needsManage = 'Du trenger rettigheten «Administrere tjenester».';

const useServices: Organisation[] = [
  { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services'] },
];

describe('testing the draft again', () => {
  it('says which right is missing instead of offering a run to a reader', async () => {
    const { writes } = await open('', example, {}, undefined, reader);
    expect(await screen.findByText(needsManage)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Test utkastet på nytt' })).toBeNull();
    expect(writes()).toEqual([]);
  });
});

describe('a test run that is going', () => {
  it('hides cancel from someone who did not start the run and cannot manage services', async () => {
    await open(
      '',
      {
        runs: runningRuns('Ola Nordmann'),
        example: true,
      },
      {},
      undefined,
      useServices,
    );
    expect(await screen.findByText(needsManage)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Avbryt kjøringen' })).toBeNull();
  });

  it('shows the one who started a run, without the right to manage services, which right the page needs instead of the run', async () => {
    await open('', { runs: runningRuns(), example: true }, {}, undefined, useServices);
    expect(await screen.findByText(needsManage)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Tester utkastet' })).toBeNull();
  });
});

describe('judges and quality in use', () => {
  it('names each judge with what it checks, the cases it scored and the share passed, a Langfuse judge as a mean with its catalogue model name', async () => {
    await open('', example);
    const judges = await section('Automatiske vurderinger');
    const criteria = rowOf(judges, 'Kriterier');
    expect(
      await within(criteria).findByText('genki, kriterier@2 med GPT-4.1. 31 saker'),
    ).toBeTruthy();
    expect(
      within(rowOf(judges, 'Eksakt tekst')).getByText('Sammenligner med fasiten. 2 saker'),
    ).toBeTruthy();
    expect(within(rowOf(judges, 'Avslag')).getByText(/^89\s%$/)).toBeTruthy();
    const faithful = rowOf(judges, 'Faktatroskap');
    expect(within(faithful).getByText('snitt 0,91')).toBeTruthy();
    expect(
      within(faithful).getByText('Langfuse, faktatroskap@4 med GPT-4.1 mini. Alle saker'),
    ).toBeTruthy();
  });
});

describe('Forslag til forbedringer behind the forslag link', () => {
  it('lists the proposals the forslag link counts on the page it opens', async () => {
    await open('?view=feedback', example);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Forslag til testtilfeller' }),
    ).toBeTruthy();
  });
});

describe('feedback from users', () => {
  const feedback: FeedbackItem[] = [
    {
      question: 'Hvilke kommuner i Vestland fikk pålegg i 2025?',
      rating: 'down',
      comment: 'Manglet Askøy.',
      at: '2026-11-16',
    },
    { rating: 'up', at: '2026-11-15' },
    { rating: 'up', comment: 'Fint med lenke.', at: '2026-11-01' },
    { rating: 'down', comment: 'Gammelt.', at: '2026-10-01' },
  ];
  it('counts thumbs up and down from the last 30 days only', async () => {
    await open('', {}, { feedback });
    const fb = await section('Tilbakemeldinger fra brukerne');
    expect(await within(fb).findByText('Siste 30 dager: 2 tommel opp, 1 tommel ned.')).toBeTruthy();
    expect(within(fb).queryByText('«Gammelt.»')).toBeNull();
  });

  it('shows what was asked and the comment, with no link to a run', async () => {
    await open('', {}, { feedback });
    const fb = await section('Tilbakemeldinger fra brukerne');
    expect(
      await within(fb).findByText('Hvilke kommuner i Vestland fikk pålegg i 2025?'),
    ).toBeTruthy();
    expect(within(fb).getByText('«Manglet Askøy.»')).toBeTruthy();
    expect(within(fb).queryAllByRole('link', { name: 'Åpne kjøringen' })).toHaveLength(0);
    expect(fb.querySelector('a[href^="#/log/"]')).toBeNull();
  });

  it('filters the feedback to thumbs up, thumbs down or those with a comment', async () => {
    await open('', {}, { feedback });
    const fb = await section('Tilbakemeldinger fra brukerne');
    await within(fb).findByText('«Manglet Askøy.»');
    fireEvent.click(within(fb).getByRole('radio', { name: 'Tommel opp' }));
    expect(within(fb).queryByText('«Manglet Askøy.»')).toBeNull();
    expect(within(fb).getByText('«Fint med lenke.»')).toBeTruthy();
    fireEvent.click(within(fb).getByRole('radio', { name: 'Tommel ned' }));
    expect(within(fb).queryByText('«Fint med lenke.»')).toBeNull();
    expect(within(fb).getByText('«Manglet Askøy.»')).toBeTruthy();
    fireEvent.click(within(fb).getByRole('radio', { name: 'Med kommentar' }));
    expect(within(fb).getByText('«Fint med lenke.»')).toBeTruthy();
  });

  it('says the feedback could not be loaded, keeps the rest of the page and loads it again', async () => {
    let failing = true;
    await open('', {}, { feedback }, (path) =>
      failing && /\/feedback\?service=/.test(path)
        ? Response.json({ title: 'Feil' }, { status: 500 })
        : undefined,
    );
    const fb = await section('Tilbakemeldinger fra brukerne');
    const alert = await within(fb).findByRole('alert');
    expect(within(alert).getByText('Vi fikk ikke hentet tilbakemeldingene')).toBeTruthy();
    expect(within(alert).getByText('Resten av siden er oppdatert.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Testsett' })).toBeTruthy();
    failing = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Prøv igjen' }));
    expect(await within(fb).findByText('Siste 30 dager: 2 tommel opp, 1 tommel ned.')).toBeTruthy();
  });

  it('reserves as many feedback rows as the last visit listed, so the sections below stay put', async () => {
    sessionStorage.clear();
    const many: FeedbackItem[] = Array.from({ length: 7 }, () => ({
      rating: 'up',
      at: '2026-11-16',
    }));
    await open('', {}, { feedback: many });
    const fb = await section('Tilbakemeldinger fra brukerne');
    await within(fb).findByText('Siste 30 dager: 7 tommel opp, 0 tommel ned.');

    await waitFor(() => expect(feedbackRowsToReserve('999888777', 'rapportassistenten')).toBe(7));
    expect(feedbackRowsToReserve('999888777', 'en-annen-tjeneste')).toBe(4);
  });

  it('says plainly that no feedback has come in when there is none', async () => {
    await open('', {}, { feedback: [] });
    const fb = await section('Tilbakemeldinger fra brukerne');
    expect(
      await within(fb).findByText('Ingen tilbakemeldinger har kommet inn de siste 30 dagene.'),
    ).toBeTruthy();
  });
});

describe('use of the service', () => {
  it('is left out for someone without the right to see usage', async () => {
    await open('', {}, {}, undefined, [
      { orgNumber: '999888777', name: 'Testetaten', actions: ['manage-services'] },
    ]);
    await section('Testsett');
    expect(screen.queryByRole('heading', { level: 2, name: 'Bruk av tjenesten' })).toBeNull();
  });
});

describe('improvement proposals', () => {
  it('shows a reader without the right to manage services neither the proposals nor a way to approve them', async () => {
    await open('?view=feedback', { improvements: [ready] }, {}, undefined, reader);
    expect(await screen.findByText(needsManage)).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Forslag fra/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Godkjenn' })).toBeNull();
  });
});
