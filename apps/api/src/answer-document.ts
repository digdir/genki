import {
  defaultTopic,
  type ConversationStore,
  type Message,
  type Owner,
} from '@genai/conversations';

export interface FoundAnswer {
  message: Message;
  topic: string;
  question?: string;
}

export interface AnswerReference {
  labels: string[];
  title: string;
  pages: number[];
  year?: number;
  url?: string;
}

export interface AnswerDocument {
  title: string;
  body: string;
  references: AnswerReference[];
}

export interface AnswerWords {
  sources: string;
  page: (page: number) => string;
  untitled: string;
}

export interface Inline {
  text: string;
  bold?: true;
  italic?: true;
  code?: true;
  note?: true;
  href?: string;
}

export type Block =
  | { kind: 'heading'; level: number; inlines: Inline[] }
  | { kind: 'paragraph'; inlines: Inline[] }
  | { kind: 'item'; marker: string; depth: number; inlines: Inline[] }
  | { kind: 'quote'; inlines: Inline[] }
  | { kind: 'code'; lines: string[] }
  | { kind: 'table'; rows: Inline[][][] };

export const answerTitleMax = 200;

export const answerRenderMax = 200_000;

export const answerTableLimits = { columns: 30, cells: 5000 } as const;

export const answerIn = async (
  store: ConversationStore,
  owner: Owner,
  conversation: string,
  task: string,
): Promise<FoundAnswer | undefined> => {
  const thread = await store.get(owner, conversation);
  const messages = thread && (await store.messages(owner, conversation));
  if (!thread || !messages) return undefined;
  const message = messages.findLast(
    (m) => m.role === 'assistant' && m.task === task && !m.stopped && !m.failure,
  );
  if (!message?.text.trim()) return undefined;
  const question = messages.find((m) => m.role === 'user' && m.task === task)?.text.trim();
  return { message, topic: thread.topic, ...(question ? { question } : {}) };
};

const yearOf = (date: string | undefined) => {
  const year = date ? new Date(date).getUTCFullYear() : Number.NaN;
  return Number.isNaN(year) ? undefined : year;
};

const safeHref = (url: string | undefined) =>
  url && /^(https?:\/\/|mailto:)[^\s<>"'\\]+$/i.test(url) ? url : undefined;

const referenceOf = (
  labels: string[],
  source: NonNullable<Message['sources']>[number],
  pages: number[],
  url?: string,
): AnswerReference => {
  const year = source.concerned_year ?? yearOf(source.published_at);
  const href = safeHref(url) ?? safeHref(source.url);
  return {
    labels,
    title: source.title.trim(),
    pages,
    ...(year === undefined ? {} : { year }),
    ...(href ? { url: href } : {}),
  };
};

const byLabel = (a: string, b: string) => {
  const x = Number(a);
  const y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
};

const sourceKey = (source: NonNullable<Message['sources']>[number]) =>
  source.document_id ?? source.url ?? source.title.trim();

export const referencesOf = (message: Message): AnswerReference[] => {
  const sources = message.sources ?? [];
  if (message.markers?.length) {
    const grouped = new Map<
      string,
      { source: (typeof sources)[number]; labels: string[]; pages: number[]; url?: string }
    >();
    for (const marker of message.markers.toSorted((a, b) => byLabel(a.marker, b.marker))) {
      const source =
        sources.find((s) => s.excerpts.some((e) => e.chunk_id === marker.chunk_id)) ??
        sources.find((s) => s.document_id !== undefined && s.document_id === marker.document);
      if (!source) continue;
      const excerpt = source.excerpts.find((e) => e.chunk_id === marker.chunk_id);
      const entry = grouped.get(sourceKey(source)) ?? {
        source,
        labels: [],
        pages: [],
        ...(excerpt?.url ? { url: excerpt.url } : {}),
      };
      if (!entry.labels.includes(marker.marker)) entry.labels.push(marker.marker);
      if (excerpt?.page !== undefined && !entry.pages.includes(excerpt.page))
        entry.pages.push(excerpt.page);
      grouped.set(sourceKey(source), entry);
    }
    return [...grouped.values()].map((e) =>
      referenceOf(
        e.labels,
        e.source,
        e.pages.toSorted((a, b) => a - b),
        e.url,
      ),
    );
  }
  return sources.map((source) =>
    referenceOf(source.index === undefined ? [] : [String(source.index)], source, []),
  );
};

const wholeQuestion = (question: string | undefined) => {
  const flat = question?.replace(/\s+/g, ' ').trim();
  if (!flat || flat.length <= answerTitleMax) return flat;
  const cut = flat.slice(0, answerTitleMax - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), answerTitleMax / 2)).trimEnd()}…`;
};

export const answerDocumentOf = (
  found: FoundAnswer,
  words: AnswerWords,
  title?: string,
): AnswerDocument => {
  let body = found.message.text.trim();
  const heading = /^#\s+(.+)(\n|$)/.exec(body);
  const named = found.topic.trim();
  const topic = named === defaultTopic || named.endsWith('…') ? '' : named;
  const chosen = (
    title?.trim() ||
    heading?.[1]?.trim() ||
    topic ||
    wholeQuestion(found.question) ||
    words.untitled
  ).slice(0, answerTitleMax);
  if (heading && heading[1]?.trim() === chosen) body = body.slice(heading[0].length).trim();
  return { title: chosen, body, references: referencesOf(found.message) };
};

export const referenceText = (reference: AnswerReference, words: AnswerWords) =>
  [
    reference.labels.length === 0 ? '' : `[${reference.labels.join(', ')}] `,
    reference.title,
    reference.pages.length === 0 ? '' : `, ${reference.pages.map((p) => words.page(p)).join(', ')}`,
    reference.year === undefined ? '' : ` (${reference.year})`,
    '.',
  ].join('');

export const answerMarkdown = (document: AnswerDocument, words: AnswerWords) =>
  [
    `# ${document.title}`,
    '',
    document.body,
    ...(document.references.length === 0
      ? []
      : [
          '',
          `## ${words.sources}`,
          '',
          ...document.references.map(
            (r) => `- ${referenceText(r, words)}${r.url ? ` <${r.url}>` : ''}`,
          ),
        ]),
    '',
  ].join('\n');

const inlinePattern =
  /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\[\^?(\d+(?:\s*,\s*\d+)*)\]|(?<![\w*])\*(\S(?:.*?\S)?)\*(?![\w*])|(?<!\w)_(\S(?:.*?\S)?)_(?!\w)/g;

export const inlinesOf = (text: string, style: Omit<Inline, 'text'> = {}): Inline[] => {
  const out: Inline[] = [];
  let at = 0;
  for (const match of text.matchAll(inlinePattern)) {
    if (match.index > at) out.push({ ...style, text: text.slice(at, match.index) });
    const [, bold, under, code, label, href, note, star, line] = match;
    if (bold !== undefined || under !== undefined)
      out.push(...inlinesOf(bold ?? under ?? '', { ...style, bold: true }));
    else if (code !== undefined) out.push({ ...style, text: code, code: true });
    else if (label !== undefined) {
      const safe = safeHref(href);
      out.push(...inlinesOf(label, safe ? { ...style, href: safe } : style));
    } else if (note !== undefined)
      out.push({ ...style, text: note.replace(/\s+/g, ''), note: true });
    else out.push(...inlinesOf(star ?? line ?? '', { ...style, italic: true }));
    at = match.index + match[0].length;
  }
  if (at < text.length) out.push({ ...style, text: text.slice(at) });
  return out;
};

const cellsOf = (line: string) =>
  line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());

const tableRule = /^\|[\s:|-]+\|$/;

export const blocksOf = (markdown: string): Block[] => {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let code: string[] | undefined;
  let table: string[][] | undefined;
  let tableLines: string[] = [];
  const flush = () => {
    if (paragraph.length > 0)
      blocks.push({ kind: 'paragraph', inlines: inlinesOf(paragraph.join(' ')) });
    paragraph = [];
    if (table && table.length > 0) {
      const columns = table.reduce((most, row) => Math.max(most, row.length), 0);
      blocks.push(
        columns > answerTableLimits.columns || columns * table.length > answerTableLimits.cells
          ? { kind: 'code', lines: tableLines }
          : { kind: 'table', rows: table.map((row) => row.map((c) => inlinesOf(c))) },
      );
    }
    table = undefined;
    tableLines = [];
  };
  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(raw)) {
      if (code) {
        blocks.push({ kind: 'code', lines: code });
        code = undefined;
      } else {
        flush();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(raw);
      continue;
    }
    const line = raw.trim();
    if (line.startsWith('|')) {
      if (!table) {
        flush();
        table = [];
      }
      tableLines.push(line);
      if (!tableRule.test(line)) table.push(cellsOf(line));
      continue;
    }
    if (table) flush();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    const quote = /^>\s?(.*)$/.exec(line);
    if (!line || /^([-*_]\s*){3,}$/.test(line)) flush();
    else if (heading) {
      flush();
      blocks.push({
        kind: 'heading',
        level: heading[1]?.length ?? 1,
        inlines: inlinesOf(heading[2] ?? ''),
      });
    } else if (item) {
      flush();
      const marker = item[2] ?? '-';
      blocks.push({
        kind: 'item',
        marker: /^\d/.test(marker) ? `${marker.slice(0, -1)}.` : '\u2022',
        depth: Math.min(Math.floor((item[1] ?? '').replace(/\t/g, '  ').length / 2), 4),
        inlines: inlinesOf(item[3] ?? ''),
      });
    } else if (quote) {
      flush();
      blocks.push({ kind: 'quote', inlines: inlinesOf(quote[1] ?? '') });
    } else paragraph.push(line);
  }
  if (code) blocks.push({ kind: 'code', lines: code });
  flush();
  return blocks;
};

export const answerFileName = (title: string, extension: string) => {
  const stem = title
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[\s._-]+$/u, '');
  return `${stem || 'svar'}.${extension}`;
};
