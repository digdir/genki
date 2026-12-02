import type { ServiceRequestView, Sharing } from '../api/service-requests';
import type { MockHandler } from '../mock';

export interface ServiceRequestsMockOptions {
  operatorOnly?: boolean;
  requests?: ServiceRequestView[];
  availableTo?: Sharing | null;
}

export const serviceRequestsMock = (options: ServiceRequestsMockOptions = {}): MockHandler => {
  let requests = structuredClone(options.requests ?? []);
  const availableTo = options.availableTo ?? null;
  return (req) => {
    const found = /^\/tenants\/[^/]+\/services\/([^/]+)\/(address|share)-requests$/.exec(req.path);
    if (!found) return undefined;
    const service = decodeURIComponent(found[1] ?? '');
    const type = found[2] as 'address' | 'share';
    const mine = () =>
      requests
        .filter((r) => r.service === service && r.type === type)
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
    if (req.method === 'GET')
      return req.json(
        type === 'address'
          ? { operatorOnly: options.operatorOnly ?? false, data: mine() }
          : { availableTo, data: mine() },
      );
    if (req.method !== 'POST') return undefined;
    if (!req.reason) return req.reasonMissing();
    const waiting = mine().find((r) => r.state === 'pending');
    if (waiting) return req.json(waiting);
    const asked = type === 'share' ? req.body<{ availableTo: Sharing }>().availableTo : undefined;
    const request: ServiceRequestView = {
      id: `req-${requests.length + 1}`,
      type,
      service,
      state: 'pending',
      reason: req.reason,
      requestedBy: 'employee:ansattporten:kari',
      requestedByName: 'Kari Nordmann',
      requestedAt: new Date().toISOString(),
      ...(asked ? { availableTo: asked } : {}),
    };
    requests = [...requests, request];
    return req.json(request, 201);
  };
};
