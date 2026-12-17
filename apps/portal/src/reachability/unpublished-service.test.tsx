// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { v3AdvancedItems } from '../screens/service-v3/tabs';
import { tryKey, tryStore } from '../screens/service-v3/try-store';
import { crawl } from './crawl.test-utils';

const id = 'aldri-publisert';

const seedUnpublished = async (fetch: typeof globalThis.fetch) => {
  const template = (
    (await (await fetch('/api/tenants/999888777/definitions/template?kind=Service')).json()) as {
      definition: { spec: Record<string, unknown> };
    }
  ).definition;
  await fetch(`/api/tenants/999888777/services/${id}/draft`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'change-reason': encodeURIComponent('Ny tjeneste'),
    },
    body: JSON.stringify({
      definition: { ...template, metadata: { tenant: '999888777', id, name: 'Aldri publisert' } },
      files: {},
      revision: 0,
    }),
  });
  // Tried once, so the next step is Gå til publisering and the crawl can reach it.
  tryStore.add(tryKey('999888777', id), {
    id: 'svar-1',
    question: 'Hva kan du hjelpe med?',
    at: 1,
    primary: 'test',
    sides: { test: { edition: 'test', status: 'done', text: 'Svar', steps: [], model: 'm' } },
  });
};

it('every link on an unpublished service page leads to a page of its own, never to Oversikt, Kvalitet or Logg', async () => {
  const { reached, unknown, broken } = await crawl('katalogOn', {
    hash: `#/services/${id}/setup`,
    seed: seedUnpublished,
    within: (hash) => hash.startsWith(`#/services/${id}`),
  });
  expect([...unknown], 'addresses missing from portalRoutes').toEqual([]);
  expect([...broken], 'links that end on a not found page').toEqual([]);
  expect([...reached.keys()].sort()).toEqual(
    [
      '/services/:service/advanced',
      ...v3AdvancedItems.map((item) => `/services/:service/advanced/${item}`),
      '/services/:service/interface',
      '/services/:service/setup',
      '/services/:service/setup/:setupArea',
    ].sort(),
  );
}, 240_000);
