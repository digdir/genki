import type { ConversionUnit } from '@genai/port-knowledge';
import { splitIntoChunksByHeaders } from './chunking.js';
import { partsSectionChunks } from './parts-section.js';
import { textLayerParts } from './text-layer-parts.js';

/** The longest piece a document is cut into for a private search, in characters (#1170, #1309). */
export const documentPieceLength = 4000;

/** A file's text as it was read: a PDF's on every page, a Word or text file's with none. */
export interface DocumentText {
  text: string;
  page?: number | undefined;
}

/** A piece for the search: its top line, a blank line, its text; and the page its text starts on. */
export interface DocumentPiece {
  text: string;
  page?: number;
  /** The headings the piece sits under, outermost first, which its card is titled by (#1377). */
  headingPath?: string[];
}

/**
 * A section's text in slices of at most `max` characters, cut at the last space before the limit
 * when there is one: the section chunker keeps a part longer than its limit whole (#1170).
 */
const slicesOf = (text: string, max: number): string[] => {
  const slices: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const at = space > max / 2 ? space : max;
    slices.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return rest ? [...slices, rest] : slices;
};

/**
 * A chunk's first unit as its page, only when the units are pages: a Word or markdown file's units
 * are sections, which no reader can turn to as a page (#1524).
 */
const pageOf = (units: readonly ConversionUnit[], unit: number | undefined) =>
  units.some((u) => u.kind === 'page') ? unit : undefined;

/** A section of a file for citing it in the prompt: its text, heading path and start page (#1377). */
export interface DocumentSection {
  text: string;
  headingPath: string[];
  page?: number;
}

/**
 * A file read with parts, such as a PDF Docling read or a Word file (#1524), cut by section from
 * them as a searched file is (#1309), for citing it when it goes whole into the prompt (#1377): no
 * top line, since the card shows the heading path. Parts with no body text give none, so the file
 * is cited as before.
 */
export const documentSectionsOf = (units: readonly ConversionUnit[]): DocumentSection[] =>
  partsSectionChunks(units, { splitMaxLength: documentPieceLength })
    .filter((chunk) => chunk.text.trim() !== '')
    .flatMap((chunk) =>
      slicesOf(chunk.text, documentPieceLength).map((slice) => {
        const page = pageOf(units, chunk.pageFrom);
        return {
          text: slice,
          headingPath: [...chunk.headingPath],
          ...(page === undefined ? {} : { page }),
        };
      }),
    );

/** The top line «label > heading path», or the text alone when there is neither. */
const withTopLine = (line: string[], text: string) =>
  line.length > 0 ? `${line.join(' > ')}\n\n${text}` : text;

/**
 * A file cut for a private search (#1170 Q17 to Q19, #1309): by section from its conversion parts
 * when the read gave any with body text, whatever the format; a PDF read without parts a page at a time;
 * a file with neither, Word or text today, at its Markdown headings. Every piece starts with the
 * line «label > heading path»: a conversation file's label is its name, a kept document has none,
 * since it is cited as «Eget dokument» and never by its name. A piece keeps the page it starts on.
 */
export const documentPiecesOf = (
  texts: readonly DocumentText[],
  options: { units?: readonly ConversionUnit[]; label?: string } = {},
): DocumentPiece[] => {
  const label = options.label === undefined ? [] : [options.label];
  const pieces = (units: readonly ConversionUnit[], page?: number) =>
    partsSectionChunks(units, { splitMaxLength: documentPieceLength })
      .filter((chunk) => chunk.text.trim() !== '')
      .flatMap((chunk) =>
        slicesOf(chunk.text, documentPieceLength).map((slice) => {
          const at = page ?? pageOf(units, chunk.pageFrom);
          return {
            text: withTopLine([...label, ...chunk.headingPath], slice),
            ...(at === undefined ? {} : { page: at }),
            ...(chunk.headingPath.length > 0 ? { headingPath: [...chunk.headingPath] } : {}),
          };
        }),
      );
  // Parts with no body text, only running headers or no parts at all, give no pieces: the pages
  // the reading gave are cut instead, so such a file is never refused for having no text.
  const fromUnits = options.units ? pieces(options.units) : [];
  if (fromUnits.length > 0) return fromUnits;
  // A PDF's reading has a page on every part. Read by its text layer it has no headings, so each
  // page is cut on its own and never joined with the next: a piece cites its own page (#1309 Q7).
  if (texts.length > 0 && texts.every((t) => (t.page ?? 0) > 0))
    return texts.flatMap((t) => pieces(textLayerParts([t.text]), t.page));
  // A file with no parts, Word or text, is cut at its headings (#1170 Q18).
  const text = texts.map((t) => t.text).join('\n\n');
  return splitIntoChunksByHeaders({ minimumLength: 1, splitMaxLength: documentPieceLength }, text)
    .filter((chunk) => chunk.content.trim() !== '')
    .map((chunk) => {
      const path = [...chunk.metadata.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, heading]) => heading);
      return {
        text: withTopLine([...label, ...path], chunk.content),
        ...(path.length > 0 ? { headingPath: path } : {}),
      };
    });
};
