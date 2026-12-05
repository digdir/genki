// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceSpec } from '../../data/service-definition';
import { renderLive } from '../../test-utils';
import { nothingReaches } from './OverviewV3';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const noRuns = (url: string) => (url.includes('/eval-runs') ? json({ data: [] }) : undefined);

const measuredRun = (url: string) =>
  url.includes('/eval-runs')
    ? json({
        data: [
          {
            id: 'run-1',
            status: 'completed',
            testSet: 'set-1',
            version: 'draft',
            startedAt: '2026-11-28T09:00:00Z',
            endedAt: '2026-11-28T09:05:00Z',
            score: 0.9,
            total: 8,
            metrics: { 'citations-grounded': { mean: 0.83, ci: [0.7, 0.9], n: 8 } },
          },
        ],
      })
    : undefined;

const bothRuns = (url: string) =>
  url.includes('/eval-runs')
    ? json({
        data: [
          {
            id: 'run-1',
            status: 'completed',
            testSet: 'set-1',
            version: 'draft',
            startedAt: '2026-11-28T09:00:00Z',
            endedAt: '2026-11-28T09:05:00Z',
            score: 0.9,
            total: 8,
          },
          {
            id: 'run-0',
            status: 'completed',
            testSet: 'set-1',
            version: 7,
            startedAt: '2026-11-27T09:00:00Z',
            endedAt: '2026-11-27T09:05:00Z',
            score: 0.86,
            total: 8,
          },
        ],
      })
    : undefined;

const taskCounts = (counts: { all: number; failed: number }) => (url: string) =>
  url.includes('/tasks?') && url.includes('limit=1&')
    ? json({ data: [], total: url.includes('status=failed') ? counts.failed : counts.all })
    : undefined;

const modelRefused = (url: string) =>
  url.includes('/playground/options')
    ? json({
        services: [],
        models: [{ id: 'borealis-27b', status: 'not_allowed' }],
        datasets: [],
        skills: [],
        blocks: [],
        testSets: [],
        quota: { usedPercent: 0 },
      })
    : undefined;

const overview = () => screen.findByRole('region', { name: 'Oversikt' });

const tile = async (label: string) => {
  const region = await screen.findByRole('region', { name: 'Slik går det' });
  const link = within(region)
    .getAllByRole('link')
    .find((a) => a.querySelector('.v3-overview-tile-label')?.textContent === label);
  if (!link) throw new Error(`no tile ${label}`);
  return link;
};

const settledValue = async (label: string) => {
  let value = '';
  await waitFor(async () => {
    value = (await tile(label)).querySelector('.v3-overview-tile-value')?.textContent ?? '';
    expect(value).not.toBe('');
  });
  return value;
};

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Oversikt on the v3 service page', () => {
  it('Oversikt lists what needs the owner only when something does, each with its action', async () => {
    await renderLive('#/services/rapportassistenten', v3On, (url) => noRuns(url));
    await overview();
    await tile('Svar');
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Dette bør dere se på' })).toBeNull(),
    );
    cleanup();

    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      (url) => noRuns(url) ?? modelRefused(url),
    );
    const needs = await screen.findByRole('region', { name: 'Dette bør dere se på' });
    expect(within(needs).getByText(/er ikke tillatt$/)).toBeTruthy();
    expect(within(needs).getByRole('link', { name: 'Bytt modell' }).getAttribute('href')).toBe(
      '#/services/rapportassistenten/setup/model',
    );
  });

  it('more than 5 % failed answers is said once, in the attention box with «Åpne Logg», and «Ser bra ut» only when the box is empty', async () => {
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      (url) => noRuns(url) ?? taskCounts({ all: 100, failed: 8 })(url),
    );
    const needs = await screen.findByRole('region', { name: 'Dette bør dere se på' });
    await tile('Svar');
    expect(screen.getAllByText(/av svarene feilet/)).toHaveLength(1);
    expect(screen.queryByText('Ser bra ut')).toBeNull();
    expect(screen.queryByText('Bør sjekkes')).toBeNull();
    expect(within(needs).getByText('8 % av svarene feilet')).toBeTruthy();
    expect(within(needs).getByRole('link', { name: 'Åpne Logg' }).getAttribute('href')).toBe(
      '#/services/rapportassistenten/log',
    );
    cleanup();

    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      (url) => noRuns(url) ?? taskCounts({ all: 100, failed: 4 })(url),
    );
    expect(await screen.findByText('Ser bra ut')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Dette bør dere se på' })).toBeNull();
  });

  it('Oversikt counts the same answers as Logg for the period', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    const answers = Number((await settledValue('Svar')).replace(/\s/g, ''));
    expect(screen.getByText('Svar brukerne har fått')).toBeTruthy();
    fireEvent.click(await screen.findByRole('tab', { name: 'Logg' }));
    const meta = await screen.findByText(/^\d+ svar siste 7 dager/);
    expect(Number(/^(\d+)/.exec(meta.textContent ?? '')?.[1])).toBe(answers);
  });

  it('quality on Oversikt names the edition it rests on, and the testutgave when it differs', async () => {
    await renderLive('#/services/rapportassistenten', v3On, (url) => measuredRun(url));
    const measured = await tile('Kvalitet');
    await waitFor(() =>
      expect(measured.textContent?.replace(/\s/g, ' ')).toBe(
        'Kvalitet90 %Målt på testutgaven · 8 testspørsmål · 28. nov',
      ),
    );
    cleanup();

    await renderLive('#/services/rapportassistenten', v3On, (url) => bothRuns(url));
    const both = await tile('Kvalitet');
    await waitFor(() =>
      expect(both.textContent?.replace(/\s/g, ' ')).toBe(
        'Kvalitet86 %Målt på I bruk · 8 testspørsmål · 27. novTestutgave: 90 %',
      ),
    );
    cleanup();

    await renderLive('#/services/rapportassistenten', v3On, (url) => noRuns(url));
    expect(await settledValue('Kvalitet')).toBe('Ikke målt');
  });

  it('the Kvalitet tile shows the same I bruk figure as the table on Kvalitet', async () => {
    await renderLive('#/services/rapportassistenten', {
      features: { ...v3On.features, quality: { example: true } },
    });
    const quality = await tile('Kvalitet');
    await waitFor(() => expect(quality.textContent).toMatch(/Målt på I bruk/), { timeout: 12000 });
    const shown = quality.querySelector('.v3-overview-tile-value')?.textContent ?? '';
    fireEvent.click(await screen.findByRole('tab', { name: 'Kvalitet' }));
    const inUse = await screen.findByRole('columnheader', { name: 'I bruk' }, { timeout: 12000 });
    const table = inUse.closest('table') as HTMLTableElement;
    const column = [...(inUse.parentElement?.children ?? [])].indexOf(inUse);
    const first = table.tBodies[0]?.rows[0]?.cells[column]?.textContent ?? '';
    expect(first.replace(/\s/g, ' ')).toBe(shown.replace(/\s/g, ' '));
  });

  it(
    'unmeasured changes to the answers are one line in the box, not the gate changes, and the Kvalitet tile only says «målt før endringene»',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten',
        { features: { ...v3On.features, quality: { example: true } } },
        (url) => bothRuns(url),
      );
      const line = await screen.findByText(
        'Testutgaven har 1 endring som ikke er målt',
        undefined,
        { timeout: 12000 },
      );
      expect(line.closest('section')?.getAttribute('aria-labelledby')).toBe('v3-overview-needs');
      expect(line.closest('li')?.querySelector('a')?.textContent).toBe('Kjør testspørsmålene');
      const quality = await tile('Kvalitet');
      await waitFor(() =>
        expect(quality.textContent?.replace(/\s/g, ' ')).toContain(
          'Testutgave: 90 %, målt før endringene',
        ),
      );
      expect(screen.getAllByText(/ikke er målt|endret etter/)).toHaveLength(1);
    },
  );

  it('the services list and Oversikt say where the service starts from with the same list', async () => {
    await renderLive('#/services', v3On);
    const link = await screen.findByRole('link', { name: 'Rapportassistenten' });
    const row = link.closest('li') as HTMLElement;
    const listed = [
      ...(within(row).getByText('Startes fra').nextElementSibling?.children ?? []),
    ].map((tag) => tag.textContent);
    expect(listed).toContain('Andre systemer (API)');
    fireEvent.click(link);
    const about = await screen.findByRole('region', { name: 'Om tjenesten' });
    const starts = await within(about).findByText('Startes fra');
    expect(starts.nextElementSibling?.textContent).toBe(listed.join(', '));
  });

  it('Om tjenesten says where data may be processed in the words Avansert uses', async () => {
    await renderLive('#/services', v3On);
    fireEvent.click(await screen.findByRole('link', { name: 'Rapportassistenten' }));
    const about = await screen.findByRole('region', { name: 'Om tjenesten' });
    const where = await within(about).findByText('Hvor data kan behandles');
    expect(where.nextElementSibling?.textContent).toBe('Norge');
  });

  it('the services list counts the same answers as Oversikt, in «svar siste 7 dager»', async () => {
    await renderLive('#/services', v3On);
    const link = await screen.findByRole('link', { name: 'Rapportassistenten' });
    const row = link.closest('li') as HTMLElement;
    const listed = row.querySelector('.services-usage')?.textContent ?? '';
    expect(row.textContent).toMatch(/svar siste 7 dager/);
    fireEvent.click(link);
    expect(await settledValue('Svar')).toBe(listed);
  });

  it('cost per answer is the period cost divided by the answers in the Svar tile', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    const answers = Number((await settledValue('Svar')).replace(/\s/g, ''));
    const cost = await tile('Kostnad');
    await waitFor(() => expect(cost.textContent).toMatch(/per svar/));
    const kr = (text: string) => Number(text.replace(/[^\d,]/g, '').replace(',', '.'));
    const total = kr(cost.querySelector('.v3-overview-tile-value')?.textContent ?? '');
    const per = kr(cost.querySelector('.v3-overview-tile-sub')?.textContent ?? '');
    expect(cost.textContent).not.toMatch(/ca\./);
    expect(per).toBeCloseTo(total / answers, 2);
  });

  it('the Feilet tile says how many of the answers failed', async () => {
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      (url) => noRuns(url) ?? taskCounts({ all: 100, failed: 8 })(url),
    );
    const failed = await tile('Feilet');
    await waitFor(() =>
      expect(failed.textContent?.replace(/\s/g, ' ')).toContain('8 % av 100 svar'),
    );
  });

  it('Oversikt drops the Tilbakemeldinger tile when the period has none', async () => {
    await renderLive('#/services/rapportassistenten', v3On, (url) =>
      url.includes('/feedback?') ? json({ data: [] }) : undefined,
    );
    const quality = await tile('Kvalitet');
    await waitFor(() => expect(quality.getAttribute('data-wide')).toBe('full'));
    expect(() =>
      within(screen.getByRole('region', { name: 'Slik går det' })).getByText('Tilbakemeldinger'),
    ).toThrow();
  });

  it('Oversikt shows no tile without a number', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    await tile('Svar');
    expect(screen.queryByText('Dekker ikke')).toBeNull();
  });

  it('the header does not repeat Oversikt’s numbers', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    const answers = await settledValue('Svar');
    const head = (document.querySelector('.v3-head') as HTMLElement).cloneNode(true) as HTMLElement;
    head.querySelector('.v3-edition-fact')?.remove();
    expect(head.textContent).not.toMatch(/svar/i);
    expect(head.textContent).not.toContain(answers);
  });

  it('Hvem bruker den gives a frontend’s share of the same answers the Svar tile counts', async () => {
    await renderLive('#/services/rapportassistenten', v3On, (url) =>
      url.includes('/tasks?') && url.includes('limit=1&')
        ? json({
            data: [],
            total: url.includes('frontend=')
              ? url.includes('from=')
                ? 25
                : 300
              : url.includes('actor=') || url.includes('status=') || url.includes('origin=')
                ? 0
                : url.includes('from=')
                  ? 100
                  : 400,
          })
        : undefined,
    );
    expect(await settledValue('Svar')).toBe('100');
    const who = await screen.findByRole('region', { name: 'Hvem bruker den' });
    await waitFor(() =>
      expect(who.textContent?.replace(/\s/g, ' ')).toContain(
        'Egen løsning · 25 % av svarene i perioden',
      ),
    );
  });

  it('the Kostnad forecast names the month and runs the month so far on to its last day', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-18T12:00:00Z') });
    await renderLive('#/services/rapportassistenten', v3On);
    const cost = await tile('Kostnad');
    const year = 2026;
    const months = Array.from({ length: 12 }, (_, m) =>
      new Intl.DateTimeFormat('nb-NO', { month: 'long', timeZone: 'Europe/Oslo' })
        .format(new Date(Date.UTC(year, m, 15)))
        .replace(/^./, (c) => c.toUpperCase()),
    );
    let line = '';
    await waitFor(() => {
      line =
        [...cost.querySelectorAll('.v3-overview-tile-sub')]
          .map((el) => el.textContent ?? '')
          .find((text) => / så langt: .* · prognose /.test(text)) ?? '';
      expect(line).not.toBe('');
    });
    const month = months.indexOf(line.split(' så langt')[0] ?? '');
    expect(month).toBeGreaterThanOrEqual(0);
    const kr = (text: string) => Number(text.replace(/[^\d,]/g, '').replace(',', '.'));
    const [spent = 0, forecast = 0] = line.split('·').map(kr);
    const length = new Date(year, month + 1, 0).getDate();
    const day = (spent * length) / forecast;
    expect(day).toBeGreaterThanOrEqual(1);
    expect(day).toBeLessThanOrEqual(length);
    expect(Math.abs(day - Math.round(day))).toBeLessThan(0.1);
  });

  it('the Kvalitet tile compares I bruk with the version before only on the same test set', async () => {
    const withEarlier = (testSet: string) => (url: string) =>
      url.includes('/eval-runs')
        ? json({
            data: [
              {
                id: 'run-0',
                status: 'completed',
                testSet: 'set-1',
                version: 7,
                startedAt: '2026-11-27T09:00:00Z',
                endedAt: '2026-11-27T09:05:00Z',
                score: 0.86,
                total: 8,
              },
              {
                id: 'run-a',
                status: 'completed',
                testSet,
                version: 6,
                startedAt: '2026-11-20T09:00:00Z',
                endedAt: '2026-11-20T09:05:00Z',
                score: 0.81,
                total: 8,
              },
            ],
          })
        : undefined;
    await renderLive('#/services/rapportassistenten', v3On, withEarlier('set-1'));
    const quality = await tile('Kvalitet');
    await waitFor(() =>
      expect(quality.textContent?.replace(/\s/g, ' ')).toContain('Opp fra 81 % i versjon 6'),
    );
    cleanup();

    await renderLive('#/services/rapportassistenten', v3On, withEarlier('set-2'));
    const other = await tile('Kvalitet');
    await waitFor(() => expect(other.textContent).toMatch(/Målt på I bruk/));
    expect(other.textContent).not.toMatch(/fra \d+ % i versjon/);
  });

  it('says when the service has no test questions yet, with a link to Kvalitet', async () => {
    const noSets = (url: string) => (url.endsWith('/test-sets') ? json({ data: [] }) : undefined);
    await renderLive('#/services/rapportassistenten', v3On, (url) => noRuns(url) ?? noSets(url));
    const needs = await screen.findByRole('region', { name: 'Dette bør dere se på' });
    const line = await within(needs).findByText(
      'Ingen testspørsmål ennå, så kvaliteten kan ikke måles',
    );
    expect(line.closest('li')?.querySelector('a')?.getAttribute('href')).toBe(
      '#/services/rapportassistenten/quality',
    );
  });

  it('counts a service as unreached only with no channel, app or key', () => {
    const none = { exposure: {}, triggers: [] } as unknown as ServiceSpec;
    const api = { exposure: { rest: true }, triggers: [] } as unknown as ServiceSpec;
    expect(nothingReaches(none, 0, 0)).toBe(true);
    expect(nothingReaches(none, 1, 0)).toBe(false);
    expect(nothingReaches(none, 0, 1)).toBe(false);
    expect(nothingReaches(api, 0, 0)).toBe(false);
  });

  it('an API key unused for 60 days or more is one line in the box, with the keys behind it', async () => {
    const unusedFor = (days: number) => (url: string) =>
      url.includes('/api-keys')
        ? json({
            keys: [
              {
                id: 'k1',
                name: 'Gammel',
                client: null,
                revokedAt: null,
                createdAt: '2025-01-01T00:00:00Z',
                lastUsedAt: new Date(Date.now() - days * 86_400_000).toISOString(),
              },
            ],
          })
        : undefined;
    await renderLive('#/services/rapportassistenten', v3On, unusedFor(59));
    await tile('Svar');
    await screen.findByRole('region', { name: 'Hvem bruker den' });
    await waitFor(() => expect(screen.getByText(/Gammel/)).toBeTruthy());
    expect(screen.queryByText(/^Nøkkelen «Gammel»/)).toBeNull();
    cleanup();

    await renderLive('#/services/rapportassistenten', v3On, unusedFor(78));
    const needs = await screen.findByRole('region', { name: 'Dette bør dere se på' });
    const line = await within(needs).findByText('Nøkkelen «Gammel» er ikke brukt på 78 dager');
    expect(line.closest('li')?.querySelector('a')?.getAttribute('href')).toBe(
      '#/services/rapportassistenten/advanced/channels',
    );
  });
});

describe('Oversikt with serviceV4 on', { timeout: 20_000 }, () => {
  const v4On = { features: { flags: { tenant: { serviceV4: true as const } } } };

  it('the side shows who uses it as counts and the last publish as one line', async () => {
    await renderLive('#/services/rapportassistenten', v4On);
    const who = await screen.findByRole('region', { name: 'Hvem bruker den' });
    await waitFor(() =>
      expect(
        within(who)
          .getAllByRole('link')
          .map((a) => a.textContent),
      ).toEqual(['Bare 3 utvalgte personer', '1 egen løsning', 'Ingen API-nøkler']),
    );
    expect(within(who).getAllByRole('link')[0]?.getAttribute('href')).toBe(
      '#/access/services?open=rapportassistenten',
    );
    expect(who.textContent).not.toMatch(/%|Åpne/);
    const last = await screen.findByRole('region', { name: 'Sist publisert' });
    const line = await within(last).findByRole('link');
    expect(line.textContent).toMatch(/^Versjon 7 · [^·]+ · [^·]+$/);
    expect(line.getAttribute('href')).toBe('#/services/rapportassistenten/log/changes');
    expect(screen.queryByRole('region', { name: 'Siste publiseringer' })).toBeNull();
  });
});
