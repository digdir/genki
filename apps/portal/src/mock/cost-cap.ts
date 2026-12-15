import type { CostCapView } from '../api/cost-cap';
import type { MockHandler } from '../mock';

export interface CostCapMockOptions {
  caps?: Record<string, number | null>;
  spentKr?: Record<string, number>;
}

export const costCapMock = (options: CostCapMockOptions = {}): MockHandler => {
  const caps = new Map(Object.entries(options.caps ?? {}));
  const view = (service: string): CostCapView => ({
    krPerMonth: caps.get(service) ?? null,
    spentKr: options.spentKr?.[service] ?? 0,
    since: `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`,
  });
  return (req) => {
    const found = /^\/tenants\/[^/]+\/services\/([^/]+)\/cost-cap$/.exec(req.path);
    if (!found) return undefined;
    const service = decodeURIComponent(found[1] ?? '');
    if (req.method === 'GET') return req.json(view(service));
    if (req.method !== 'PUT') return undefined;
    if (!req.reason) return req.reasonMissing();
    const { krPerMonth } = req.body<{ krPerMonth: unknown }>();
    if (
      krPerMonth !== null &&
      (typeof krPerMonth !== 'number' || !(krPerMonth > 0) || krPerMonth > 1_000_000)
    )
      return req.json(
        {
          title: 'Invalid request',
          status: 400,
          errors: [{ path: 'krPerMonth', message: 'krPerMonth is above 0 and at most 1000000' }],
        },
        400,
      );
    caps.set(service, krPerMonth === null ? null : Math.round(krPerMonth * 100) / 100);
    return req.json(view(service));
  };
};
