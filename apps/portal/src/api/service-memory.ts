import type { ApiContext } from '../api';

export const serviceMemoryApi = ({ request, tenantPath }: ApiContext) => ({
  clear: (tenant: string, service: string, reason: string) =>
    request<{ cleared: number }>(
      'DELETE',
      `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/memory`,
      {},
      { 'change-reason': reason },
    ),
});
