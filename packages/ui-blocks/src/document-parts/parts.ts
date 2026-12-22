import type {
  DocumentPartItem,
  DocumentPartsData,
  DocumentPartsFileItem,
  DocumentPartsUnitItem,
} from './types.js';

/** What a part is called on the page: its stored kind, or what its place says it is. */
export const partNames = [
  'title',
  'section_header',
  'text',
  'list_item',
  'table',
  'document_index',
  'picture',
  'caption',
  'footnote',
  'formula',
  'code',
  'checkbox_selected',
  'checkbox_unselected',
  'page_header',
  'page_footer',
  'pageNumber',
  'wholePage',
  'menu',
  'unknown',
] as const;
export type PartName = (typeof partNames)[number];

const colours: Partial<Record<PartName, string>> = {
  title: 'brand1',
  section_header: 'brand1',
  text: 'info',
  caption: 'info',
  footnote: 'info',
  wholePage: 'info',
  list_item: 'success',
  checkbox_selected: 'success',
  checkbox_unselected: 'success',
  table: 'warning',
  document_index: 'warning',
  picture: 'brand2',
  formula: 'brand2',
  code: 'brand2',
};
/** The Designsystemet colour family of a frame. */
export const colourOf = (name: PartName) => colours[name] ?? 'neutral';

const pageNumber =
  /^[\s|–-]*(?:(?:side|page|s\.|p\.)\s*)?(?:\d{1,4}|[ivxl]{1,7})(?:\s*(?:av|of|\/)\s*\d{1,4})?[\s|–-]*$/i;

export const isFurniture = (part: Pick<DocumentPartItem, 'layer'>) => part.layer !== 'body';

type Box = [number, number, number, number];

/** A box as large as its page is no place: the reader gave the page's text without splitting it. */
const isWhole = (box: Box | undefined) =>
  box !== undefined && box[0] <= 0.01 && box[1] <= 0.01 && box[2] >= 0.99 && box[3] >= 0.99;

export const nameOf = (
  part: Pick<DocumentPartItem, 'kind' | 'layer' | 'text' | 'regions'>,
  source?: DocumentPartsFileItem['source'],
): PartName => {
  // The stored text of a page that has no parts is one part, with no place.
  if (source === 'pages') return 'wholePage';
  if ((part.kind === 'page_header' || part.kind === 'page_footer') && pageNumber.test(part.text))
    return 'pageNumber';
  if (
    part.layer === 'body' &&
    part.kind === 'text' &&
    part.regions.length > 0 &&
    part.regions.every((r) => isWhole(r.box))
  )
    return 'wholePage';
  const place = part.regions[0]?.locator?.value ?? '';
  if (part.layer !== 'body' && place) {
    if (/\bnav\b/.test(place)) return 'menu';
    if (/\bheader\b/.test(place)) return 'page_header';
    if (/\bfooter\b/.test(place)) return 'page_footer';
  }
  return (partNames as readonly string[]).includes(part.kind) ? (part.kind as PartName) : 'unknown';
};

/** What is drawn round: one part, the items of a list, or all of a page that was not split. */
export interface Frame {
  id: string;
  name: PartName;
  parts: DocumentPartItem[];
  /** What stands in the frame: of a part in several places, only the text of this one. */
  text: string;
  /** Absent in a section, which has no page to be placed on. */
  box?: Box;
}

/** The part's text in one of its places, when the stored spans say which. */
const textIn = (
  part: DocumentPartItem,
  region: DocumentPartItem['regions'][number] | undefined,
) => {
  const letters = [...part.text];
  const [from, to] = [region?.start, region?.end];
  if (part.start === null || part.end === null || typeof from !== 'number') return part.text;
  if (typeof to !== 'number' || letters.length !== part.end - part.start) return part.text;
  if (from <= part.start && to >= part.end) return part.text;
  return letters
    .slice(from - part.start, to - part.start)
    .join('')
    .trim();
};

const chunkKey = (part: DocumentPartItem) => part.chunks.map((c) => c.id).join('\n');
const union = (a: Box, b: Box): Box => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];
/** The next item stands under the last one, in the same column. */
const goesOn = (a: Box | undefined, b: Box | undefined) =>
  !a || !b ? a === b : b[1] >= a[1] && b[0] < a[2] && b[2] > a[0];

/** The frames of a page or section, in reading order, with the menu, header and footer only when asked for. */
export const framesOf = (
  unit: DocumentPartsUnitItem,
  furniture: boolean,
  source?: DocumentPartsFileItem['source'],
): Frame[] => {
  const frames: Frame[] = [];
  for (const part of unit.parts) {
    const name = nameOf(part, source);
    if (isFurniture(part) && !furniture && name !== 'pageNumber') continue;
    const here = part.regions.filter((r) => r.unit === unit.unit && r.box);
    const unplaced: Box | undefined = name === 'wholePage' ? [0, 0, 1, 1] : undefined;
    const places = here.length > 0 ? here : [undefined];
    places.forEach((region, i) => {
      const box = region?.box ?? unplaced;
      const text = textIn(part, region);
      const last = frames[frames.length - 1];
      const same = last !== undefined && last.name === name && last.parts[0]?.layer === part.layer;
      const list =
        name === 'list_item' && last && chunkKey(last.parts[0] ?? part) === chunkKey(part);
      if (last && same && (name === 'wholePage' || (list && goesOn(last.box, box)))) {
        if (!last.parts.includes(part)) last.parts.push(part);
        last.text += `\n${text}`;
        if (last.box && box) last.box = union(last.box, box);
        return;
      }
      frames.push({ id: `${part.key}/${i}`, name, parts: [part], text, ...(box ? { box } : {}) });
    });
  }
  return frames;
};

export const chunkIds = (parts: DocumentPartItem[]) =>
  new Set(parts.flatMap((part) => part.chunks.map((chunk) => chunk.id)));

export const shareChunk = (a: DocumentPartItem[], b: DocumentPartItem[]) => {
  const ids = chunkIds(a);
  return b.some((part) => part.chunks.some((chunk) => ids.has(chunk.id)));
};

/** The frames each chunk covers, for the line drawn round them. */
export interface PieceFrame {
  id: string;
  positions: number[];
  frames: Frame[];
  box?: Box;
}

export const piecesOf = (frames: Frame[]): PieceFrame[] => {
  const pieces: PieceFrame[] = [];
  for (const frame of frames) {
    const part = frame.parts[0];
    const key = part ? chunkKey(part) : '';
    if (!part || !key) continue;
    const last = pieces.find((piece) => piece.id === key);
    if (!last) {
      pieces.push({
        id: key,
        positions: part.chunks.map((c) => c.position),
        frames: [frame],
        ...(frame.box ? { box: frame.box } : {}),
      });
      continue;
    }
    last.frames.push(frame);
    if (last.box && frame.box) last.box = union(last.box, frame.box);
  }
  return pieces;
};

export const fileOf = (data: DocumentPartsData): DocumentPartsFileItem | undefined =>
  data.files.find((file) => file.number === data.file);

/** How many chunks the whole document has, over its files. */
export const chunkTotal = (data: DocumentPartsData) =>
  Math.max(0, ...data.files.map((file) => file.positions[1] + 1));

/** Where a frame's parts stand: each place of one part, or per page what a list's items cover. */
export const placesOf = (parts: DocumentPartItem[]) => {
  const regions = parts.flatMap((part) => part.regions);
  if (parts.length < 2) return regions;
  const pages = new Map<number, Box>();
  for (const { unit, box } of regions) {
    const before = pages.get(unit);
    if (box) pages.set(unit, before ? union(before, box) : box);
  }
  return pages.size > 0 ? [...pages].map(([unit, box]) => ({ unit, box })) : regions.slice(0, 1);
};

/** The next read of a page, added to what was read of it before. */
export const joined = (
  before: DocumentPartsUnitItem,
  more: DocumentPartsUnitItem,
): DocumentPartsUnitItem => {
  const parts = new Set(before.parts.map((part) => part.key));
  const chunks = new Set(before.chunks.map((chunk) => chunk.id));
  const after: DocumentPartsUnitItem = {
    ...before,
    parts: [...before.parts, ...more.parts.filter((part) => !parts.has(part.key))],
    chunks: [...before.chunks, ...more.chunks.filter((chunk) => !chunks.has(chunk.id))].sort(
      (a, b) => a.position - b.position,
    ),
  };
  if (more.chunksCut) after.chunksCut = true;
  delete after.next;
  return more.next === undefined ? after : { ...after, next: more.next };
};

/** The stored text of a page or section: its body parts that start there, or its chunks as they are. */
export const rawText = (unit: DocumentPartsUnitItem, source: DocumentPartsFileItem['source']) =>
  source === 'chunks'
    ? unit.chunks.map((chunk) => chunk.text)
    : unit.parts
        .filter((part) => !isFurniture(part) && (part.regions[0]?.unit ?? unit.unit) === unit.unit)
        .map((part) => part.text);

/** A PDF whose bytes are not those the parts were read from. */
export class ChangedPdf extends Error {}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** The bytes, once they are known to be the file genki read the boxes from. */
export const samePdf = async (bytes: Uint8Array<ArrayBuffer>, sha256: string | null) => {
  if (sha256 === null) throw new Error('the file genki read has no stored sha256');
  if (hex(await crypto.subtle.digest('SHA-256', bytes)) !== sha256.toLowerCase())
    throw new ChangedPdf('the PDF is not the one genki read');
  return bytes;
};
