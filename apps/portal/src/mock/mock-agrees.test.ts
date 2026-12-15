import { describe, expect, it } from 'vitest';
import { mockFetch } from '../mock';

const call = async (path: string) => {
  const response = await mockFetch()(`/api${path}`);
  return (await response.json()) as Record<string, unknown>;
};

describe('the mock tells every screen the same as the API would', () => {
  it('lists runs newest first, like the API', async () => {
    const body = await call('/tenants/999888777/tasks?limit=100');
    const started = (body.data as { createdAt: string }[]).map((r) => r.createdAt);
    expect(started.length).toBeGreaterThan(2);
    expect(started).toEqual([...started].sort().reverse());
  });
});
