import { guestOwnHostRefused } from '@genai/composition';
import { describe, expect, it } from 'vitest';
import { workerToolCallRefusal } from './own-host-refusal.js';

const tenant = '991825827';
const appFor = (service: string, mode: string) => ({
  definition: {
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant, id: `${service}-host`, name: service },
    spec: { service, kind: 'browser', hosted: true, login: { mode } },
  },
});
const genkiApi = {
  endpoint: 'https://api.genki.digdir.cloud/mcp',
  allow: [{ host: 'api.genki.digdir.cloud' }],
};

const refusal = (mode: string) =>
  workerToolCallRefusal({
    clients: { list: async () => [appFor('klarsprak', mode)] as never },
    connections: { get: async () => ({ connection: genkiApi }) },
    env: {},
  });

describe("the worker's own-host refusal", () => {
  it("refuses a scheduled or triggered run's call to genki's own API on a service an app lets guests in to", async () => {
    expect(
      await refusal('invited')(
        { capability: `${tenant}/klarsprak/default` },
        { tenant, id: 'genki' },
      ),
    ).toBe(guestOwnHostRefused);
  });

  it("lets a worker run of a service no app lets guests in to call genki's own API", async () => {
    expect(
      await refusal('organisation')(
        { capability: `${tenant}/klarsprak/default` },
        { tenant, id: 'genki' },
      ),
    ).toBeUndefined();
  });
});
