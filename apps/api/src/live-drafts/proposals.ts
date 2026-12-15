import type { LiveActorKind, LiveProposal } from '@genai/block-live';
import { appendVersion, VersionConflict, type ConfigEntryStore } from '../config-store.js';
import type { ProposalSource } from './hub.js';

export const blockProposalKind = 'block-proposal';
export const openProposalsPerBlock = 20;
export const proposalTtlMs = 24 * 60 * 60 * 1000;

interface ProposalSpec {
  block: string;
  baseRevision: number;
  ops: unknown[];
  kind: LiveActorKind;
  name?: string;
  summary?: string;
  outcome?: 'accepted' | 'dismissed';
}

export interface BlockProposals extends ProposalSource {
  create(input: {
    tenant: string;
    block: string;
    id: string;
    baseRevision: number;
    ops: unknown[];
    kind: LiveActorKind;
    name?: string;
    summary?: string;
    by: string;
    reason: string;
  }): Promise<LiveProposal>;
  close(input: {
    tenant: string;
    block: string;
    id: string;
    outcome: 'accepted' | 'dismissed';
    by: string;
    reason: string;
  }): Promise<boolean>;
}

const entryId = (block: string, id: string) => `${block}/${id}`;

export const blockProposals = (
  store: ConfigEntryStore,
  now: () => number = Date.now,
): BlockProposals => {
  const fresh = (at: string) => Date.parse(at) > now() - proposalTtlMs;
  const open = async (tenant: string, block: string) =>
    (await store.latest({ kind: blockProposalKind, scope: tenant }))
      .filter((e) => !e.deleted && e.id.startsWith(`${block}/`) && fresh(e.at))
      .map((e) => {
        const spec = e.spec as ProposalSpec;
        return {
          id: e.id.slice(block.length + 1),
          baseRevision: spec.baseRevision,
          ops: spec.ops,
          kind: spec.kind,
          ...(spec.name ? { name: spec.name } : {}),
          ...(spec.summary ? { summary: spec.summary } : {}),
          at: e.at,
        } satisfies LiveProposal;
      })
      .sort((a, b) => a.at.localeCompare(b.at));
  return {
    open,
    create: async (input) => {
      const saved = await appendVersion<ProposalSpec>(store, {
        kind: blockProposalKind,
        scope: input.tenant,
        id: entryId(input.block, input.id),
        spec: {
          block: input.block,
          baseRevision: input.baseRevision,
          ops: input.ops,
          kind: input.kind,
          ...(input.name ? { name: input.name } : {}),
          ...(input.summary ? { summary: input.summary } : {}),
        },
        deleted: false,
        by: input.by,
        reason: input.reason,
        ifVersion: 0,
      });
      return {
        id: input.id,
        baseRevision: input.baseRevision,
        ops: input.ops,
        kind: input.kind,
        ...(input.name ? { name: input.name } : {}),
        ...(input.summary ? { summary: input.summary } : {}),
        at: saved.at,
      };
    },
    close: async (input) => {
      const id = entryId(input.block, input.id);
      const latest = (await store.history(blockProposalKind, input.tenant, id)).at(-1);
      if (!latest || latest.deleted || !fresh(latest.at)) return false;
      try {
        await appendVersion<ProposalSpec>(store, {
          kind: blockProposalKind,
          scope: input.tenant,
          id,
          spec: { ...(latest.spec as ProposalSpec), outcome: input.outcome },
          deleted: true,
          by: input.by,
          reason: input.reason,
          ifVersion: latest.version,
        });
        return true;
      } catch (error) {
        if (error instanceof VersionConflict) return false;
        throw error;
      }
    },
  };
};
