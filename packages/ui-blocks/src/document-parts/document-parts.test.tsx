// @vitest-environment jsdom
import { InLocale } from '@genai/i18n/react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createHash } from 'node:crypto';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPdf } from '../document-view/pdfjs.js';
import { DocumentParts, type DocumentPartsProps } from './DocumentParts.js';
import { en, nb } from './i18n.js';
import { colourOf, framesOf, joined, partNames } from './parts.js';
import type {
  DocumentPartItem,
  DocumentPartsChunkItem,
  DocumentPartsData,
  DocumentPartsFileItem,
  DocumentPartsUnitItem,
} from './types.js';

vi.mock('../document-view/pdfjs.js', () => ({ openPdf: vi.fn() }));
document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};

const stop = vi.fn((_canvas: HTMLCanvasElement) => {});
const draw = vi.fn(async (_page: number, _canvas: HTMLCanvasElement, _width: number) => {});
beforeEach(() => {
  draw.mockReset().mockResolvedValue(undefined);
  vi.mocked(openPdf).mockReset().mockResolvedValue({ draw, stop, close: vi.fn() });
});
afterEach(cleanup);

const bytes = new Uint8Array(new TextEncoder().encode('the PDF genki read'));
const sha256 = createHash('sha256').update(bytes).digest('hex');

type Box = [number, number, number, number];
const part = (
  seq: number,
  kind: string,
  text: string,
  over: Partial<DocumentPartItem> & { box?: Box; on?: number } = {},
): DocumentPartItem => {
  const { box = [0.1, seq / 20, 0.9, seq / 20 + 0.04], on = 1, ...rest } = over;
  return {
    key: String(seq),
    seq,
    kind,
    level: null,
    layer: 'body',
    headingPath: [],
    text,
    start: seq * 100,
    end: seq * 100 + text.length,
    regions: [{ unit: on, box, start: null, end: null }],
    searched: true,
    chunks: [],
    ...rest,
  };
};
const inChunk = (...positions: number[]) =>
  positions.map((position) => ({ id: `c${position}`, position }));
const chunk = (
  position: number,
  parts: DocumentPartItem[] = [],
  over: Partial<DocumentPartsChunkItem> = {},
): DocumentPartsChunkItem => ({
  id: `c${position}`,
  position,
  text: `Teksten i søkebit ${position + 1}`,
  contextLine: null,
  headingPath: ['Mål 3'],
  pageFrom: 1,
  pageTo: 1,
  metadata: {},
  textStart: 0,
  textEnd: 10,
  parts: parts.map(({ key, kind, level, text, regions }) => ({
    key,
    kind,
    level,
    text,
    unit: regions[0]?.unit ?? 1,
  })),
  ...over,
});

const unitOf = (
  parts: DocumentPartItem[],
  chunks: DocumentPartsChunkItem[] = [],
  over: Partial<DocumentPartsUnitItem> = {},
): DocumentPartsUnitItem => ({
  unit: 1,
  kind: 'page',
  label: null,
  width: 600,
  height: 800,
  parts,
  chunks,
  ...over,
});
const pdfFile = (over: Partial<DocumentPartsFileItem> = {}): DocumentPartsFileItem => ({
  number: 1,
  sha256,
  source: 'index',
  conversion: {
    converter: 'docling',
    version: '2.146.0',
    derivation: 'docling-parts',
    derivationVersion: 3,
  },
  units: 1,
  unitKind: 'page',
  parts: 143,
  chunks: 9,
  positions: [0, 8],
  pdf: { available: true },
  ...over,
});

const open = (
  units: DocumentPartsUnitItem[],
  file: Partial<DocumentPartsFileItem> = {},
  over: Partial<DocumentPartsProps> = {},
  chunking?: DocumentPartsData['chunking'],
) => {
  const files = [pdfFile({ units: units.length, ...file })];
  const load = vi.fn(async ({ unit }: { unit: number }): Promise<DocumentPartsData> => {
    const read = units[unit - 1];
    return {
      files,
      file: 1,
      ...(chunking ? { chunking } : {}),
      ...(read ? { unit: { ...read, unit } } : {}),
    };
  });
  const loadPdf = vi.fn(async () => new Uint8Array(bytes));
  render(
    <DocumentParts
      title="Tildelingsbrev 2025"
      facts={[]}
      load={load}
      loadPdf={loadPdf}
      onClose={() => {}}
      {...over}
    />,
  );
  return { load, loadPdf };
};
const frame = (name: string | RegExp) =>
  waitFor(() => {
    const page = document.querySelector<HTMLElement>('.uib-document-parts-page');
    return within(page ?? document.body).getByRole('button', { name });
  });
const panel = () => screen.getByRole('complementary', { name: 'Detaljer' });
const summary = (name: string) => within(panel()).getByText(name);
const openRaw = async (name: string) => {
  const details = summary(name).closest('details, u-details') as HTMLDetailsElement;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
  });
  return details;
};
const pressed = () =>
  screen
    .getAllByRole('button', { pressed: true })
    .map((button) => button.getAttribute('aria-label') ?? '');
const mates = () =>
  [...document.querySelectorAll('[data-mate] button')].map((b) => b.getAttribute('aria-label'));

const heading = part(1, 'section_header', 'Oppdrag under mål 3.1', {
  level: 2,
  headingPath: ['Mål 3'],
  chunks: inChunk(3),
});
const paragraph = part(2, 'text', 'Digdir skal rapportere.', { chunks: inChunk(3) });

describe('the parts drawn on a PDF', () => {
  it('draws a frame and a label for each part on the PDF’s page', async () => {
    open([unitOf([heading, paragraph], [chunk(3, [heading, paragraph])])]);
    const item = (await frame('Overskrift, nivå 2: Oppdrag under mål 3.1')).closest('li');
    expect(item?.style.left).toBe('10%');
    expect(item?.style.top).toBe('5%');
    expect(item?.style.width).toBe('80%');
    expect(item?.textContent).toBe('Overskrift');
    expect(await frame('Avsnitt: Digdir skal rapportere.')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Side 1 i Tildelingsbrev 2025' })).toBeTruthy();
    expect(draw).toHaveBeenCalledWith(1, expect.any(HTMLCanvasElement), expect.any(Number));
  });

  it('a paragraph across a page break is framed on both pages', async () => {
    const across = part(3, 'text', 'Et avsnitt over to sider.', {
      regions: [
        { unit: 1, box: [0.1, 0.9, 0.9, 0.95], start: 0, end: 10 },
        { unit: 2, box: [0.1, 0.05, 0.9, 0.1], start: 10, end: 25 },
      ],
      chunks: inChunk(0),
    });
    open([unitOf([across], [chunk(0, [across])]), unitOf([across], [chunk(0, [across])])]);
    const name = 'Avsnitt: Et avsnitt over to sider.';
    expect((await frame(name)).closest('li')?.style.top).toBe('90%');
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    await waitFor(async () => expect((await frame(name)).closest('li')?.style.top).toBe('5%'));
  });

  it('neighbouring list items share one frame', async () => {
    const items = [
      part(1, 'list_item', 'Første punkt', { chunks: inChunk(0) }),
      part(2, 'list_item', 'Andre punkt', { chunks: inChunk(0) }),
    ];
    const later = part(4, 'list_item', 'Et punkt i neste liste', { chunks: inChunk(0) });
    open([unitOf([...items, { ...paragraph, seq: 3, key: '3' }, later])]);
    const list = await frame('Liste: Første punkt Andre punkt');
    expect(list.closest('li')?.style.height).toMatch(/^9(\.0+\d*)?%$/);
    expect(await frame('Liste: Et punkt i neste liste')).toBeTruthy();
    expect(within(panel()).getByText('Liste 2')).toBeTruthy();
    fireEvent.click(list);
    expect(within(panel()).getByText('list_item (2 deler)')).toBeTruthy();
    expect(within(panel()).getByText('1 til 2')).toBeTruthy();
  });

  it('every stored kind has a bokmål and an English label', async () => {
    const { partKinds } = await import('../../../port-knowledge/src/parts.js');
    expect(partKinds.filter((kind) => !(partNames as readonly string[]).includes(kind))).toEqual(
      [],
    );
    for (const name of partNames) {
      expect(nb.documentParts[`name_${name}`], name).toBeTruthy();
      expect(en.documentParts[`name_${name}`], name).toBeTruthy();
      expect(colourOf(name)).toBeTruthy();
    }
  });

  it('a header or footer that reads as a page number is labelled Sidetall', async () => {
    const at = { layer: 'furniture', searched: false };
    open([
      unitOf([
        part(0, 'page_header', 'Tildelingsbrev 2025', at),
        paragraph,
        part(8, 'page_footer', 'Side 4 av 12', at),
        part(9, 'page_footer', '4', at),
        part(10, 'page_footer', 'Digdir', at),
      ]),
    ]);
    expect(await frame('Sidetall: Side 4 av 12')).toBeTruthy();
    expect(await frame('Sidetall: 4')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Topptekst/ })).toBeNull();
    fireEvent.click(screen.getByLabelText('Vis meny, topp og bunn'));
    expect(await frame('Topptekst: Tildelingsbrev 2025')).toBeTruthy();
    expect(await frame('Bunntekst: Digdir')).toBeTruthy();
  });

  it('a PDF read only as text is one part, Hele siden, and says it was not split', async () => {
    open([unitOf([part(0, 'text', 'Høringssvar', { box: [0, 0, 1, 1] })])]);
    expect(await frame('Hele siden: Høringssvar')).toBeTruthy();
    expect(screen.getByText(/genki leste bare teksten i denne PDF-en/)).toBeTruthy();
    cleanup();
    // The stored text of a page without parts has no box at all.
    const bare = part(0, 'text', 'Andre side.', {
      regions: [{ unit: 1, start: null, end: null }],
    });
    delete bare.searched;
    open([unitOf([bare])], { source: 'pages' });
    expect((await frame('Hele siden: Andre side.')).closest('li')?.style.height).toBe('100%');
  });

  it('a name the margin has no room for stands over its frame, not over what is beside the page', async () => {
    open([
      unitOf([
        part(0, 'text', 'Hele bredden', { box: [0, 0, 1, 0.2] }),
        part(1, 'text', 'Med marg', { box: [0.1, 0.3, 0.9, 0.4] }),
        part(2, 'document_index', 'Langt navn', { box: [0.1, 0.5, 0.9, 0.6] }),
      ]),
    ]);
    await screen.findByRole('button', { name: /Hele bredden/ });
    const places = [...document.querySelectorAll('.uib-document-parts-frame')].map((frame) =>
      frame.getAttribute('data-name-place'),
    );
    expect(places).toEqual(['inside', null, 'above']);
  });

  it('a picture that fills the page is still a picture', async () => {
    open([unitOf([part(0, 'picture', '', { box: [0, 0, 1, 1] })])]);
    await frame(/^Bilde/);
    expect(screen.queryByText(/leste bare teksten/)).toBeNull();
  });

  it('draws only the page in view of a PDF with hundreds of pages', async () => {
    const pages = Array.from({ length: 600 }, (_, i) => unitOf([part(i, 'text', `Avsnitt ${i}`)]));
    const { load, loadPdf } = open(
      pages.map((u) => ({
        ...u,
        parts: u.parts.map((p) => ({
          ...p,
          regions: [
            { unit: Number(p.key) + 1, box: [0.1, 0.1, 0.9, 0.2] as Box, start: null, end: null },
          ],
        })),
      })),
    );
    await frame('Avsnitt: Avsnitt 0');
    expect(load).toHaveBeenCalledTimes(1);
    expect(draw.mock.calls.map(([page]) => page)).toEqual([1]);
    const input = screen.getByLabelText('Side');
    fireEvent.change(input, { target: { value: '412' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await frame('Avsnitt: Avsnitt 411');
    expect(load.mock.calls.map(([place]) => place.unit)).toEqual([1, 412]);
    expect(draw.mock.calls.map(([page]) => page)).toEqual([1, 412]);
    expect(loadPdf).toHaveBeenCalledTimes(1);
  });

  it('shows a part that has no place under the page', async () => {
    const lost = part(5, 'text', 'Uten boks', { regions: [] });
    open([unitOf([paragraph, lost])]);
    await frame('Avsnitt: Digdir skal rapportere.');
    expect(screen.getByRole('list', { name: 'Deler uten plass på siden' }).textContent).toContain(
      'Uten boks',
    );
  });
});

describe('a PDF that is not drawn', () => {
  const blank = async () => {
    const item = (await frame('Avsnitt: Digdir skal rapportere.')).closest('li');
    expect(item?.textContent).toContain('Digdir skal rapportere.');
    expect(draw).not.toHaveBeenCalled();
    return document.querySelector<HTMLElement>('[data-blank]');
  };

  it.each([
    ['owner-only', /bare de kan se den/],
    ['not-kept', /ikke tatt vare på/],
    ['not-listed', /ingen adresse/],
    ['too-large', /for stor/],
  ])(
    'a PDF that cannot be fetched is a blank page of the right size with each part’s text in its box, and says why (%s)',
    async (reason, why) => {
      const { loadPdf } = open([unitOf([paragraph])], { pdf: { available: false, reason } });
      expect((await blank())?.style.aspectRatio).toMatch(/^0\.75/);
      expect(screen.getByText(why).textContent).toContain('blank side');
      expect(loadPdf).not.toHaveBeenCalled();
    },
  );

  it('a PDF whose bytes changed since conversion is not drawn under the old boxes', async () => {
    const loadPdf = async () => new Uint8Array([1, 2, 3]);
    open([unitOf([paragraph])], {}, { loadPdf });
    await blank();
    expect(screen.getByText(/endret siden genki leste den/)).toBeTruthy();
    expect(openPdf).not.toHaveBeenCalled();
  });

  it('a PDF that is refused, or that fails, says so and can be tried again', async () => {
    const loadPdf = vi
      .fn<DocumentPartsProps['loadPdf']>()
      .mockRejectedValueOnce(new Error('502'))
      .mockRejectedValueOnce(Object.assign(new Error('413'), { reason: 'too-large' }));
    open([unitOf([paragraph])], {}, { loadPdf });
    await blank();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(await screen.findByText(/for stor/)).toBeTruthy();
  });

  it('one page that cannot be drawn is blank alone, and can be tried again', async () => {
    draw.mockImplementation(async (page) => {
      if (page === 1) throw new Error('broken');
    });
    open([unitOf([paragraph]), unitOf([part(9, 'text', 'Neste side.', { on: 2 })])]);
    expect(await screen.findByText(/PDF-en kan ikke tegnes her/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    await frame('Avsnitt: Neste side.');
    expect(screen.getByRole('img', { name: 'Side 2 i Tildelingsbrev 2025' })).toBeTruthy();
    expect(screen.queryByText(/PDF-en kan ikke tegnes her/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Forrige' }));
    draw.mockResolvedValue(undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Prøv igjen' }));
    expect(await screen.findByRole('img', { name: 'Side 1 i Tildelingsbrev 2025' })).toBeTruthy();
  });

  it('stops drawing a page the reader has left', async () => {
    draw.mockImplementation(() => new Promise(() => {}));
    open([unitOf([paragraph]), unitOf([part(9, 'text', 'Neste side.', { on: 2 })])]);
    await waitFor(() => expect(draw).toHaveBeenCalledTimes(1));
    const [, left] = draw.mock.calls[0] ?? [];
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    await waitFor(() => expect(stop).toHaveBeenCalledWith(left));
  });

  it('a paragraph across a page break has on each blank page the text that stands there', async () => {
    const text = 'Først på siden. Så på neste.';
    const long = part(2, 'text', text, {
      start: 200,
      end: 200 + text.length,
      regions: [
        { unit: 1, box: [0.1, 0.9, 0.9, 0.95], start: 200, end: 215 },
        { unit: 2, box: [0.1, 0.05, 0.9, 0.1], start: 216, end: 200 + text.length },
      ],
    });
    open([unitOf([long]), unitOf([long])], { pdf: { available: false, reason: 'not-kept' } });
    const drawn = async () =>
      (await frame(/^Avsnitt/)).closest('li')?.querySelector('.uib-document-parts-text')
        ?.textContent;
    expect(await drawn()).toBe('Først på siden.');
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    await waitFor(async () => expect(await drawn()).toBe('Så på neste.'));
  });

  it('a page pdf.js cannot draw becomes the blank page', async () => {
    draw.mockRejectedValue(new Error('broken'));
    open([unitOf([paragraph])]);
    expect(await screen.findByText(/PDF-en kan ikke tegnes her/)).toBeTruthy();
    expect((await frame('Avsnitt: Digdir skal rapportere.')).closest('li')?.textContent).toContain(
      'Digdir skal rapportere.',
    );
  });
});

describe('a document without pages', () => {
  const section = (parts: DocumentPartItem[], chunks: DocumentPartsChunkItem[] = []) =>
    unitOf(parts, chunks, { kind: 'section', width: null, height: null });
  const unplaced = (seq: number, kind: string, text: string, value = 'body > p') =>
    part(seq, kind, text, {
      regions: [{ unit: 1, locator: { type: 'CssSelector', value }, start: null, end: null }],
      chunks: inChunk(0),
    });
  const word = { unitKind: 'section' as const, pdf: undefined as never };

  it('a Word file’s drawing says it is not the original layout', async () => {
    open([section([unplaced(0, 'text', 'Slik søker du.')]), section([])], word);
    expect(await frame('Avsnitt: Slik søker du.')).toBeTruthy();
    expect(screen.getByText(/ikke det opprinnelige utseendet/)).toBeTruthy();
    expect(screen.getByText('Seksjon 1 av 2')).toBeTruthy();
  });

  it('a Markdown file with stored parts is not called a web page or a Word file', async () => {
    open([section([unplaced(0, 'text', 'Les planen.')])], {
      ...word,
      conversion: {
        converter: 'markdown',
        version: '1',
        derivation: 'markdown-parts',
        derivationVersion: 1,
      },
    });
    await frame('Avsnitt: Les planen.');
    expect(screen.getByText(/^Filen har ingen faste sider/)).toBeTruthy();
    expect(screen.queryByText(/Word-filer/)).toBeNull();
  });

  it('a document made from chunks says so', async () => {
    const made = { ...unplaced(0, 'section_header', 'Digital postkasse'), key: '0.0' };
    delete made.seq;
    open([section([made], [chunk(0, [made]), chunk(1)])], {
      ...word,
      source: 'chunks',
      sha256: null,
      conversion: undefined as never,
      positions: [0, 1],
    });
    expect(await screen.findByText(/satt sammen av søkebitene/)).toBeTruthy();
    expect(screen.getByText('Søkebit 1 til 2 av 2')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Hele dokumentet'));
    expect(within(panel()).getByText('markdown-parts 1, laget nå')).toBeTruthy();
  });

  it('names a web page’s menu, header and footer by where they stand', async () => {
    const outside = (seq: number, text: string, place: string) => ({
      ...unplaced(seq, 'text', text, place),
      layer: 'furniture',
      chunks: [],
    });
    open(
      [
        section([
          outside(0, 'Logg inn', 'body > header > nav > a'),
          outside(1, 'Digdir', 'body > header > p'),
          unplaced(2, 'text', 'Selve innholdet'),
          outside(3, 'Kontakt', 'body > footer > p'),
        ]),
      ],
      word,
    );
    await frame('Avsnitt: Selve innholdet');
    fireEvent.click(screen.getByLabelText('Vis meny, topp og bunn'));
    expect(await frame('Meny: Logg inn')).toBeTruthy();
    expect(await frame('Topptekst: Digdir')).toBeTruthy();
    expect(await frame('Bunntekst: Kontakt')).toBeTruthy();
  });

  it('puts a line round each chunk’s parts when asked for', async () => {
    const first = unplaced(0, 'text', 'Første');
    const second = { ...unplaced(1, 'text', 'Andre'), chunks: inChunk(1) };
    open([section([first, second], [chunk(0, [first]), chunk(1, [second])])], word);
    await frame('Avsnitt: Første');
    expect(screen.queryByText('Søkebit 2')).toBeNull();
    fireEvent.click(screen.getByLabelText('Vis søkebiter'));
    expect(screen.getByText('Søkebit 1').parentElement?.textContent).toContain('Første');
    expect(screen.getByText('Søkebit 2').parentElement?.textContent).toContain('Andre');
  });
});

describe('a chosen part', () => {
  it('clicking a part shows the metadata of the part and of its chunk', async () => {
    open([
      unitOf([paragraph, heading], [chunk(3, [heading, paragraph], { metadata: { lov: 'ja' } })]),
    ]);
    fireEvent.click(await frame(/^Overskrift/));
    const details = panel();
    const row = (name: string) =>
      within(details)
        .getAllByText(name, { selector: 'dt' })
        .map((term) => term.nextElementSibling?.textContent);
    expect(row('Type')).toEqual(['Overskrift, nivå 2']);
    expect(row('Lagret som')).toEqual(['section_header']);
    expect(row('Ligger under')).toEqual(['Mål 3']);
    expect(row('Brukes i søk')).toEqual(['Ja']);
    expect(row('Tegn i teksten')).toEqual(['100 til 121']);
    expect(row('Plass i filen')).toEqual(['side 1, boks 0,10 0,05 0,90 0,09']);
    expect(row('Søkebit')).toEqual(['4 av 9']);
    expect(row('ID')).toEqual(['c3']);
    expect(row('Lengde')).toEqual(['19 tegn']);
    expect(row('Sider')).toEqual(['1']);
    expect((await openRaw('Lagrede felter: søkebit 4')).textContent).toContain('"lov": "ja"');
  });

  it('a table cut into several chunks shows each, with the characters it holds', async () => {
    const table = part(4, 'table', '| Nr. | Frist |\n| --- | --- |\n| 1 | 15.03 |', {
      html: '<table><tr><td>Nr.</td></tr></table>',
      chunks: [
        { id: 'c4', position: 4, start: 400, end: 420 },
        { id: 'c5', position: 5, start: 420, end: 440 },
      ],
    });
    open([unitOf([table], [chunk(4, [table]), chunk(5, [table])])]);
    fireEvent.click(await frame(/^Tabell/));
    expect(within(panel()).getByText('Tabellen er delt i 2 søkebiter')).toBeTruthy();
    expect(within(panel()).getByText('tegn 400 til 420')).toBeTruthy();
    expect(within(panel()).getByText('tegn 420 til 440')).toBeTruthy();
    expect((await openRaw('Rått innhold: delen')).querySelector('pre')?.textContent).toBe(
      table.text,
    );
    expect((await openRaw('Rått innhold: tabellen som HTML')).textContent).toContain(
      '<td>Nr.</td>',
    );
  });

  it('clicking a part marks every part of its chunk, also on the next page', async () => {
    const next = part(5, 'text', 'Resten av søkebiten.', { on: 2, chunks: inChunk(3) });
    const other = part(6, 'text', 'Noe annet.', { on: 2, chunks: inChunk(4) });
    const whole = chunk(3, [heading, paragraph, next]);
    open([
      unitOf([heading, paragraph], [whole]),
      unitOf([next, other], [whole, chunk(4, [other])]),
    ]);
    fireEvent.click(await frame(/^Overskrift/));
    expect(mates()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    await frame('Avsnitt: Resten av søkebiten.');
    expect(mates()).toEqual(['Avsnitt: Resten av søkebiten.']);
    // The heading left behind is still the one the panel is about, and the list leads back to it.
    expect(within(panel()).getByText('Overskrift, nivå 2')).toBeTruthy();
    fireEvent.click(
      within(panel()).getByRole('button', { name: 'Avsnitt, side 2: Resten av søkebiten.' }),
    );
    await waitFor(() => expect(pressed()).toEqual(['Avsnitt: Resten av søkebiten.']));
    fireEvent.click(within(panel()).getByRole('button', { name: /^Overskrift, side 1/ }));
    await waitFor(() => expect(pressed()).toEqual(['Overskrift, nivå 2: Oppdrag under mål 3.1']));
  });

  it('turning the page gives up the part that was looked for', async () => {
    const next = part(5, 'text', 'Resten av søkebiten.', { on: 2, chunks: inChunk(3) });
    const load = vi.fn<DocumentPartsProps['load']>(({ unit }) =>
      unit === 1
        ? Promise.resolve({
            files: [pdfFile({ units: 2 })],
            file: 1,
            unit: unitOf([heading], [chunk(3, [heading, next])], { next: 300 }),
          })
        : new Promise(() => {}),
    );
    open([], {}, { load });
    fireEvent.click(await frame(/^Overskrift/));
    fireEvent.click(within(panel()).getByRole('button', { name: /^Avsnitt, side 2/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Forrige' }));
    await frame(/^Overskrift/);
    expect(load.mock.calls.map(([place]) => [place.unit, place.from])).toEqual([
      [1, 0],
      [2, 0],
    ]);
  });

  it('turning the page of a PDF read only as text shows the next page’s own text', async () => {
    const page = (n: number) =>
      unitOf([part(0, 'text', `Teksten på side ${n}`, { on: n, box: [0, 0, 1, 1] })], [chunk(n)]);
    open([page(1), page(2)], { source: 'pages' });
    await frame(/^Hele siden/);
    expect(within(panel()).getByText('Søkebiter på side 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    expect(await within(panel()).findByText('Søkebiter på side 2')).toBeTruthy();
    const raw = await openRaw('Rått innhold: delen');
    expect(raw.textContent).toContain('Teksten på side 2');
  });

  it('a list shows the place and the characters of all its items', async () => {
    const item = (seq: number, start: number) =>
      part(seq, 'list_item', `Punkt ${seq}`, {
        start,
        end: start + 10,
        chunks: [{ id: 'c0', position: 0, start, end: start + 10 }],
      });
    open([unitOf([item(1, 1000), item(2, 1020), item(3, 1040)], [chunk(0)])]);
    fireEvent.click(await frame(/^Liste/));
    const text = panel().textContent?.replace(/\s/g, ' ');
    expect(text).toContain('tegn 1 000 til 1 050');
    expect(text).toContain('side 1, boks 0,10 0,05 0,90 0,19');
  });

  it('a part whose chunk is not among those read is not said to be outside search', async () => {
    const unknown = part(1, 'text', 'Etter en lang tabell.');
    delete unknown.searched;
    open([unitOf([unknown], [], { chunksCut: true })]);
    await frame(/^Avsnitt/);
    expect(within(panel()).queryByText(/ikke med i søket/)).toBeNull();
    expect(within(panel()).getByText(/vet ikke om denne delen er i en av dem/)).toBeTruthy();
  });

  it('a table is not said to be cut into the number of chunks read when some were left out', async () => {
    const table = part(4, 'table', '| 1 |', { chunks: inChunk(4, 5) });
    open([unitOf([table], [chunk(4, [table]), chunk(5, [table])], { chunksCut: true })]);
    fireEvent.click(await frame(/^Tabell/));
    expect(within(panel()).queryByText(/delt i 2 søkebiter/)).toBeNull();
    expect(within(panel()).getByText('Søkebiter delen ligger i')).toBeTruthy();
  });

  it('a table chosen on a page with chunks left out is still not counted after a turn', async () => {
    const table = part(4, 'table', '| 1 |', { chunks: inChunk(4, 5) });
    const cut = unitOf([table], [chunk(4, [table]), chunk(5, [table])], { chunksCut: true });
    const load = vi.fn<DocumentPartsProps['load']>(async ({ unit }) => {
      if (unit === 2) throw new Error('away');
      return { files: [pdfFile({ units: 2 })], file: 1, unit: cut };
    });
    open([], {}, { load });
    await frame(/^Tabell/);
    fireEvent.click(screen.getByRole('button', { name: 'Neste' }));
    expect(await screen.findByText('Vi fikk ikke hentet delene.')).toBeTruthy();
    expect(within(panel()).queryByText(/delt i 2 søkebiter/)).toBeNull();
  });

  it('a chosen list tells of the items read later too', async () => {
    const item = (seq: number) => part(seq, 'list_item', `Punkt ${seq}`, { chunks: inChunk(0) });
    const load = vi.fn<DocumentPartsProps['load']>(async ({ from }) => ({
      files: [pdfFile()],
      file: 1,
      unit: from ? unitOf([item(2)], [chunk(0)]) : unitOf([item(1)], [chunk(0)], { next: 2 }),
    }));
    open([], {}, { load });
    await frame(/^Liste/);
    fireEvent.click(screen.getByRole('button', { name: 'Vis flere deler' }));
    expect(await within(panel()).findByText('list_item (2 deler)')).toBeTruthy();
  });

  it('a web page whose chunks were not cut from the parts says nothing of pages', async () => {
    const chunking = { strategy: { kind: 'page' } };
    const file = { source: 'newest', unitKind: 'section' } as const;
    open([unitOf([paragraph], [], { kind: 'section' })], file, {}, chunking);
    expect(await screen.findByText(/så vi viser dem ikke her/)).toBeTruthy();
    expect(screen.queryByText(/samme side|side for side/)).toBeNull();
    expect(within(panel()).queryByText(/Søkebiter på side|Ingen søkebiter/)).toBeNull();
  });

  it('a document cut another way than its collection says so of itself only, and names no other way', async () => {
    const chunking = { strategy: { kind: 'parts-section', splitMaxLength: 4000 } };
    open([unitOf([paragraph], [chunk(0)])], { source: 'newest' }, {}, chunking);
    expect(await screen.findByText(/Søkebitene i dette dokumentet er ikke delt/)).toBeTruthy();
    fireEvent.click(within(panel()).getByLabelText('Hele dokumentet'));
    expect(within(panel()).queryByText('Oppdeling for søk')).toBeNull();
    cleanup();
    open([unitOf([paragraph], [chunk(0)])], {}, {}, chunking);
    await frame(/^Avsnitt/);
    fireEvent.click(within(panel()).getByLabelText('Hele dokumentet'));
    expect(within(panel()).getByText(/parts-section/)).toBeTruthy();
  });

  it('a page Docling read, with no parts stored, is not said to be read only as text', async () => {
    const conversion = { converter: 'docling', version: '2', derivation: 'docling-pages' };
    open([unitOf([part(0, 'text', '# Mål')])], {
      source: 'pages',
      conversion: { ...conversion, derivationVersion: 1 },
    });
    await frame(/^Hele siden/);
    expect(screen.queryByText(/leste bare teksten/)).toBeNull();
    expect(screen.getByText(/bare lagret teksten på hver side/)).toBeTruthy();
    expect(within(panel()).queryByText('Lagret som')).toBeNull();
    expect(within(panel()).queryByText('Rekkefølge')).toBeNull();
  });

  it('the list of a chunk’s parts names whole pages as the page does', async () => {
    const whole = part(0, 'text', 'Side en', { box: [0, 0, 1, 1], chunks: inChunk(0) });
    open([unitOf([whole], [chunk(0, [whole])])], {
      conversion: {
        converter: 'text-layer',
        version: '3',
        derivation: 'text-layer-parts',
        derivationVersion: 1,
      },
    });
    await frame(/^Hele siden/);
    expect(
      within(panel()).getByRole('button', { name: 'Hele siden, side 1: Side en' }),
    ).toBeTruthy();
  });

  it('choosing a part from the list moves focus to it on the page', async () => {
    open([unitOf([heading, paragraph], [chunk(3, [heading, paragraph])])]);
    fireEvent.click(await frame(/^Overskrift/));
    fireEvent.click(within(panel()).getByRole('button', { name: /^Avsnitt, side 1/ }));
    const chosen = await frame('Avsnitt: Digdir skal rapportere.');
    await waitFor(() => expect(document.activeElement).toBe(chosen));
  });

  it('a page read only as text says nothing of the headings it is under', async () => {
    open([unitOf([part(0, 'text', 'Bare tekst')])], { source: 'pages' });
    await frame(/^Hele siden/);
    expect(within(panel()).queryByText('Øverst')).toBeNull();
  });

  it('a part in one place keeps the spaces its text starts with', () => {
    const code = part(1, 'code', '  if (a)');
    code.regions = [{ unit: 1, box: [0, 0, 1, 1], start: code.start, end: code.end }];
    expect(framesOf(unitOf([code]), false).map((f) => f.text)).toEqual(['  if (a)']);
  });

  it('chunks left out of a later read of the page count as left out of the page', () => {
    const more = unitOf([], [], { chunksCut: true });
    expect(joined(unitOf([paragraph]), more).chunksCut).toBe(true);
  });

  it('a menu’s place in search is left out where it is not stored', async () => {
    const unknown = part(1, 'page_header', 'Topp', {
      layer: 'furniture',
    });
    delete unknown.searched;
    open([unitOf([unknown])], { source: 'newest' });
    fireEvent.click(await screen.findByLabelText('Vis meny, topp og bunn'));
    fireEvent.click(await frame(/^Topptekst/));
    expect(within(panel()).queryByText('Brukes i søk')).toBeNull();
  });

  it('a heading-split dataset’s chunks are not said to be cut page by page', async () => {
    const chunking = { strategy: { kind: 'header-based' } };
    open([unitOf([paragraph], [chunk(0)])], { source: 'newest' }, {}, chunking);
    expect(await screen.findByText(/ikke delt etter delene. Vi viser/)).toBeTruthy();
    expect(screen.queryByText(/side for side/)).toBeNull();
    fireEvent.click(within(panel()).getByLabelText('Hele dokumentet'));
    expect(within(panel()).getByText('Delene er lest med')).toBeTruthy();
    expect(within(panel()).queryByText('Lest med')).toBeNull();
  });

  it('a part made from a chunk says nothing of its place when no heading is stored', async () => {
    open([unitOf([part(1, 'text', 'Uten overskrift')], [], { kind: 'section' })], {
      source: 'chunks',
      unitKind: 'section',
    });
    await frame(/^Avsnitt/);
    expect(within(panel()).queryByText('Øverst')).toBeNull();
  });

  it('a part that is not in search says so', async () => {
    open([unitOf([part(1, 'picture', '', { searched: false }), paragraph])]);
    fireEvent.click(await frame(/^Bilde/));
    expect(within(panel()).getByText('Nei, bare vist her')).toBeTruthy();
    expect(within(panel()).getByText(/ikke med i søket/)).toBeTruthy();
  });

  it('a page-cut dataset lists the page’s chunks and says they were not cut from the parts', async () => {
    const untied = part(1, 'text', 'Fra Docling.');
    delete untied.searched;
    open(
      [unitOf([untied], [chunk(6), chunk(7)])],
      { source: 'newest' },
      {},
      {
        strategy: { kind: 'page' },
      },
    );
    await frame('Avsnitt: Fra Docling.');
    expect(screen.getByText(/delt side for side, ikke etter delene/)).toBeTruthy();
    expect(within(panel()).getByText('Søkebiter på side 1')).toBeTruthy();
    expect(within(panel()).getByText(/Vi vet bare at de er fra samme side/)).toBeTruthy();
    expect(within(panel()).getByText('7 av 9')).toBeTruthy();
    expect(within(panel()).getByText('8 av 9')).toBeTruthy();
    expect(within(panel()).queryByText('Brukes i søk')).toBeNull();
    expect(screen.queryByLabelText('Vis søkebiter')).toBeNull();
  });

  it('a value that is not stored is left out', async () => {
    const bare = part(1, 'text', 'Bare tekst.', { start: null, end: null, chunks: inChunk(0) });
    open([unitOf([bare], [chunk(0, [bare], { headingPath: [], pageFrom: null, pageTo: null })])]);
    await frame('Avsnitt: Bare tekst.');
    for (const name of ['Tegn i teksten', 'Tar med', 'Overskrifter', 'Sider'])
      expect(within(panel()).queryByText(name)).toBeNull();
    expect(within(panel()).queryByText(/Lagrede felter/)).toBeNull();
  });
});

describe('the raw content', () => {
  const odd =
    '  # Ikke en overskrift\n\n<b>uthevet</b>\t| a | b |\n<img src=x onerror="alert(1)">  ';

  it('is the stored text, character for character, and collapsed until opened', async () => {
    const raw = part(1, 'text', odd, { chunks: inChunk(0) });
    open([unitOf([raw], [chunk(0, [raw], { text: `${odd}\n${odd}` })])]);
    await frame(/^Avsnitt/);
    expect(panel().querySelector('pre')).toBeNull();
    expect((await openRaw('Rått innhold: delen')).querySelector('pre')?.textContent).toBe(odd);
    expect((await openRaw('Rått innhold: søkebit 1')).querySelector('pre')?.textContent).toBe(
      `${odd}\n${odd}`,
    );
  });

  it('markup in a document’s raw content is shown as text', async () => {
    open([unitOf([part(1, 'text', odd)])], { pdf: { available: false, reason: 'not-kept' } });
    await frame(/^Avsnitt/);
    await openRaw('Rått innhold: delen');
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('b, img')).toBeNull();
    expect(dialog.textContent).toContain('<b>uthevet</b>');
  });

  it('the line search puts in front of a chunk is shown apart from its text', async () => {
    const line = 'Tildelingsbrev 2025 > Mål 3';
    open([unitOf([heading], [chunk(3, [heading], { contextLine: line })])]);
    await frame(/^Overskrift/);
    const details = await openRaw('Rått innhold: søkebit 4');
    expect(within(details).getByText('Linje søket legger foran')).toBeTruthy();
    expect([...details.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual([
      line,
      'Teksten i søkebit 4',
    ]);
  });

  it('the whole document’s text loads only when opened, a piece at a time', async () => {
    const pages = ['Første side', 'Andre side', 'Tredje side'].map((text, i) =>
      unitOf([
        part(i * 2, 'page_header', 'Topp', { on: i + 1, layer: 'furniture' }),
        part(i * 2 + 1, 'text', text, { on: i + 1 }),
      ]),
    );
    const { load } = open(
      pages,
      {},
      {
        facts: [
          ['Status', 'Indeksert'],
          ['År', undefined],
        ],
      },
    );
    await frame('Avsnitt: Første side');
    fireEvent.click(screen.getByLabelText('Hele dokumentet'));
    expect(within(panel()).getByText('Indeksert')).toBeTruthy();
    expect(within(panel()).queryByText('År')).toBeNull();
    expect(within(panel()).getByText('docling-parts 3 (docling 2.146.0)')).toBeTruthy();
    expect(within(panel()).getByText(sha256)).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
    const details = await openRaw('Rått innhold: hele teksten');
    await waitFor(() => expect(details.querySelector('pre')?.textContent).toBe('Første side'));
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.click(within(details).getByRole('button', { name: 'Vis mer' }));
    await waitFor(() =>
      expect(details.querySelector('pre')?.textContent).toBe('Første side\n\nAndre side'),
    );
    fireEvent.click(within(details).getByRole('button', { name: 'Vis mer' }));
    await waitFor(() => expect(details.querySelector('pre')?.textContent).toContain('Tredje side'));
    expect(within(details).queryByRole('button', { name: 'Vis mer' })).toBeNull();
  });
});

describe('the window', () => {
  it('parts are reached by keyboard and listed for screen readers', async () => {
    open([unitOf([heading, paragraph])]);
    await frame(/^Overskrift/);
    const list = screen.getByRole('list', { name: 'Delene på side 1' });
    const buttons = within(list).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Overskrift, nivå 2: Oppdrag under mål 3.1',
      'Avsnitt: Digdir skal rapportere.',
    ]);
    for (const button of buttons) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.tabIndex).toBe(0);
    }
    fireEvent.click(buttons[1] as HTMLElement);
    expect(pressed()).toEqual(['Avsnitt: Digdir skal rapportere.']);
  });

  it('closing the view returns focus to the button that opened it', async () => {
    const Host = () => {
      const [shown, setShown] = useState(false);
      return (
        <>
          <button onClick={() => setShown(true)}>Vis deler</button>
          {shown ? (
            <DocumentParts
              title="Brev"
              facts={[]}
              load={async () => ({ files: [], file: 1 })}
              loadPdf={async () => new Uint8Array(bytes)}
              onClose={() => setShown(false)}
            />
          ) : null}
        </>
      );
    };
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Vis deler' });
    opener.focus();
    fireEvent.click(opener);
    expect(await screen.findByText('Dokumentet har ingen deler å vise.')).toBeTruthy();
    const dialog = screen.getByRole('dialog', { name: 'Brev' });
    (dialog as HTMLElement).focus();
    fireEvent(dialog, new Event('close'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('parts that cannot be read show an error and a way to try again', async () => {
    const load = vi
      .fn<DocumentPartsProps['load']>()
      .mockRejectedValueOnce(new Error('503'))
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValue({ files: [pdfFile()], file: 1, unit: unitOf([paragraph]) });
    open([], {}, { load });
    expect((await screen.findByRole('alert')).textContent).toBe('Vi fikk ikke hentet delene.');
    cleanup();
    open([], {}, { load, explain: () => 'Databasen er ikke klar ennå.' });
    expect((await screen.findByRole('alert')).textContent).toBe('Databasen er ikke klar ennå.');
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(await frame('Avsnitt: Digdir skal rapportere.')).toBeTruthy();
  });

  it('a page with more parts than one read gives goes on where it stopped', async () => {
    const far = part(300, 'text', 'Langt nede', { chunks: inChunk(1), box: [0.1, 0.8, 0.9, 0.9] });
    const load = vi.fn<DocumentPartsProps['load']>(async ({ from }) => ({
      files: [pdfFile()],
      file: 1,
      unit: from
        ? unitOf([paragraph, far], [chunk(1, [far])])
        : unitOf([paragraph], [], { next: 300 }),
    }));
    open([], {}, { load });
    await frame('Avsnitt: Digdir skal rapportere.');
    fireEvent.click(screen.getByRole('button', { name: 'Vis flere deler' }));
    expect(await frame('Avsnitt: Langt nede')).toBeTruthy();
    expect(load.mock.calls.map(([place]) => place.from)).toEqual([0, 300]);
    expect(screen.queryByRole('button', { name: 'Vis flere deler' })).toBeNull();
    expect(
      screen.getAllByRole('button', { name: 'Avsnitt: Digdir skal rapportere.' }),
    ).toHaveLength(1);
  });

  it('chooses among the files of a document with several', async () => {
    const files = [pdfFile({ name: 'brev.pdf' }), pdfFile({ number: 2 })];
    const load = vi.fn<DocumentPartsProps['load']>(async ({ file }) => ({
      files,
      file,
      unit: unitOf([part(file, 'text', `Fra fil ${file}`)]),
    }));
    open([], {}, { load });
    await frame('Avsnitt: Fra fil 1');
    const choice = screen.getByRole('combobox', { name: 'Fil' });
    expect([...choice.querySelectorAll('option')].map((o) => o.textContent)).toEqual([
      'Fil 1: brev.pdf',
      'Fil 2',
    ]);
    fireEvent.change(choice, { target: { value: '2' } });
    expect(await frame('Avsnitt: Fra fil 2')).toBeTruthy();
  });

  it('speaks English where the host does', async () => {
    const load = async () => ({ files: [pdfFile()], file: 1, unit: unitOf([paragraph]) });
    render(
      <InLocale locale="en">
        <DocumentParts
          title="Letter"
          facts={[]}
          load={load}
          loadPdf={async () => new Uint8Array(bytes)}
          onClose={() => {}}
        />
      </InLocale>,
    );
    expect(await frame('Paragraph: Digdir skal rapportere.')).toBeTruthy();
  });
});
