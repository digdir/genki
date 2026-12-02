import type { ApiContext } from '../api';

export type Sharing = '*' | string[];

export interface ServiceRequestView {
  id: string;
  type: 'address' | 'share';
  service: string;
  state: 'pending' | 'approved' | 'rejected';
  reason: string;
  requestedBy: string;
  requestedByName?: string;
  requestedAt: string;
  availableTo?: Sharing;
  decision?: {
    by: string;
    byName?: string;
    at: string;
    reason: string;
    hostname?: string;
    version?: number;
  };
}

export const serviceRequestsApi = ({ get, request, tenantPath }: ApiContext) => {
  const base = (tenant: string, service: string, kind: 'address' | 'share') =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/${kind}-requests`;
  return {
    address: (tenant: string, service: string, signal?: AbortSignal) =>
      get<{ operatorOnly: boolean; data: ServiceRequestView[] }>(
        base(tenant, service, 'address'),
        signal,
      ),
    askAddress: (tenant: string, service: string, reason: string) =>
      request<ServiceRequestView>(
        'POST',
        base(tenant, service, 'address'),
        {},
        { 'change-reason': reason },
      ),
    share: (tenant: string, service: string, signal?: AbortSignal) =>
      get<{ availableTo: Sharing | null; data: ServiceRequestView[] }>(
        base(tenant, service, 'share'),
        signal,
      ),
    askShare: (tenant: string, service: string, availableTo: Sharing, reason: string) =>
      request<ServiceRequestView>(
        'POST',
        base(tenant, service, 'share'),
        { availableTo },
        { 'change-reason': reason },
      ),
  };
};
