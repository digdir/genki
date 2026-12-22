import { randomBytes } from 'node:crypto';
import type { ExcerptRegion, Figure, ResearchPlan } from '@genai/contracts';
import { activeLeaf } from './branches.js';

export interface Owner {
  tenant: string;
  user: string;
}

export interface Conversation {
  id: string;
  tenant: string;
  owner: string;
  userId: string;
  agentId: string;
  topic: string;
  tags: string[];
  created: number;
  /** The caller's own project the thread is in; set only by the server after checking both. */
  project?: string;
}

export interface MessageChunk {
  chunkId: string;
  docTitle: string;
  docNum?: string;
  contentMarkdown: string;
}

export interface MessageSource {
  index?: number;
  title: string;
  url?: string;
  document_id?: string;
  excerpts: {
    chunk_id: string;
    text: string;
    position?: number;
    heading?: string;
    page?: number;
    page_end?: number;
    url?: string;
    /** Where the text is on its PDF's pages (ADR 0095). */
    regions?: ExcerptRegion[];
    markers?: string[];
  }[];
  markers?: string[];
  version?: string;
  published_at?: string;
  publisher?: string;
  document_type?: string;
  concerned_year?: number;
  /** The person's own file: one sent in this conversation, or a kept document (#1377 Q8). */
  own?: 'conversation' | 'kept';
}

export interface MessageMarker {
  marker: string;
  chunk_id: string;
  document: string;
  /** The words the marker rests on, as a W3C TextQuoteSelector (ADR 0052). */
  quote?: { type: 'TextQuoteSelector'; exact: string; prefix: string; suffix: string };
}

export interface Message {
  id: string;
  role?: string;
  text: string;
  created: number;
  tags: string[];
  filterValue?: unknown;
  chunks: MessageChunk[];
  sources?: MessageSource[];
  markers?: MessageMarker[];
  figures?: Figure[];
  plan?: ResearchPlan;
  followUps?: string[];
  diagnostics?: unknown;
  parentId?: string;
  task?: string;
  stopped?: true;
  noAnswer?: boolean;
  failure?: { code: string };
  attachments?: string[];
  input?: Record<string, unknown>;
}

export interface NewConversation {
  agentId: string;
  userId: string;
  topic?: string;
  tags?: string[];
  filterValue?: unknown;
}

export interface NewMessage {
  role?: string;
  text: string;
  tags?: string[];
  filterValue?: unknown;
  chunks?: MessageChunk[];
  sources?: MessageSource[];
  markers?: MessageMarker[];
  figures?: Figure[];
  plan?: ResearchPlan;
  followUps?: string[];
  diagnostics?: unknown;
  parentId?: string;
  task?: string;
  stopped?: true;
  noAnswer?: boolean;
  failure?: { code: string };
  attachments?: string[];
  input?: Record<string, unknown>;
}

export type NewAnswer = NewMessage & { task: string };

export interface AppendedAnswer {
  message: Message;
  inserted: boolean;
}

export const answersTask = (task: string) => (m: Pick<Message, 'role' | 'task'>) =>
  m.role !== 'user' && m.task === task;

export interface Page {
  pageSize: number;
  pageIndex: number;
  tags?: string[];
  /** A project's threads, `null` for threads in no project, left out for every thread. */
  project?: string | null;
}

export interface ConversationChanges {
  topic?: string;
  tags?: string[];
  /** Only the server sets it, after finding the project owned by the caller; `null` moves out. */
  project?: string | null;
}

export interface ConversationStore {
  create(owner: Owner, input: NewConversation): Promise<Conversation>;
  list(owner: Owner, page: Page): Promise<{ conversations: Conversation[]; total: number }>;
  get(owner: Owner, id: string): Promise<Conversation | undefined>;
  messages(owner: Owner, id: string): Promise<Message[] | undefined>;
  update(owner: Owner, id: string, changes: ConversationChanges): Promise<Conversation | undefined>;
  append(owner: Owner, id: string, message: NewMessage): Promise<Message | undefined>;
  appendAnswer(owner: Owner, id: string, answer: NewAnswer): Promise<AppendedAnswer | undefined>;
  delete(owner: Owner, id: string): Promise<boolean>;
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export const nanoId = () => [...randomBytes(21)].map((b) => alphabet[b & 63]).join('');

export const normalizeTags = (tags: unknown): string[] => {
  const list = tags === undefined || tags === null ? [] : Array.isArray(tags) ? tags : [tags];
  return [
    ...new Set(
      list
        .map((t) => (t === null || t === undefined ? '' : String(t).trim()))
        .filter((t) => t.length > 0),
    ),
  ];
};

export const hasTags = (conversation: { tags: string[] }, required: string[] = []) =>
  required.every((t) => conversation.tags.includes(t));

export const inProject = (conversation: { project?: string }, wanted: Page['project']) =>
  wanted === undefined || (conversation.project ?? null) === wanted;

export const defaultTopic = 'Ny tråd';

export const conversationSeedPrompt = 'Answer the questions in this conversation.';

export const seedMessages = (filterValue: unknown): NewMessage[] => [
  { role: 'system', text: conversationSeedPrompt },
  ...(filterValue === undefined || filterValue === null ? [] : [{ text: '', filterValue }]),
];

export class InMemoryConversationStore implements ConversationStore {
  readonly #conversations = new Map<string, Conversation>();
  readonly #messages = new Map<string, Message[]>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async create(owner: Owner, input: NewConversation): Promise<Conversation> {
    const created = this.now();
    const conversation: Conversation = {
      id: nanoId(),
      tenant: owner.tenant,
      owner: owner.user,
      userId: input.userId,
      agentId: input.agentId,
      topic: input.topic ?? defaultTopic,
      tags: normalizeTags(input.tags),
      created,
    };
    this.#conversations.set(conversation.id, conversation);
    const seeded: Message[] = [];
    for (const [i, seed] of seedMessages(input.filterValue).entries())
      seeded.push(this.#message(seed, created + i, seeded.at(-1)?.id));
    this.#messages.set(conversation.id, seeded);
    return structuredClone(conversation);
  }

  async list(owner: Owner, page: Page) {
    const mine = [...this.#conversations.values()]
      .filter((c) => this.#owns(owner, c) && hasTags(c, page.tags) && inProject(c, page.project))
      .sort((a, b) => b.created - a.created);
    const start = page.pageSize * page.pageIndex;
    return {
      conversations: structuredClone(mine.slice(start, start + page.pageSize)),
      total: mine.length,
    };
  }

  async get(owner: Owner, id: string) {
    const found = this.#find(owner, id);
    return found && structuredClone(found);
  }

  async messages(owner: Owner, id: string) {
    if (!this.#find(owner, id)) return undefined;
    return structuredClone(this.#messages.get(id) ?? []);
  }

  async update(owner: Owner, id: string, changes: ConversationChanges) {
    const found = this.#find(owner, id);
    if (!found) return undefined;
    if (changes.topic !== undefined) found.topic = changes.topic;
    if (changes.tags !== undefined) found.tags = normalizeTags(changes.tags);
    if (changes.project === null) delete found.project;
    else if (changes.project !== undefined) found.project = changes.project;
    return structuredClone(found);
  }

  async append(owner: Owner, id: string, message: NewMessage) {
    if (!this.#find(owner, id)) return undefined;
    const list = this.#messages.get(id) ?? [];
    const last = list.at(-1)?.created ?? 0;
    const parentId = message.parentId ?? activeLeaf(list)?.id;
    if (parentId !== undefined && !list.some((m) => m.id === parentId))
      throw new Error(`no message ${parentId} in the conversation`);
    const stored = this.#message(message, Math.max(this.now(), last + 1), parentId);
    list.push(stored);
    this.#messages.set(id, list);
    return structuredClone(stored);
  }

  async appendAnswer(owner: Owner, id: string, answer: NewAnswer) {
    if (!this.#find(owner, id)) return undefined;
    const kept = this.#messages.get(id)?.find(answersTask(answer.task));
    if (kept) return { message: structuredClone(kept), inserted: false };
    const message = await this.append(owner, id, answer);
    return message && { message, inserted: true };
  }

  async delete(owner: Owner, id: string) {
    if (!this.#find(owner, id)) return false;
    this.#conversations.delete(id);
    this.#messages.delete(id);
    return true;
  }

  #owns(owner: Owner, c: Conversation) {
    return c.tenant === owner.tenant && c.owner === owner.user;
  }

  #find(owner: Owner, id: string) {
    const found = this.#conversations.get(id);
    return found && this.#owns(owner, found) ? found : undefined;
  }

  #message(input: NewMessage, created: number, parentId?: string): Message {
    return {
      id: nanoId(),
      ...(input.role === undefined ? {} : { role: input.role }),
      text: input.text,
      created,
      tags: normalizeTags(input.tags),
      ...(input.filterValue === undefined ? {} : { filterValue: input.filterValue }),
      chunks: input.chunks ?? [],
      ...(input.sources?.length ? { sources: input.sources } : {}),
      ...(input.markers?.length ? { markers: input.markers } : {}),
      ...(input.figures?.length ? { figures: input.figures } : {}),
      ...(input.plan ? { plan: input.plan } : {}),
      ...(input.followUps?.length ? { followUps: input.followUps } : {}),
      ...(input.diagnostics === undefined ? {} : { diagnostics: input.diagnostics }),
      ...(input.task === undefined ? {} : { task: input.task }),
      ...(input.stopped ? { stopped: true as const } : {}),
      ...(input.noAnswer ? { noAnswer: true } : {}),
      ...(input.failure ? { failure: { code: input.failure.code } } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.input ? { input: input.input } : {}),
      ...(parentId === undefined ? {} : { parentId }),
    };
  }
}
