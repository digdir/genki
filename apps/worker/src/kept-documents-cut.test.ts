import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { documentPiecesOf, type DocumentConverter } from '@genai/ingest';
import { keptFolder, MemoryKeptDocuments } from '@genai/jobs';
import { docxBodyBytes, InMemoryBlobStore } from '@genai/port-blob';
import type { ConversionPart, ConversionUnit } from '@genai/port-knowledge';
import { readKeptDocument, type KeptChunkWriter, type KeptReadDeps } from './kept-documents.js';
import { createLocalConverter } from '@genai/providers-documents';
import { readUpload } from './upload-convert.js';

const tenant = '991825827';
const start = Date.parse('2026-12-04T10:00:00Z');
const signal = new AbortController().signal;
const pdfBytes = new TextEncoder().encode('%PDF-1.7 kari');
const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01]);
const doclingOutput = new TextEncoder().encode('{"docling":"output"}');
/** A Word file whose headings carry their outline level, as Word's heading styles give it. */
const veileder = docxBodyBytes(
  [
    [1, 'Ansvar'],
    [0, 'Den behandlingsansvarlige.'],
    [2, 'Behandling'],
    [0, 'Formålet.'],
    [1, 'Kontakt'],
    [0, 'Skriv til oss.'],
  ]
    .map(([level, text]) =>
      level
        ? `<w:p><w:pPr><w:outlineLvl w:val="${Number(level) - 1}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`,
    )
    .join(''),
);

interface Spec {
  /** A heading's level; a part without one is body text. */
  level?: number;
  text: string;
  page: number;
}

/** Units as `doclingParts` stores them, from headings and paragraphs in reading order. */
const unitsOf = (specs: Spec[]): ConversionUnit[] => {
  let length = 0;
  const open: Spec[] = [];
  const parts = specs.map((spec, seq): ConversionPart => {
    const isHeading = spec.level !== undefined;
    while (isHeading && (open.at(-1)?.level ?? 0) >= (spec.level ?? 1)) open.pop();
    const headingPath = open.map((h) => h.text);
    if (isHeading) open.push(spec);
    const begin = length > 0 ? length + 2 : 0;
    length = begin + spec.text.length;
    return {
      seq,
      kind: isHeading ? 'section_header' : 'text',
      layer: 'body',
      level: spec.level ?? null,
      headingPath,
      text: spec.text,
      start: begin,
      end: length,
      regions: [{ unit: spec.page, start: begin, end: length }],
      native: `#/texts/${seq}`,
    };
  });
  const pages = [...new Set(specs.map((s) => s.page))];
  return pages.map((unit) => {
    const held = parts.filter((p) => p.regions[0]?.unit === unit);
    return {
      unit,
      kind: 'page',
      label: null,
      width: 600,
      height: 800,
      textStart: held[0]?.start ?? null,
      textEnd: held.at(-1)?.end ?? null,
      unitTo: unit,
      seqFrom: held[0]?.seq ?? 0,
      seqTo: held.at(-1)?.seq ?? -1,
      parts: held,
    };
  });
};

/** A budget whose «Driftsutgifter» runs from page 2 over the break to page 3. */
const budget: Spec[] = [
  { level: 1, text: '1 Innledning', page: 1 },
  { text: 'Budsjettet for 2027 gjelder hele etaten.', page: 1 },
  { level: 1, text: '3 Økonomi', page: 2 },
  { level: 2, text: '3.2 Driftsutgifter', page: 2 },
  { text: 'Driftsutgiftene øker med 4 prosent,', page: 2 },
  { text: 'mest til lønn og husleie i Leikanger.', page: 3 },
];
const budgetPages = [
  '1 Innledning\n\nBudsjettet for 2027 gjelder hele etaten.',
  '3 Økonomi\n\n3.2 Driftsutgifter\n\nDriftsutgiftene øker med 4 prosent,',
  'mest til lønn og husleie i Leikanger.',
];

/** A text layer of two pages, each longer than the paragraph cut's 1,500 characters. */
const longPage = (words: string) => Array.from({ length: 3 }, () => words.repeat(20)).join('\n\n');
const layerPages = [
  longPage('Budsjettet for 2027 gjelder hele etaten. '),
  longPage('Driftsutgiftene øker med 4 prosent. '),
];

const converter = (pages: string[], output?: Uint8Array): DocumentConverter => ({
  convert: async () => ({
    pages,
    ...(output ? { output } : {}),
    converter: { name: 'test', version: '1', settings: {} },
  }),
});

type Written = Parameters<KeptChunkWriter['replace']>[0];

const setup = async (
  options: {
    name?: string;
    mediaType?: string;
    bytes?: Uint8Array;
    pages?: string[];
    /** Docling's own output, given when Docling read the file. */
    output?: Uint8Array;
    parts?: KeptReadDeps['parts'];
    /** The one intake's own reader in place of the fake one, as the worker wires it. */
    realReader?: boolean;
    /** A read of its own, in place of the one intake's. */
    read?: KeptReadDeps['read'];
    /** The worker's clock, in place of one fixed a second after the upload. */
    now?: () => number;
    log?: KeptReadDeps['log'];
  } = {},
) => {
  const store = new MemoryKeptDocuments(() => new Date(start));
  const blobs = new InMemoryBlobStore();
  const puts: string[] = [];
  const put = blobs.put.bind(blobs);
  blobs.put = async (key, body, type) => {
    puts.push(key.path);
    return put(key, body, type);
  };
  const user =
    (await store.userOf({ tenant, issuer: 'https://ansattporten.no', subject: 'kari' }, true)) ??
    '';
  const id = randomUUID();
  const name = options.name ?? 'Budsjett 2027.pdf';
  const bytes = options.bytes ?? pdfBytes;
  await store.add(tenant, {
    id,
    user,
    name,
    mediaType: options.mediaType ?? 'application/pdf',
    size: bytes.length,
  });
  await put({ tenant, path: `${keptFolder(user, id)}/upload` }, bytes, 'application/octet-stream');
  puts.length = 0;
  const written: Written[] = [];
  const now = options.now ?? (() => start + 1000);
  const uploadDeps = {
    blobs,
    ...(options.output
      ? { docling: () => converter(options.pages ?? budgetPages, options.output) }
      : {}),
    converter: options.realReader
      ? createLocalConverter()
      : converter(options.pages ?? budgetPages),
    pdfNeedsPassword: async () => false,
    concurrency: 1,
    now,
  };
  const deps: KeptReadDeps = {
    store,
    blobs,
    read:
      options.read ??
      ((file, deadline, s, onOutput) => readUpload(uploadDeps, file, deadline, s, now, onOutput)),
    ...(options.parts ? { parts: options.parts } : {}),
    ...(options.log ? { log: options.log } : {}),
    chunks: {
      replace: async (doc) => void written.push(doc),
      remove: async () => {},
    },
    now,
  };
  const read = async () => {
    await readKeptDocument(deps, { tenant, document: id }, signal);
    return written.at(-1)?.chunks ?? [];
  };
  return { read, puts, store, id };
};

const doclingParts = (specs: Spec[]) => async (output: Uint8Array) =>
  output === doclingOutput ? unitsOf(specs) : undefined;

/** A text's words, with how the reading spaced them left out. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');

const topLine = (text: string) => text.split('\n\n')[0];

describe('how a kept document is cut (#1309)', () => {
  it('a kept PDF that Docling read is cut by section from its parts', async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    const chunks = await read();

    expect(chunks.map((c) => topLine(c.text))).toEqual([
      '1 Innledning',
      '3 Økonomi > 3.2 Driftsutgifter',
    ]);
  });

  it('a section that runs over a page break stays one piece', async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    const [, costs] = await read();

    expect(costs?.text).toContain('Driftsutgiftene øker med 4 prosent,');
    expect(costs?.text).toContain('mest til lønn og husleie i Leikanger.');
  });

  it('a kept piece cites the page its text starts on', async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    const chunks = await read();

    expect(chunks.map((c) => c.page)).toEqual([1, 2]);
  });

  it('a kept PDF the text layer read is cut by page sections', async () => {
    const { read } = await setup({ pages: layerPages });

    const chunks = await read();

    expect(chunks.map((c) => [c.page, words(c.text)])).toEqual(
      layerPages.map((p, i) => [i + 1, words(p)]),
    );
  });

  it('a kept file with no parts, Word or text, is cut at its headings', async () => {
    const word = await setup({
      name: 'Notat.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: docxBytes,
      pages: ['# Innledning\n\nKort om året.\n\n# Økonomi\n\nDriftsresultatet var 42 millioner.'],
    });

    expect((await word.read()).map((c) => [c.page, c.text])).toEqual([
      [undefined, 'Innledning\n\nKort om året.'],
      [undefined, 'Økonomi\n\nDriftsresultatet var 42 millioner.'],
    ]);
  });

  it("a kept piece starts with its heading path and never the file's name", async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    const chunks = await read();

    expect(chunks[1]?.text.startsWith('3 Økonomi > 3.2 Driftsutgifter\n\n')).toBe(true);
    for (const chunk of chunks) expect(chunk.text).not.toContain('Budsjett 2027');
  });

  it('a kept document and a conversation file of the same PDF have the same boundaries, pages and heading paths', async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });
    const name = 'Budsjett 2027.pdf';
    // The cut the API gives a conversation file: the same cutter, labelled with the file's name.
    const conversation = documentPiecesOf([], { units: unitsOf(budget), label: name });

    const kept = await read();

    expect(kept.map((c) => [c.page, c.text])).toEqual(
      conversation.map((p) => [
        p.page,
        p.text.startsWith(`${name} > `) ? p.text.slice(`${name} > `.length) : p.text,
      ]),
    );
  });

  it('a Word file kept in Mine dokumenter is cut by section from docx-parts', async () => {
    const { read } = await setup({
      name: 'Veileder.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: veileder,
      // Mammoth's flat reading: the cut comes from Word's own parts, not from it.
      pages: ['Ansvar Den behandlingsansvarlige. Behandling Formålet. Kontakt Skriv til oss.'],
    });

    const chunks = await read();

    expect(chunks.map((c) => [c.headingPath, c.text])).toEqual([
      [['Ansvar'], 'Ansvar\n\nAnsvar\n\nDen behandlingsansvarlige.'],
      [['Ansvar', 'Behandling'], 'Ansvar > Behandling\n\nBehandling\n\nFormålet.'],
      [['Kontakt'], 'Kontakt\n\nKontakt\n\nSkriv til oss.'],
    ]);
  });

  it("a kept PDF whose parts fail is cut by page sections from Docling's pages", async () => {
    const { read, store, id } = await setup({
      pages: layerPages,
      output: doclingOutput,
      parts: async () => {
        throw new Error('no layout');
      },
    });

    const chunks = await read();

    expect(chunks.map((c) => [c.page, words(c.text)])).toEqual(
      layerPages.map((p, i) => [i + 1, words(p)]),
    );
    expect((await store.find(tenant, id))?.status).toBe('ready');
  });

  it('the kept read writes no parts beside the kept upload', async () => {
    const { read, puts } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    expect(await read()).toHaveLength(2);
    expect(puts).toEqual([]);
  });

  it('a kept PDF whose parts hold only running headers is cut from its pages, not refused', async () => {
    const header: Spec[] = [{ text: 'Årsrapport 2026', page: 1 }];
    const furniture = async (output: Uint8Array) =>
      output === doclingOutput
        ? unitsOf(header).map((unit) => ({
            ...unit,
            parts: unit.parts.map((part) => ({ ...part, layer: 'furniture' as const })),
          }))
        : undefined;
    const { read, store, id } = await setup({
      pages: ['Årsrapport 2026'],
      output: doclingOutput,
      parts: furniture,
    });

    expect((await read()).map((c) => [c.page, c.text])).toEqual([[1, 'Årsrapport 2026']]);
    expect((await store.find(tenant, id))?.status).toBe('ready');
  });

  it('a kept .md document is cut by section from markdown-parts', async () => {
    const { read } = await setup({
      name: 'Notat.md',
      mediaType: 'text/markdown',
      bytes: new TextEncoder().encode(
        'Innledning\n==========\n\nKort om året.\n\n## Økonomi\n\n```\n# ikke en overskrift\n```',
      ),
    });

    expect((await read()).map((c) => [c.headingPath, c.text])).toEqual([
      [['Innledning'], 'Innledning\n\nInnledning\n\nKort om året.'],
      [
        ['Innledning', 'Økonomi'],
        'Innledning > Økonomi\n\nØkonomi\n\n```\n# ikke en overskrift\n```',
      ],
    ]);
  });

  it('a kept text file with no parts of its own is cut at its headings', async () => {
    const { read } = await setup({
      name: 'Notat.txt',
      mediaType: 'text/plain',
      bytes: new TextEncoder().encode(
        '# Innledning\n\nKort om året.\n\n# Økonomi\n\nDriftsresultatet var 42 millioner.',
      ),
    });

    expect((await read()).map((c) => [c.page, c.text])).toEqual([
      [undefined, 'Innledning\n\nKort om året.'],
      [undefined, 'Økonomi\n\nDriftsresultatet var 42 millioner.'],
    ]);
  });

  it('a kept document whose parts outlast its reading time is refused for the timeout', async () => {
    let clock = start + 1000;
    const { read, store, id } = await setup({
      now: () => clock,
      output: doclingOutput,
      parts: async (output) => {
        clock = start + 24 * 60 * 60 * 1000;
        return doclingParts(budget)(output);
      },
    });

    expect(await read()).toEqual([]);
    expect(await store.find(tenant, id)).toMatchObject({
      status: 'refused',
      reason: 'document_conversion_timeout',
    });
  });

  it("a kept document's failed parts are logged with the error's name and never its message", async () => {
    const logged: unknown[] = [];
    const { read } = await setup({
      output: doclingOutput,
      parts: async () => {
        throw new TypeError('Kari Nordmann sitt budsjett');
      },
      log: (msg, extra) => void logged.push([msg, extra]),
    });

    await read();

    expect(logged).toContainEqual([
      'a kept document is cut without its parts',
      { tenant, reason: 'TypeError' },
    ]);
    expect(JSON.stringify(logged)).not.toContain('Kari Nordmann');
  });
});

describe("a kept piece's heading path (#1377)", () => {
  it('a kept piece keeps its heading path to the card: the worker writes it on its chunk', async () => {
    const { read } = await setup({ output: doclingOutput, parts: doclingParts(budget) });

    const chunks = await read();

    expect(chunks.map((c) => c.headingPath)).toEqual([
      ['1 Innledning'],
      ['3 Økonomi', '3.2 Driftsutgifter'],
    ]);
  });
});

describe('how a kept HTML file is cut (#1527)', () => {
  /** A digdir.no page as www.digdir.no served it, with its form and verification tokens blanked. */
  const rammeverk = new Uint8Array(
    readFileSync(
      new URL(
        '../../../packages/ingest/src/fixtures/digdir/rammeverk-digital-samhandling.html',
        import.meta.url,
      ),
    ),
  );

  it('an HTML file kept in Mine dokumenter is cut by section from html-parts', async () => {
    const { read, store, id } = await setup({
      name: 'Rammeverk for digital samhandling.html',
      mediaType: 'text/html',
      bytes: rammeverk,
      realReader: true,
    });

    const chunks = await read();

    expect((await store.find(tenant, id))?.status).toBe('ready');
    const main = chunks.find(
      (c) => c.headingPath?.at(-1) === 'Kapabiltetskart for nasjonal arikitektur',
    );
    expect(main?.headingPath).toEqual([
      'Rammeverk for digital samhandling',
      'Rammeverkets hoveddeler',
      'Kapabiltetskart for nasjonal arikitektur',
    ]);
    expect(main?.text).toContain('Kapabilitetskartet beskriver');
    expect(chunks.map((c) => c.page)).toEqual(chunks.map(() => undefined));
    for (const chunk of chunks) expect(chunk.text).not.toContain('Godta alle');
  });
});
