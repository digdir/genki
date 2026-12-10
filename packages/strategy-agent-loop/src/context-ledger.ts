import { untrustedData, type ChatMessage } from '@genai/port-model';
import { shownTitle } from './source-list.js';
import type { Chunk, Workspace } from './workspace.js';

export const contextPolicies = ['keep-all', 'ledger'] as const;
export type ContextPolicy = (typeof contextPolicies)[number];

export const estimatedTokens = (text: string) => Math.ceil(text.length / 4);

export const ledgerClearAtTokens = 4000;
const noteChars = 240;

export interface LedgerEntry {
  chunkId: string;
  document?: string;
  position?: number;
  title?: string;
  note: string;
}

const noteOf = (content: string) => {
  const text = content.replace(/\s+/g, ' ').trim();
  return text.length > noteChars ? `${text.slice(0, noteChars)}...` : text;
};

const entryOf = (chunk: Chunk): LedgerEntry => {
  const title = shownTitle(chunk);
  return {
    chunkId: chunk.chunkId,
    ...(chunk.document === undefined ? {} : { document: chunk.document }),
    ...(chunk.position === undefined ? {} : { position: chunk.position }),
    ...(title === undefined ? {} : { title }),
    note: noteOf(chunk.content),
  };
};

export const ledgerText = (entries: LedgerEntry[]) =>
  `Read earlier; the full text is cleared from the context and kept in the evidence ledger. Cite by chunk_id as before, and do not read these again.` +
  (entries.length
    ? `\n\n${untrustedData(
        'documents',
        entries
          .map(
            (e) =>
              `--- chunk_id=${e.chunkId} doc_num=${e.document ?? ''} chunk_index=${e.position ?? ''}` +
              (e.title ? ` title="${e.title}"` : '') +
              ` ---\n${e.note}`,
          )
          .join('\n\n'),
      )}`
    : '');

export class ContextLedger {
  readonly entries = new Map<string, LedgerEntry>();
  private readonly reads = new Map<string, string[]>();
  private readonly cleared = new Set<string>();

  record(callId: string, chunkIds: string[], workspace: Workspace) {
    if (chunkIds.length === 0) return;
    this.reads.set(callId, chunkIds);
    for (const id of chunkIds) {
      const chunk = workspace.chunks.get(id);
      if (chunk && !this.entries.has(id)) this.entries.set(id, entryOf(chunk));
    }
  }

  clear(messages: ChatMessage[], keepFrom: number) {
    const clearable = messages.flatMap((m, i) =>
      i < keepFrom &&
      m.role === 'tool' &&
      m.toolCallId !== undefined &&
      this.reads.has(m.toolCallId) &&
      !this.cleared.has(m.toolCallId)
        ? [i]
        : [],
    );
    const raw = clearable.reduce(
      (n, i) => n + estimatedTokens((messages[i] as ChatMessage).content),
      0,
    );
    if (raw < ledgerClearAtTokens) return undefined;
    const at = new Set(clearable);
    const next = messages.map((m, i) => {
      if (!at.has(i) || m.role !== 'tool') return m;
      this.cleared.add(m.toolCallId);
      const ids = this.reads.get(m.toolCallId) ?? [];
      return {
        ...m,
        content: ledgerText(ids.flatMap((id) => this.entries.get(id) ?? [])),
      };
    });
    const after = clearable.reduce(
      (n, i) => n + estimatedTokens((next[i] as ChatMessage).content),
      0,
    );
    return { messages: next, results: clearable.length, tokensBefore: raw, tokensAfter: after };
  }
}
