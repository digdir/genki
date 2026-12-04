import type { ApiContext } from '../api';

export type TechniquePurpose =
  'answer' | 'documents' | 'write' | 'route' | 'background' | 'check' | 'part';
export type TechniquePublisher = 'digdir' | 'own';
export type TechniqueResidency = 'norway' | 'eu' | 'global';

export interface LocalText {
  nb: string;
  en: string;
}

export interface TechniquePresetView {
  id: string;
  title?: LocalText;
  default?: boolean;
  off?: string[];
  settings?: Record<string, unknown>;
  models?: Record<string, string>;
  budget?: { seconds?: number; kr?: number };
  residency?: TechniqueResidency;
}

export interface TechniqueUse {
  service: string;
  name: string;
  version: number;
}

export interface TechniqueOrigin {
  ref: string;
  id: string;
  version: number;
  update?: { version: number };
}

export interface TechniqueSummary {
  id: string;
  owner: string;
  publisher: TechniquePublisher;
  name: string;
  description: string;
  purpose: TechniquePurpose;
  trigger?: string;
  output?: string;
  version: number;
  updatedAt: string;
  reason: string;
  updatedBy?: string;
  origin?: TechniqueOrigin;
  slots: string[];
  presets: TechniquePresetView[];
  testSets: string[];
  usedBy: TechniqueUse[];
  /** Only the portal's mock API sends this: the prototype's own view of the technique. */
  prototype?: unknown;
}

export interface TechniqueSlotDetail {
  id: string;
  iface: string;
  default?: string;
  open: boolean;
}

export interface TechniqueDetail extends TechniqueSummary {
  latestVersion: number;
  definition: Record<string, unknown>;
  slotDetails: TechniqueSlotDetail[];
  guarantees: string[];
}

export interface TechniqueVersionView {
  version: number;
  at: string;
  reason: string;
  by?: string;
  origin?: string;
}

export interface SlotInterfaceView {
  id: string;
  title: LocalText;
  options: { ref: string; title: LocalText; honoured: boolean }[];
}

export interface SlotCatalogue {
  data: SlotInterfaceView[];
  guarantees: string[];
}

export interface CompiledTechniqueView {
  config: { flow: string; preset?: string; fills?: Record<string, string> };
  preset: TechniquePresetView;
  fills: Record<string, string>;
  steps: Record<string, unknown>[];
  skipped: string[];
  agents: Record<string, Record<string, unknown>>;
  models?: Record<string, string>;
  budget?: { seconds?: number; kr?: number };
  residency?: TechniqueResidency;
  guarantees: string[];
}

export type OriginPart = 'steps' | 'presets' | 'slots' | 'settings';

export interface CopyTechniqueBody {
  id: string;
  name: string;
  from?: string;
  owner?: TechniquePublisher;
  purpose?: TechniquePurpose;
}

const why = (reason: string) => ({ 'change-reason': reason.trim() });
const matching = (version: number) => ({ 'if-match': `"${version}"` });

export const techniquesApi = ({ get, request, tenantPath }: ApiContext) => {
  const base = (tenant: string) => `${tenantPath(tenant)}/techniques`;
  const one = (tenant: string, id: string) => `${base(tenant)}/${encodeURIComponent(id)}`;
  const ownerQuery = (owner: TechniquePublisher | undefined, version?: number) => {
    const q = new URLSearchParams();
    if (version !== undefined) q.set('version', String(version));
    if (owner) q.set('owner', owner);
    const s = q.toString();
    return s ? `?${s}` : '';
  };
  return {
    list: async (tenant: string, signal?: AbortSignal) =>
      (await get<{ data: TechniqueSummary[] }>(base(tenant), signal)).data,
    slots: (tenant: string, signal?: AbortSignal) =>
      get<SlotCatalogue>(`${base(tenant)}/slots`, signal),
    get: (
      tenant: string,
      id: string,
      options: { owner?: TechniquePublisher; version?: number } = {},
      signal?: AbortSignal,
    ) =>
      get<TechniqueDetail>(
        `${one(tenant, id)}${ownerQuery(options.owner, options.version)}`,
        signal,
      ),
    versions: async (
      tenant: string,
      id: string,
      owner?: TechniquePublisher,
      signal?: AbortSignal,
    ) =>
      (
        await get<{ data: TechniqueVersionView[] }>(
          `${one(tenant, id)}/versions${ownerQuery(owner)}`,
          signal,
        )
      ).data,
    copy: (tenant: string, body: CopyTechniqueBody, reason: string) =>
      request<TechniqueDetail>('POST', base(tenant), body, why(reason)),
    save: (
      tenant: string,
      id: string,
      definition: Record<string, unknown>,
      fromVersion: number,
      reason: string,
    ) =>
      request<TechniqueDetail>(
        'PUT',
        one(tenant, id),
        { definition },
        { ...why(reason), ...matching(fromVersion) },
      ),
    updateFromOrigin: (tenant: string, id: string, take: OriginPart[], reason: string) =>
      request<TechniqueDetail>(
        'POST',
        `${one(tenant, id)}/update-from-origin`,
        { take },
        why(reason),
      ),
    rollback: (tenant: string, id: string, to: number, reason: string) =>
      request<TechniqueDetail>('POST', `${one(tenant, id)}/rollback`, { to }, why(reason)),
    archive: (tenant: string, id: string, reason: string) =>
      request<{ id: string; archived: true; version: number }>(
        'DELETE',
        one(tenant, id),
        undefined,
        why(reason),
      ),
    compile: (
      tenant: string,
      id: string,
      body: {
        version?: number;
        owner?: TechniquePublisher;
        preset?: string;
        fills?: Record<string, string>;
      },
    ) => request<CompiledTechniqueView>('POST', `${one(tenant, id)}/compile`, body),
  };
};
