import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { bootPlatform, digdir } from './testkit.js';

const people: Record<string, Principal> = {
  drift: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: digdir },
};

const knowledge = {
  endpoints: {
    search: {
      engine: 'http-search',
      baseURL: 'https://search.example.no',
      auth: { kind: 'api-key', secret: 'secret://env/search-key' },
    },
  },
  datasets: [{ id: 'kudos', endpoint: 'search', residency: 'norway', options: {} }],
};

const u1 = 'de77ffc7-1a57-456a-af49-167e699a4e6e';
const u2 = 'a2b1e2f5-0eaa-4a34-a287-017e4e65727f';
const path = '/operator/datasets/kudos/pipelines';

const boot = async () => {
  const { send } = await bootPlatform({ people, knowledge });
  const request = async (method: string, at: string, body: unknown, language: string) => {
    const response = await send(at, 'drift', {
      method,
      body,
      reason: 'Prøver et utvalg fra Kudos',
      headers: { 'accept-language': language },
    });
    return {
      status: response.status,
      body: (await response.json()) as { errors?: { path: string; message: string }[] },
    };
  };
  const spec = (source: Record<string, unknown>) => ({
    name: 'Kudos',
    source: { kind: 'kudos', types: [], ...source },
  });
  return {
    create: (source: Record<string, unknown>, language = 'nb') =>
      request('POST', path, { id: 'kudos', ...spec(source) }, language),
    change: (source: Record<string, unknown>, language = 'nb') =>
      request('PUT', `${path}/kudos`, spec(source), language),
  };
};

describe('a Kudos slice saved from a form', () => {
  it('names an invalid UUID by its place in the list, in bokmål and English', async () => {
    const { create } = await boot();
    const documents = [u1, 'ikke-en-uuid', u2];
    const nb = await create({ documents });
    expect(nb.status).toBe(400);
    expect(nb.body.errors).toEqual([
      { path: 'spec.source.documents.1', message: 'et KUDOS-dokument oppgis med sin UUID' },
    ]);
    const en = await create({ documents }, 'en');
    expect(en.body.errors?.[0]?.message).toBe('a KUDOS document is named by its UUID');
  });

  it('refuses more than 1000 documents in words, in bokmål and English', async () => {
    const { create } = await boot();
    const documents = Array.from({ length: 1001 }, () => u1);
    const nb = await create({ documents });
    expect(nb.body.errors).toEqual([
      {
        path: 'spec.source.documents',
        message: 'et utvalg fra Kudos kan ha høyst 1000 dokumenter',
      },
    ]);
    const en = await create({ documents }, 'en');
    expect(en.body.errors?.[0]?.message).toBe('a Kudos slice names at most 1000 documents');
  });

  it('gives every reason a narrower slice is refused in English when the request asks for it', async () => {
    const { create, change } = await boot();
    const slice = {
      types: ['Årsrapport', 'Evaluering'],
      since: '2020-01-01',
      until: '2024-12-31',
      orgs: ['Digdir', 'NAV'],
      documents: [u1, u2],
    };
    expect((await create(slice)).status).toBe(201);
    const narrower: [Record<string, unknown>, string][] = [
      [{ since: '2022-01-01' }, 'the start date moves from 2020-01-01 to 2022-01-01'],
      [{ until: '2023-12-31' }, 'the end date moves from 2024-12-31 to 2023-12-31'],
      [{ types: ['Årsrapport'] }, 'the document types lose Evaluering'],
      [{ orgs: ['Digdir'] }, 'the organisations lose NAV'],
      [{ documents: [u1] }, `the documents lose ${u2}`],
      [{ profile: 'preprod' }, 'the source moves from prod to preprod'],
    ];
    for (const [part, reason] of narrower) {
      const refused = await change({ ...slice, ...part }, 'en');
      expect(refused.status, reason).toBe(400);
      expect(refused.body.errors?.[0]?.message).toBe(
        `A Kudos slice can only be widened: ${reason}. What falls outside would be deleted after two complete ingestions. Make a new ingestion for a narrower slice.`,
      );
    }

    const open = await boot();
    expect((await open.create({ since: '2020-01-01' })).status).toBe(201);
    const limits: [Record<string, unknown>, string][] = [
      [{ until: '2024-12-31' }, 'an end date is set (2024-12-31)'],
      [{ types: ['Årsrapport'] }, 'the document types are limited'],
      [{ orgs: ['NAV'] }, 'the organisations are limited'],
      [{ documents: [u1] }, 'the documents are limited'],
    ];
    for (const [part, reason] of limits) {
      const refused = await open.change({ since: '2020-01-01', ...part }, 'en');
      expect(refused.body.errors?.[0]?.message).toContain(`only be widened: ${reason}.`);
    }

    const typed = await boot();
    expect((await typed.create({ types: ['Årsrapport'] })).status).toBe(201);
    const dated = await typed.change({ types: ['Årsrapport'], since: '2020-01-01' }, 'en');
    expect(dated.body.errors?.[0]?.message).toContain('a start date is set (2020-01-01)');
  });
});
