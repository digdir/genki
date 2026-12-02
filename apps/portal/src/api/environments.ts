import type { ApiContext } from '../api';
import type { AddressOutcome } from '../types';

export interface EnvironmentView {
  name: string;
  version: number | null;
  followsPublishes: boolean;
  previousVersion: number | null;
  description?: string;
}

export interface ServiceEnvironments {
  environments: EnvironmentView[];
  latestVersion: number;
  address?: AddressOutcome;
}

export const productionEnvironment = 'prod';
export const environmentNamePattern = /^[a-z][a-z0-9-]{0,31}$/;

export const environmentsApi = ({ get, request, tenantPath }: ApiContext) => {
  const base = (tenant: string, service: string) =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/environments`;
  const one = (tenant: string, service: string, name: string) =>
    `${base(tenant, service)}/${encodeURIComponent(name)}`;
  return {
    list: (tenant: string, service: string, signal?: AbortSignal) =>
      get<ServiceEnvironments>(base(tenant, service), signal),
    add: (tenant: string, service: string, name: string, reason: string, description?: string) =>
      request<ServiceEnvironments>(
        'POST',
        base(tenant, service),
        description ? { name, description } : { name },
        { 'change-reason': reason },
      ),
    describe: (
      tenant: string,
      service: string,
      name: string,
      description: string | null,
      reason: string,
    ) =>
      request<ServiceEnvironments>(
        'PATCH',
        one(tenant, service, name),
        { description },
        { 'change-reason': reason },
      ),
    remove: (tenant: string, service: string, name: string, reason: string) =>
      request<ServiceEnvironments>(
        'DELETE',
        one(tenant, service, name),
        {},
        { 'change-reason': reason },
      ),
    promote: (
      tenant: string,
      service: string,
      name: string,
      from: string,
      reason: string,
      version?: number,
    ) =>
      request<ServiceEnvironments>(
        'POST',
        `${one(tenant, service, name)}/promote`,
        version === undefined ? { from } : { from, version },
        { 'change-reason': reason },
      ),
    rollback: (tenant: string, service: string, name: string, version: number, reason: string) =>
      request<ServiceEnvironments>(
        'POST',
        `${one(tenant, service, name)}/rollback`,
        { version },
        { 'change-reason': reason },
      ),
  };
};
