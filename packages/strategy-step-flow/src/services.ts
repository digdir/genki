import type { ExcerptRegion } from '@genai/contracts';
import type { InvocationContext, Strategy } from '@genai/kernel';
import type { AgentRetrieval } from '@genai/strategy-agent-loop';
import type { FlowRuntimeConfig } from './blocks.js';

export interface FlowChunk {
  chunkId: string;
  content?: string;
  document?: string;
  position?: number;
  totalChunks?: number;
  title?: string;
  url?: string;
  headers?: string[];
  page?: number;
  pageEnd?: number;
  fileUrl?: string;
  /** Where its text is on its PDF's pages (ADR 0095). */
  regions?: ExcerptRegion[];
  /** The id of the element of its web page the chunk starts in (issue 1351). */
  elementId?: string;
  version?: string;
  publishedAt?: string;
  publisher?: string;
  documentType?: string;
  concernedYear?: number;
  /** The person's own file: one sent in this conversation, or a kept document (#1377 Q8). */
  own?: 'conversation' | 'kept';
  kind?: 'lookup';
  credit?: { text: string; licence?: string; url?: string };
  score?: number;
  rerankScore?: number;
}

export interface FlowDocument {
  id: string;
  title?: string;
  url?: string;
  publishedAt?: string;
  fields?: Record<string, unknown>;
}

export interface FlowDocumentQuery {
  ids?: string[];
  filters?: Record<string, unknown>;
  limit: number;
}

export interface FlowConversationTurn {
  role: string;
  text: string;
}

export interface FlowRetrieval {
  plan(
    query: string,
    history: FlowConversationTurn[],
    signal: AbortSignal,
  ): Promise<{ queries: string[]; userIntent?: string }>;
  retrieve(
    queries: string[],
    options: { userIntent?: string; filters?: Record<string, unknown> },
    signal: AbortSignal,
  ): Promise<{ chunks: FlowChunk[]; attribution?: unknown }>;
  /** `onDegraded` hears the reranker's message when it failed and the search order was kept. */
  rerank(
    query: string,
    chunks: FlowChunk[],
    signal: AbortSignal,
    onDegraded?: (message: string) => void,
  ): Promise<FlowChunk[]>;
  documents?(query: FlowDocumentQuery, signal: AbortSignal): Promise<FlowDocument[]>;
  facets?(
    fields: string[],
    signal: AbortSignal,
  ): Promise<Record<string, { value: string; count: number }[]>>;
  /** Absent when the dataset's engine cannot read parts: then no excerpt gets a box (ADR 0095). */
  readParts?: AgentRetrieval['readParts'];
  readDocument?(document: string, maxChunks: number, signal: AbortSignal): Promise<FlowChunk[]>;
}

export type FlowRetrievalFactory = (
  ctx: InvocationContext,
  config: FlowRuntimeConfig,
) => FlowRetrieval | Promise<FlowRetrieval>;

export type AgentSettings = (
  ctx: InvocationContext,
  config: Record<string, unknown>,
) => Record<string, unknown>;

export interface FlowServices {
  retrieval?: FlowRetrievalFactory;
  agent?: Strategy<unknown>;
  agentSettings?: AgentSettings;
  now: () => Date;
}
