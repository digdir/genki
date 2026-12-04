import type { Input } from '@genai/contracts';
import { untrustedData } from '@genai/port-model';
import type { Chunk } from './workspace.js';

export const attachedMeta = 'attached';
/** A conversation file too big for the prompt: named to the model, which searches it (#1170). */
export const searchedMeta = 'searched';

const chunkChars = 3000;
/** The attached text the playground's run may carry; a question's files have their own budget (#1170). */
export const attachedTextLimit = 100_000;

/**
 * The attached files' text, every character of it: the intake gives whole only files that fit the
 * question's budget and has the rest searched, so a file is never cut short here (#1170).
 */
export const attachedChunks = (input: Input): Chunk[] => {
  // A PDF comes as one part a page, all with the file's sha256: positions run on across its pages.
  const positions = new Map<string, number>();
  return (input.parts ?? []).flatMap((part, n) => {
    if (part.meta?.[attachedMeta] !== true || part.body.kind !== 'text') return [];
    const name = typeof part.meta.name === 'string' ? part.meta.name : `document-${n + 1}`;
    const id = typeof part.meta.sha256 === 'string' ? part.meta.sha256 : String(n);
    const page = typeof part.meta.page === 'number' ? part.meta.page : undefined;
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
        ? [part.meta.name]
        : [],
    ),
  ),
];

export const attachedNote = (chunks: Chunk[], answerTool: boolean, input?: Input) => {
  const searched = searchedNames(input);
  const searchedLead = searched.length
    ? `\n\nThese documents of the conversation are too long to read whole, so their text is not given here: ${searched.join(', ')}. They are searched with the other sources: search them to answer from them, and say which of them you searched.`
    : '';
  return searchedLead + wholeNote(chunks, answerTool);
};

const wholeNote = (chunks: Chunk[], answerTool: boolean) => {
  const names = [...new Set(chunks.map((c) => c.title ?? ''))].filter(Boolean);
  if (!names.length) return '';
  const lead = `\n\nThe user attached these documents to the question: ${names.join(', ')}.`;
  if (answerTool)
    return `${lead} They are given to generate_response as sources; use them and cite them like other sources.`;
  const texts = new Map<string, { title: string; text: string }>();
  for (const c of chunks) {
    const doc = texts.get(c.document ?? c.chunkId) ?? { title: c.title ?? '', text: '' };
    texts.set(c.document ?? c.chunkId, { ...doc, text: doc.text + c.content });
  }
  const documents = [...texts.values()].map((d) =>
    untrustedData('attached-document', d.text, { title: d.title }),
  );
  return `${lead} Their text follows; use it to answer.\n\n${documents.join('\n\n')}`;
};
