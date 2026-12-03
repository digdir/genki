import type { BlockData } from '@genai/contracts/block-fields';
import type {
  BlockDetail,
  BlockEdition,
  BlockState,
  BlockSummary,
  BlockUse,
  BlockZone,
  RefBlockPayload,
} from '@genai/contracts/blocks';
import type { ApiContext } from '../api';

export type { BlockDetail, BlockSummary, RefBlockPayload };

export type ElementUse = BlockUse;

export type ElementSummary = BlockSummary;

export const lookOf = (block: ElementSummary) => block.builtIn ?? block.id;

export type ElementLooks = Record<
  string,
  { variables?: Record<string, string>; texts?: Record<string, Record<string, string>> }
>;

export const looksOf = (definition: Record<string, unknown>): ElementLooks => {
  const spec = definition.spec as
    | {
        builtIn?: string;
        look?: Record<string, string>;
        texts?: Record<string, Record<string, string>>;
      }
    | undefined;
  return spec?.builtIn
    ? { [spec.builtIn]: { variables: spec.look ?? {}, texts: spec.texts ?? {} } }
    : {};
};

export type ElementEdition = BlockEdition & { author?: 'person' | 'claude' };

export interface FieldProblem {
  path: string;
  message: string;
}

export interface BlockPreview {
  valid: boolean;
  errors?: FieldProblem[];
  render?: RefBlockPayload;
  reads: string[];
  fixtures: Partial<Record<BlockState, BlockData>>;
}

export interface PinnedDraft {
  revision: number;
  definition: Record<string, unknown>;
  files: Record<string, string>;
  baseVersion: number | null;
  checks: FieldProblem[];
}

export interface ImportNote {
  kind: 'converted' | 'dropped' | 'text' | 'data';
  code: string;
  where: string;
  message: string;
}

export interface ImportResult {
  tier: 'declarative';
  definition: Record<string, unknown>;
  files: Record<string, string>;
  report: ImportNote[];
}

export interface ShareRequest {
  id: string;
  status: 'pending' | 'approved' | 'declined';
  version: number;
  at: string;
}

export interface ConnectRequest {
  client: string;
  redirect: string;
  scope: 'design';
  startedAt: string;
}

const why = (reason: string) => ({ 'change-reason': reason.trim() });

export interface ElementPromotion {
  environment: string;
  version: number;
  previousVersion: number | null;
  block: { publisher: string; id: string; version: number; previousVersion: number | null };
  published: number[];
  latestVersion: number;
  warnings?: FieldProblem[];
}

export interface RealAnswer {
  task: string;
  at: string;
  data: BlockData;
}

export interface RealAnswers {
  service: { id: string; name: string };
  days: number;
  data: RealAnswer[];
}

export interface BlockCase {
  case: string;
  name: string;
  state: BlockState;
  data: BlockData;
  version: number;
  updatedAt: string;
}

export interface BlockCaseInput {
  name: string;
  state: BlockState;
  data: BlockData;
  version?: number;
}

export interface HandoffRequest {
  element: string;
  publisher?: string;
  edition: number;
  selection?: string[];
  text: string;
}

export interface OpenHandoff extends HandoffRequest {
  id: string;
  createdAt: string;
  readAt?: string;
  answered?: { edition: number; at: string };
}

export interface ConnectorStatus {
  authorized: boolean;
  authorizedUntil?: string;
  lastUsedAt?: string;
}

export interface ElementChange {
  path: string;
  change: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

export interface ElementChanges {
  element: string;
  from: number;
  to: number;
  author: 'person' | 'claude';
  changes: ElementChange[];
}

export const designApi = ({ get, request, tenantPath, send }: ApiContext) => {
  const blocks = (tenant: string) => `${tenantPath(tenant)}/blocks`;
  const connector = (tenant: string) => `${tenantPath(tenant)}/design-connector`;
  const envBlock = (
    tenant: string,
    service: string,
    environment: string,
    target: { publisher: string; id: string },
  ) =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/environments/${encodeURIComponent(environment)}/blocks/${encodeURIComponent(target.publisher)}/${encodeURIComponent(target.id)}`;
  const pinPath = (tenant: string, service: string, publisher: string, id: string) =>
    `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/draft/blocks/${encodeURIComponent(publisher)}/${encodeURIComponent(id)}`;
  return {
    list: async (tenant: string, signal?: AbortSignal) =>
      (await get<{ data: ElementSummary[] }>(blocks(tenant), signal)).data,
    detail: (
      tenant: string,
      publisher: string,
      id: string,
      version?: number,
      signal?: AbortSignal,
    ) =>
      get<BlockDetail>(
        `${blocks(tenant)}/${encodeURIComponent(publisher)}/${encodeURIComponent(id)}${
          version === undefined ? '' : `?version=${version}`
        }`,
        signal,
      ),
    files: async (tenant: string, id: string, version: number) =>
      (
        await get<{ files?: Record<string, string> }>(
          `${tenantPath(tenant)}/definitions/blocks/${encodeURIComponent(id)}/versions/${version}`,
        )
      ).files ?? {},
    preview: (
      tenant: string,
      definition: Record<string, unknown>,
      files: Record<string, string> = {},
      states?: BlockState[],
    ) =>
      request<BlockPreview>('POST', `${blocks(tenant)}/preview`, {
        definition,
        files,
        ...(states ? { states } : {}),
      }),
    save: (definition: Record<string, unknown>, files: Record<string, string>, reason: string) =>
      request<{ version: number }>('POST', '/definitions', { definition, files }, why(reason)),
    importDesign: (tenant: string, body: { html: string; id: string; title?: string }) =>
      request<ImportResult>('POST', `${blocks(tenant)}/import`, body),
    requestShare: (tenant: string, id: string, version: number, reason: string) =>
      request<ShareRequest>(
        'POST',
        `${blocks(tenant)}/${encodeURIComponent(id)}/share-requests`,
        { version },
        why(reason),
      ),
    connector: (tenant: string, signal?: AbortSignal) =>
      get<{ url: string; lastUsedAt?: string }>(`${tenantPath(tenant)}/design-connector`, signal),
    connectorStatus: (tenant: string, signal?: AbortSignal) =>
      get<ConnectorStatus>(`${connector(tenant)}/status`, signal),
    connectRequest: (tenant: string, pending: string, signal?: AbortSignal) =>
      get<ConnectRequest>(
        `${tenantPath(tenant)}/design-connector/requests/${encodeURIComponent(pending)}`,
        signal,
      ),
    decideConnect: (tenant: string, pending: string, decision: 'allow' | 'deny', reason: string) =>
      request<{ redirect: string }>(
        'POST',
        `${tenantPath(tenant)}/design-connector/requests/${encodeURIComponent(pending)}`,
        { decision },
        why(reason),
      ),
    disconnect: (tenant: string) =>
      request<{ ended: number }>(
        'DELETE',
        `${tenantPath(tenant)}/design-connector/grants`,
        undefined,
      ),
    archive: (tenant: string, id: string, reason: string) =>
      request<{ id: string; archived: true; version: number }>(
        'DELETE',
        `${blocks(tenant)}/${encodeURIComponent(id)}`,
        undefined,
        why(reason),
      ),
    pin: (
      tenant: string,
      service: string,
      target: { publisher: string; id: string },
      body: { version: number; zone?: BlockZone; settings?: Record<string, boolean | string> },
      reason: string,
    ) =>
      request<PinnedDraft>(
        'PUT',
        pinPath(tenant, service, target.publisher, target.id),
        body,
        why(reason),
      ),
    unpin: (
      tenant: string,
      service: string,
      target: { publisher: string; id: string },
      reason: string,
    ) =>
      request<PinnedDraft>(
        'DELETE',
        pinPath(tenant, service, target.publisher, target.id),
        {},
        why(reason),
      ),
    putInEnvironment: (
      tenant: string,
      service: string,
      environment: string,
      target: { publisher: string; id: string },
      body: { version: number; environmentVersion?: number },
      reason: string,
    ) =>
      request<ElementPromotion>(
        'PUT',
        envBlock(tenant, service, environment, target),
        body,
        why(reason),
      ),
    rollbackInEnvironment: (
      tenant: string,
      service: string,
      environment: string,
      target: { publisher: string; id: string },
      body: { version?: number; environmentVersion?: number },
      reason: string,
    ) =>
      request<ElementPromotion>(
        'POST',
        `${envBlock(tenant, service, environment, target)}/rollback`,
        body,
        why(reason),
      ),
    realAnswers: (tenant: string, service: string, limit = 5, signal?: AbortSignal) =>
      get<RealAnswers>(
        `${tenantPath(tenant)}/services/${encodeURIComponent(service)}/real-answers?limit=${limit}`,
        signal,
      ),
    cases: async (tenant: string, id: string, signal?: AbortSignal) =>
      (
        await get<{ data: BlockCase[] }>(
          `${blocks(tenant)}/${encodeURIComponent(tenant)}/${encodeURIComponent(id)}/cases`,
          signal,
        )
      ).data,
    saveCase: (tenant: string, id: string, slug: string, body: BlockCaseInput, reason: string) =>
      request<BlockCase>(
        'PUT',
        `${blocks(tenant)}/${encodeURIComponent(tenant)}/${encodeURIComponent(id)}/cases/${encodeURIComponent(slug)}`,
        body,
        why(reason),
      ),
    handOff: (tenant: string, body: HandoffRequest) =>
      request<{ id: string; prompt: string }>('PUT', `${connector(tenant)}/request`, body),
    openHandoff: async (tenant: string): Promise<OpenHandoff | undefined> => {
      if (!send) return undefined;
      const response = await send('GET', `${connector(tenant)}/request`, undefined);
      return response.ok ? ((await response.json()) as OpenHandoff) : undefined;
    },
    dropHandoff: async (tenant: string) => {
      if (send) await send('DELETE', `${connector(tenant)}/request`, undefined);
    },
    changes: (tenant: string, element: string, from: number, to: number, signal?: AbortSignal) =>
      get<ElementChanges>(
        `${connector(tenant)}/changes/${encodeURIComponent(element)}?from=${from}&to=${to}`,
        signal,
      ),
  };
};
