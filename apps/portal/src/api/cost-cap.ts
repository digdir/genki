import type { ApiContext } from '../api';

export interface CostCapView {
  krPerMonth: number | null;
  spentKr?: number;
  since: string;
}

export const costCapApi = ({ request, tenantPath }: ApiContext) => {
  const path = (tenant: string, service: string) =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/cost-cap`;
  return {
    get: (tenant: string, service: string) =>
      request<CostCapView>('GET', path(tenant, service), undefined),
    set: (tenant: string, service: string, krPerMonth: number | null, reason: string) =>
      request<CostCapView>(
        'PUT',
        path(tenant, service),
        { krPerMonth },
        { 'change-reason': reason },
      ),
  };
};
