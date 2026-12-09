// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { mockFetch } from '../mock';
import { changeHref } from '../screens/service-v3/ServiceV3Page';
import { setupAreaOf } from '../screens/service-v3/tabs';
import { setupAreas, type DraftChange } from '../screens/services/setup-diff';
import { kari } from '../test-utils';

afterEach(cleanup);

const service = 'rapportassistenten';

const go = async (hash: string) => {
  await act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
};

const placeShown = (hash: string) => {
  const [, , , tab, detail] = hash.replace(/^#/, '').split('?')[0]?.split('/') ?? [];
  if (tab === 'setup') {
    const area = setupAreaOf(detail);
    return document.getElementById(`omrade-${area ?? ''}`) !== null;
  }
  if (tab === 'advanced')
    return (
      document.querySelector(`.v3-adv-menu a[aria-current="page"][href*="/advanced/${detail}"]`) !==
        null && (document.querySelector('.v3-adv-content')?.textContent ?? '').trim().length > 0
    );
  return false;
};

it('every setting group of the old service page has a place on the new service page', async () => {
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${service}`;
  render(
    <App
      auth={auth}
      fetch={mockFetch(undefined, undefined, undefined, undefined, {
        example: true,
        features: { flags: { tenant: { serviceV4: true } } },
      })}
      live
    />,
  );
  await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' }, { timeout: 15_000 });
  const missing: string[] = [];
  for (const area of setupAreas) {
    const href = changeHref(service, { area, topic: 'other', kind: 'changed' });
    await go(href);
    if (!placeShown(href)) missing.push(`${area} -> ${href}`);
  }
  expect(missing).toEqual([]);
}, 60_000);

const movedFromOppsett: {
  topic: DraftChange['topic'];
  area: DraftChange['area'];
  shows: RegExp;
}[] = [
  { area: 'sources', topic: 'memory', shows: /Husk brukeren/ },
  { area: 'purpose', topic: 'audience', shows: /Hvem er tjenesten for/ },
  { area: 'risk', topic: 'riskClass', shows: /Begrenset risiko|Minimal risiko|Høy risiko/ },
  { area: 'model', topic: 'fallback', shows: /Reservemodell/ },
  { area: 'input', topic: 'input', shows: /Spørsmål/ },
  { area: 'result', topic: 'output', shows: /Svar/ },
];

it('every setting that left Oppsett has a page that shows it', async () => {
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${service}`;
  render(
    <App
      auth={auth}
      fetch={mockFetch(undefined, undefined, undefined, undefined, {
        example: true,
        features: { flags: { tenant: { serviceV4: true } } },
      })}
      live
    />,
  );
  await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' }, { timeout: 15_000 });
  const missing: string[] = [];
  for (const { area, topic, shows } of movedFromOppsett) {
    const href = changeHref(service, { area, topic, kind: 'changed' });
    await go(href);
    if (!shows.test(document.querySelector('main')?.textContent ?? ''))
      missing.push(`${topic} -> ${href}`);
  }
  expect(missing).toEqual([]);
}, 60_000);
