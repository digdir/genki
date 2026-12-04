import type { ApiContext } from '../api';

export type ThemeColorName = 'accent' | 'neutral' | 'brand1' | 'brand2' | 'brand3';
export type ColorScheme = 'light' | 'dark' | 'auto';
export type ShellSizeName = 'primaryWidth' | 'secondaryWidth' | 'mainMinWidth' | 'mainMaxWidth';
export type ShellSizes = Partial<Record<ShellSizeName, number>>;

export interface Decorations {
  christmas: boolean;
  until?: string;
}

export interface ThemeLayer {
  colors?: Partial<Record<ThemeColorName, string>>;
  borderRadius?: number;
  typography?: { fontFamily?: 'Inter' };
  colorScheme?: ColorScheme;
  shell?: ShellSizes;
  decorations?: Decorations;
}

export interface EffectiveTheme {
  colors: Record<ThemeColorName, string>;
  borderRadius: number;
  typography: { fontFamily: 'Inter' };
  colorScheme: ColorScheme;
  shell: ShellSizes;
  decorations?: Decorations;
}

export interface ThemeEntry {
  id: string;
  layer: 'default' | 'organisation' | 'service';
  name: string;
  service?: string;
  version?: number;
  pending?: boolean;
  draft?: boolean;
  changed: number;
  own: ThemeLayer | null;
  theme: EffectiveTheme;
  css: string | null;
}

export interface ContrastPair {
  color: ThemeColorName;
  scheme: 'light' | 'dark';
  pair: 'base-on-background' | 'text-on-base';
  foreground: string;
  background: string;
  ratio: number;
  minimum: number;
  required: boolean;
  ok: boolean;
}

export interface ThemeCheck {
  valid: boolean;
  errors: { path: string; message: string }[];
  layer: ThemeLayer;
  theme: EffectiveTheme;
  pairs: ContrastPair[];
}

export interface OrganisationTheme {
  own: ThemeLayer | null;
  theme: EffectiveTheme;
  css: string | null;
  version: number;
  inUseVersion: number;
  pending: boolean;
  pairs: ContrastPair[];
  versions: {
    version: number;
    by: string;
    at: string;
    reason: string;
    removed: boolean;
    inUse: boolean;
  }[];
}

export const themesApi = ({ get, request, query, send, tenantPath }: ApiContext) => {
  const base = (tenant: string) => `${tenantPath(tenant)}/themes`;
  return {
    list: async (tenant: string, signal?: AbortSignal) =>
      (await get<{ data: ThemeEntry[] }>(base(tenant), signal)).data,
    stylesheet: async (path: string, signal?: AbortSignal) => {
      if (!send) throw new Error(path);
      signal?.throwIfAborted();
      const response = await send('GET', path, undefined);
      if (!response.ok) throw new Error(path);
      return response.text();
    },
    check: (tenant: string, theme: ThemeLayer, layer: 'organisation' | 'service') =>
      (query ?? request)<ThemeCheck>('POST', `${base(tenant)}/check`, { theme, layer }),
    readConfig: (tenant: string, config: unknown, layer: 'organisation' | 'service') =>
      request<ThemeCheck>('POST', `${base(tenant)}/check`, { config, layer }),
    organisation: (tenant: string, signal?: AbortSignal) =>
      get<OrganisationTheme>(`${base(tenant)}/organisation`, signal),
    rollbackOrganisation: (tenant: string, version: number, reason: string) =>
      request<OrganisationTheme>(
        'POST',
        `${base(tenant)}/organisation/rollback`,
        { version },
        { 'change-reason': reason },
      ),
    saveOrganisation: (tenant: string, theme: ThemeLayer, reason: string, ifVersion?: number) =>
      request<OrganisationTheme>(
        'PUT',
        `${base(tenant)}/organisation`,
        ifVersion === undefined ? { theme } : { theme, ifVersion },
        { 'change-reason': reason },
      ),
    promoteOrganisation: (tenant: string, reason: string, ifVersion?: number) =>
      request<OrganisationTheme>(
        'POST',
        `${base(tenant)}/organisation/promote`,
        ifVersion === undefined ? {} : { ifVersion },
        { 'change-reason': reason },
      ),
    removeOrganisation: (tenant: string, reason: string) =>
      request<OrganisationTheme>('DELETE', `${base(tenant)}/organisation`, undefined, {
        'change-reason': reason,
      }),
  };
};
