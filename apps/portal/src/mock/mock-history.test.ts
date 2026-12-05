import { describe, expect, it } from 'vitest';
import { mockFetch } from '../mock';

const post = (fetcher: ReturnType<typeof mockFetch>, definition: unknown) =>
  fetcher('/api/definitions', {
    method: 'POST',
    headers: { 'X-Change-Reason': 'Test' },
    body: JSON.stringify({ definition }),
  });

const definitionOf = (purpose: string) => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: '999888777', id: 'historikk', name: 'Historikk' },
  spec: { purpose },
});

describe('the mock keeps what each published version said', () => {
  it('returns the content of an earlier version after a newer one is published', async () => {
    const fetcher = mockFetch();
    await post(fetcher, definitionOf('Første formål'));
    await post(fetcher, definitionOf('Andre formål'));
    const first = await fetcher('/api/tenants/999888777/definitions/services/historikk/versions/1');
    const body = (await first.json()) as { definition: { spec: { purpose: string } } };
    expect(body.definition.spec.purpose).toBe('Første formål');
  });

  it('dates a publish with the time it happened', async () => {
    const before = Date.now() - 1000;
    const response = await post(mockFetch(), definitionOf('Nå'));
    const body = (await response.json()) as { publishedAt: string };
    expect(Date.parse(body.publishedAt)).toBeGreaterThanOrEqual(before);
  });

  it('answers feedback for one service without the rows of another', async () => {
    const rows = async (service: string) => {
      const response = await mockFetch()(`/api/tenants/999888777/feedback?service=${service}`);
      return ((await response.json()) as { data: unknown[] }).data;
    };
    expect((await rows('rapportassistenten')).length).toBeGreaterThan(0);
    expect(await rows('postsortering')).toEqual([]);
  });
});
