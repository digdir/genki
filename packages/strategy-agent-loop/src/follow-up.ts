import { untrustedData } from '@genai/port-model';
import { z } from 'zod';
import { formatReadResult } from './tools.js';
import {
  trimChunksToBudget,
  type AgentRetrieval,
  type Chunk,
  type Workspace,
} from './workspace.js';

const followUpReadShare = 3;
const namedAnswers = 5;

const priorTurns = z.array(
  z.looseObject({
    role: z.string(),
    text: z.string(),
    sources: z
      .array(
        z.looseObject({
          title: z.string(),
          chunk_ids: z.array(z.string()),
          own: z.string().optional(),
        }),
      )
      .optional(),
  }),
);

export interface FollowUp {
  note: string;
  chunkIds: string[];
}

const answersOf = (data: unknown) => {
  const parsed = priorTurns.safeParse((data as { history?: unknown } | null)?.history ?? []);
  return parsed.success
    ? parsed.data.filter((t) => t.role === 'assistant' && t.text.trim() !== '')
    : [];
};

const readCited = async (
  retrieval: AgentRetrieval,
  ids: string[],
  signal: AbortSignal,
): Promise<Chunk[]> => {
  if (ids.length === 0) return [];
  try {
    return await retrieval.read(ids, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return [];
  }
};

export const seedFollowUp = async (
  workspace: Workspace,
  data: unknown,
  retrieval: AgentRetrieval,
  signal: AbortSignal,
  numbered: boolean,
): Promise<FollowUp | undefined> => {
  const answers = answersOf(data).map((a) => (a.sources ?? []).filter((s) => s.own === undefined));
  if (!answers.some((sources) => sources.length)) return undefined;
  const first = Math.max(0, answers.length - namedAnswers);
  const named = answers
    .slice(first)
    .map(
      (sources, i) =>
        `Answer ${first + i + 1}: ${sources.map((s) => `«${s.title}»`).join(', ') || 'no sources'}`,
    )
    .join('\n');
  const ids = [...new Set((answers.at(-1) ?? []).flatMap((s) => s.chunk_ids))].slice(
    0,
    workspace.budget().chunksPerRead,
  );
  const { kept, consumed } = trimChunksToBudget(
    await readCited(retrieval, ids, signal),
    Math.floor(workspace.limits.readChars / followUpReadShare),
  );
  if (kept.length) {
    workspace.recordRead({ chunkIds: kept.map((c) => c.chunkId) }, kept);
    workspace.addChunks(kept);
  }
  const read = kept.length
    ? `\n\nThe excerpts the last answer cited are already read for this question. Use and cite them when the follow-up is about them, and search only for what is new.\n\n${formatReadResult(
        kept,
        consumed,
        workspace.readCharsUsed,
        undefined,
        undefined,
        numbered ? (chunkId) => workspace.numberExcerpt(chunkId) : undefined,
      )}`
    : '';
  return {
    note: `Earlier answers in this conversation cited these documents:\n${untrustedData('earlier-sources', named)}${read}`,
    chunkIds: kept.map((c) => c.chunkId),
  };
};
