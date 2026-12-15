import {
  OpsRefused,
  type BlockDoc,
  type DraftEntry,
  type OpsRequest,
  type OpsResponse,
} from '@genai/block-ops';
import type { ApiContext } from '../api';
import type { Problem } from '../types';
import { ApiError } from './error';

export interface BlockDraftView {
  draft: string;
  block: string;
  revision: number;
  baseVersion: number;
  source: string;
  definition: BlockDoc;
  updatedBy: string;
  updatedAt: string;
  problems: { path: string; message: string }[];
}

export type BlockDraftSummary = Omit<BlockDraftView, 'source' | 'definition' | 'problems'>;

export interface BlockEdition {
  block: string;
  version: number;
  publishedAt: string;
  files: string[];
}

const conflictType = 'urn:genai:problem:block-draft-conflict';
const retried = new Set([408, 409, 429]);

export const blockDraftsApi = (ctx: ApiContext) => {
  const path = (tenant: string, id: string) =>
    `${ctx.tenantPath(tenant)}/blocks/${encodeURIComponent(tenant)}/${encodeURIComponent(id)}/draft`;
  const reasoned = (reason: string) => ({ 'change-reason': reason });
  return {
    list: (tenant: string, signal?: AbortSignal) =>
      ctx.get<{ data: BlockDraftSummary[] }>(`${ctx.tenantPath(tenant)}/block-drafts`, signal),
    get: (tenant: string, id: string, signal?: AbortSignal) =>
      ctx.get<BlockDraftView>(path(tenant, id), signal),
    start: (tenant: string, id: string, reason: string, source?: string) =>
      ctx.request<BlockDraftView>(
        'POST',
        path(tenant, id),
        source === undefined ? {} : { source },
        reasoned(reason),
      ),
    send: async (tenant: string, id: string, request: OpsRequest): Promise<OpsResponse> => {
      if (!ctx.send) throw new Error('raw requests are not available');
      const response = await ctx.send('POST', `${path(tenant, id)}/ops`, request);
      if (response.ok) return (await response.json()) as OpsResponse;
      if (response.status === 410) return { ok: false, reason: 'gone' };
      const body = (await response.json().catch(() => undefined)) as
        (OpsResponse & { type?: string }) | undefined;
      if (response.status === 409 && body?.type === conflictType) return body;
      const error = new ApiError(response.status, body as Problem | undefined);
      if (response.status >= 400 && response.status < 500 && !retried.has(response.status))
        throw new OpsRefused(error);
      throw error;
    },
    since: (tenant: string, id: string, draft: string, revision: number, signal?: AbortSignal) =>
      ctx.get<{ revision: number; data: DraftEntry[] }>(
        `${path(tenant, id)}/ops?draft=${encodeURIComponent(draft)}&since=${revision}`,
        signal,
      ),
    publish: (tenant: string, id: string, draft: string, revision: number, reason: string) =>
      ctx.request<BlockEdition>(
        'POST',
        `${path(tenant, id)}/publish`,
        { draft, revision },
        reasoned(reason),
      ),
    discard: (tenant: string, id: string, draft: string, reason: string) =>
      ctx.request<{ block: string; discarded: true }>(
        'DELETE',
        `${path(tenant, id)}?draft=${encodeURIComponent(draft)}`,
        undefined,
        reasoned(reason),
      ),
  };
};

export type BlockDraftsApi = ReturnType<typeof blockDraftsApi>;
