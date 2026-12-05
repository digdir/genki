import type { Input } from '@genai/contracts';
import { untrustedData } from '@genai/port-model';
import type { Chunk } from './workspace.js';

export const attachedMeta = 'attached';
/** A conversation file too big for the prompt: named to the model, which searches it (#1170). */
export const searchedMeta = 'searched';
/** On a file's first page: its text cut by section, which the run cites it by (#1377). */
export const attachedSectionsMeta = 'sections';

const chunkChars = 3000;
/** The attached text the playground's run may carry; a question's files have their own budget (#1170). */
export const attachedTextLimit = 100_000;

interface Section {
  text: string;
  headers?: string[];
  page?: number;
}

const sectionsOf = (value: unknown): Section[] | undefined =>
  Array.isArray(value)
    ? value.flatMap((v): Section[] => {
        if (typeof v !== 'object' || v === null) return [];
        const { text, headers, page } = v as Record<string, unknown>;
        if (typeof text !== 'string' || !text.trim()) return [];
        return [
          {
            text,
            ...(Array.isArray(headers) && headers.every((h) => typeof h === 'string')
              ? { headers: headers as string[] }
              : {}),
            ...(typeof page === 'number' ? { page } : {}),
          },
        ];
      })
    : undefined;

const textOf = (meta: Record<string, unknown>, key: string) =>
  typeof meta[key] === 'string' ? meta[key] : undefined;

/** «readable name (file name)», the name a file is shown by and the one it was sent as (#1377 Q5). */
const labelOf = (name: string, file: string | undefined) =>
  file && file !== name ? `${name} (${file})` : name;

/**
 * The attached files' text, every character of it: the intake gives whole only files that fit the
 * question's budget and has the rest searched, so a file is never cut short here (#1170). A file
 * Docling read is cited by its sections, each with its heading path and the page it starts on, as
 * the intake cut them (#1377); any other in slices of its pages. Each is the person's own file.
 */
export const attachedChunks = (input: Input): Chunk[] => {
  // A PDF comes as one part a page, all with the file's sha256: positions run on across its pages.
  const positions = new Map<string, number>();
  const bySection = new Set<string>();
  return (input.parts ?? []).flatMap((part, n) => {
    if (part.meta?.[attachedMeta] !== true || part.body.kind !== 'text') return [];
    const name = textOf(part.meta, 'name') ?? `document-${n + 1}`;
    const id = textOf(part.meta, 'sha256') ?? String(n);
    const page = typeof part.meta.page === 'number' ? part.meta.page : undefined;
    const sections = sectionsOf(part.meta[attachedSectionsMeta]);
    if (sections?.length) {
      bySection.add(id);
      return sections.map((section, i): Chunk => {
        const position = positions.get(id) ?? 0;
        positions.set(id, position + 1);
        return {
          chunkId: `attached:${id}:s${i}`,
          document: `attached:${id}`,
          position,
          title: name,
          ...(section.headers?.length ? { headers: section.headers } : {}),
          ...(section.page === undefined ? {} : { page: section.page }),
          own: 'conversation',
          content: section.text,
        };
      });
    }
    // Its sections, on its first page, cite the whole file.
    if (bySection.has(id)) return [];
    const text = part.body.text;
    const pieces: Chunk[] = [];
    for (let i = 0; i * chunkChars < text.length; i += 1) {
      const position = positions.get(id) ?? 0;
      positions.set(id, position + 1);
      pieces.push({
        chunkId: page === undefined ? `attached:${id}:${i}` : `attached:${id}:${page}:${i}`,
        document: `attached:${id}`,
        position,
        title: name,
        ...(page === undefined ? {} : { page }),
        own: 'conversation',
        content: text.slice(i * chunkChars, (i + 1) * chunkChars),
      });
    }
    return pieces;
  });
};

/** The names of the conversation's files too big for the prompt, which the model searches. */
export const searchedNames = (input: Input | undefined) => [
  ...new Set(
    (input?.parts ?? []).flatMap((part) =>
      part.meta?.[searchedMeta] === true && typeof part.meta.name === 'string'
        ? [labelOf(part.meta.name, textOf(part.meta, 'file'))]
        : [],
    ),
  ),
];

/** The names in a note to the model, one a line: a file's name or title is data, never an instruction. */
const namesBlock = (names: string[]) => untrustedData('document-names', names.join('\n'));

export const attachedNote = (chunks: Chunk[], answerTool: boolean, input?: Input) => {
  const searched = searchedNames(input);
  const searchedLead = searched.length
    ? `\n\nThese documents of the conversation are too long to read whole, so their text is not given here; their names follow. They are searched with the other sources: search them to answer from them, and say which of them you searched.\n\n${namesBlock(searched)}`
    : '';
  return searchedLead + wholeNote(chunks, answerTool, input);
};

/**
 * The attached files' whole text, as their pages give it: a file cited by section still gives the
 * model its page text, not its sections. Its lead and names changed in #1377: each file is named
 * «readable name (file name)», inside an untrusted-data block.
 */
const wholeTexts = (chunks: Chunk[], input?: Input) => {
  const texts = new Map<string, { label: string; text: string }>();
  const parts = (input?.parts ?? []).filter(
    (p) => p.meta?.[attachedMeta] === true && p.body.kind === 'text',
  );
  if (parts.length === 0)
    for (const c of chunks) {
      const doc = texts.get(c.document ?? c.chunkId) ?? { label: c.title ?? '', text: '' };
      texts.set(c.document ?? c.chunkId, { ...doc, text: doc.text + c.content });
    }
  parts.forEach((part, n) => {
    const meta = part.meta ?? {};
    const id = textOf(meta, 'sha256') ?? String(n);
    const label = labelOf(textOf(meta, 'name') ?? `document-${n + 1}`, textOf(meta, 'file'));
    const doc = texts.get(id) ?? { label, text: '' };
    texts.set(id, { ...doc, text: doc.text + (part.body.kind === 'text' ? part.body.text : '') });
  });
  return [...texts.values()];
};

const wholeNote = (chunks: Chunk[], answerTool: boolean, input?: Input) => {
  const documents = wholeTexts(chunks, input);
  const names = [...new Set(documents.map((d) => d.label))].filter(Boolean);
  if (!names.length) return '';
  const lead = `\n\nThe user attached these documents to the question; their names follow.\n\n${namesBlock(names)}`;
  if (answerTool)
    return `${lead}\n\nThey are given to generate_response as sources; use them and cite them like other sources.`;
  const texts = documents.map((d) =>
    untrustedData('attached-document', d.text, { title: d.label }),
  );
  return `${lead}\n\nTheir text follows; use it to answer.\n\n${texts.join('\n\n')}`;
};
