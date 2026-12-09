import { describe, expect, it } from 'vitest';
import {
  MemoryKeptDocuments,
  conversationPiecesName,
  uploadFolder,
  uploadPartsName,
  uploadReadingName,
  uploadTitleName,
  type UploadConvertJob,
  type UploadReading,
} from '@genai/jobs';
import { docxBodyBytes, InMemoryBlobStore } from '@genai/port-blob';
import { docxParts } from '@genai/ingest';
import type { Part } from '@genai/contracts';
import type { ConversionUnit } from '@genai/port-knowledge';
import { attachedSectionsMeta, searchedMeta } from '@genai/strategy-agent-loop';
import { pdfType } from '@genai/adapter-openai';
import { runtimeDocumentStore } from './runtime-documents.js';
import { digdir } from './testkit.js';

const principal = { kind: 'api-key', issuer: 'genki', subject: 'k', tenant: digdir } as never;
const capability = `${digdir}/assistent/default`;
const pdf = (name: string) => ({
  name,
  mediaType: pdfType,
  body: new TextEncoder().encode('%PDF-1.4\n%%EOF\n'),
});

/** Units as `docling-parts` keeps them: one heading and one paragraph on each page. */
const units = (sections: [heading: string, text: string][]): ConversionUnit[] => {
  let at = 0;
  return sections.map(([heading, text], i) => {
    const part = (seq: number, kind: string, value: string, level: number | null) => {
      const start = at;
      at += value.length + 2;
      return {
        seq,
        kind,
        layer: 'body',
        level,
        headingPath: kind === 'text' ? [heading] : [],
        text: value,
        start,
        end: start + value.length,
        regions: [{ unit: i + 1, start, end: start + value.length }],
        native: `#/texts/${seq}`,
      };
    };
    return {
      unit: i + 1,
      kind: 'page',
      label: null,
      width: 600,
      height: 800,
      textStart: null,
      textEnd: null,
      unitTo: i + 1,
      seqFrom: i * 2,
      seqTo: i * 2 + 1,
      parts: [part(i * 2, 'section_header', heading, 1), part(i * 2 + 1, 'text', text, null)],
    } as ConversionUnit;
  });
};

/** What `upload.convert` writes beside each upload, in the order the files are sent. */
interface Read {
  reading: UploadReading;
  title?: string;
  units?: ConversionUnit[];
}

const setUp = (reads: Read[], budget = 100_000) => {
  const blobs = new InMemoryBlobStore();
  const store = new MemoryKeptDocuments();
  let n = 0;
  const put = (job: UploadConvertJob, name: string, json: unknown) =>
    blobs.put(
      { tenant: job.tenant, path: `${uploadFolder(job)}/${name}` },
      new TextEncoder().encode(JSON.stringify(json)),
      'application/json',
    );
  const intake = runtimeDocumentStore(
    blobs,
    {
      convert: async (job) => {
        const read = reads[n++];
        if (!read) return;
        if (read.title !== undefined) await put(job, uploadTitleName, { title: read.title });
        if (read.units)
          await put(job, uploadPartsName, { derivation: 'docling-parts', units: read.units });
        await put(job, uploadReadingName, read.reading);
      },
      sleep: async () => undefined,
    },
    { store, serviceOf: async () => ({ budget, searches: true }) },
  );
  return { blobs, store, intake };
};

const pages = (...texts: string[]): UploadReading => ({
  pages: texts.map((text, i) => ({ page: i + 1, text })),
  skipped: { pages: [], images: 0 },
});

const partsOf = async (stored: { parts: Promise<unknown> }) => {
  const done = (await stored.parts) as { parts: Part[]; searched?: string[] };
  return done;
};

const fileName = 'Eidsiva_-_Innspill_til_Nasjonal_KI_Strategi.pdf';

describe('the name a conversation file is shown and cited by (#1377)', () => {
  it('a conversation file is named by its PDF title when it has a real one', async () => {
    const { intake } = setUp([
      { reading: pages('Vi støtter strategien.'), title: 'Innspill til nasjonal KI-strategi' },
    ]);

    const { parts } = await partsOf(await intake.store(principal, [pdf(fileName)], capability));

    expect(parts[0]?.meta).toMatchObject({
      name: 'Innspill til nasjonal KI-strategi',
      file: fileName,
    });
  });

  it('a junk PDF title falls back to the cleaned file name', async () => {
    const { intake } = setUp([
      { reading: pages('Vi støtter strategien.'), title: 'Microsoft Word - Innspill.docx' },
    ]);

    const { parts } = await partsOf(await intake.store(principal, [pdf(fileName)], capability));

    expect(parts[0]?.meta?.name).toBe('Eidsiva Innspill til Nasjonal KI Strategi');
  });

  it("an earlier turn's file and a searched file show the same name as a fresh one", async () => {
    const title = 'Innspill til nasjonal KI-strategi';
    const long = 'Driftsresultatet var 42 millioner. '.repeat(10);
    const { intake, store, blobs } = setUp(
      [
        { reading: pages('Kort innspill.'), title },
        { reading: pages(long), title: 'Digdirs årsrapport 2024' },
      ],
      200,
    );
    const first = await intake.store(principal, [pdf(fileName)], capability, 'samtale-1');
    const fresh = (await partsOf(first)).parts[0]?.meta?.name;
    await first.asked?.();

    const later = await intake.store(principal, [pdf('arsrapport.pdf')], capability, 'samtale-1');
    const { parts, searched } = await partsOf(later);

    expect(fresh).toBe(title);
    // The earlier turn's file, read again whole.
    expect(parts.find((p) => p.meta?.file === fileName)?.meta?.name).toBe(title);
    // The later file, too big, is searched by its title: its row, its note and its pieces.
    expect(searched).toEqual(['Digdirs årsrapport 2024']);
    const [row] = await store.conversationFiles(digdir, 'samtale-1');
    expect(row?.name).toBe('Digdirs årsrapport 2024');
    expect(parts.find((p) => p.meta?.[searchedMeta] === true)?.meta).toMatchObject({
      name: 'Digdirs årsrapport 2024',
      file: 'arsrapport.pdf',
    });
    const piecesBlob = await blobs.get({
      tenant: digdir,
      path: `${row?.folder}/${conversationPiecesName}`,
    });
    const { pieces } = JSON.parse(new TextDecoder().decode(piecesBlob?.body)) as {
      pieces: { text: string }[];
    };
    expect(pieces[0]?.text.startsWith('Digdirs årsrapport 2024\n\n')).toBe(true);
  });

  it('a file being read and a refused file are named by the cleaned file name', async () => {
    const { intake } = setUp([{ reading: { refused: 'document_encrypted' } }]);

    const stored = await intake.store(principal, [pdf(fileName)], capability);
    const refused = (await stored.parts) as { message?: string };

    expect(stored.reading).toEqual(['Eidsiva Innspill til Nasjonal KI Strategi']);
    expect(refused.message).toContain('Eidsiva Innspill til Nasjonal KI Strategi');
    expect(refused.message).not.toContain('_');
  });
});

describe('a file in the prompt cited by section (#1377)', () => {
  it('a file in the prompt that Docling read hands the run its sections with heading paths', async () => {
    const { intake } = setUp([
      {
        reading: pages('Innledning\n\nVi takker.', 'Kompetanse\n\nVi trenger fagfolk.'),
        units: units([
          ['Innledning', 'Vi takker.'],
          ['Kompetanse', 'Vi trenger fagfolk.'],
        ]),
      },
    ]);

    const { parts } = await partsOf(await intake.store(principal, [pdf(fileName)], capability));

    // The prompt text stays the pages; the sections ride on the first page, for citing.
    expect(parts.map((p) => (p.body.kind === 'text' ? p.body.text : ''))).toEqual([
      'Innledning\n\nVi takker.',
      'Kompetanse\n\nVi trenger fagfolk.',
    ]);
    expect(parts[0]?.meta?.[attachedSectionsMeta]).toEqual([
      { text: 'Innledning\n\nVi takker.', headers: ['Innledning'], page: 1 },
      { text: 'Kompetanse\n\nVi trenger fagfolk.', headers: ['Kompetanse'], page: 2 },
    ]);
    expect(parts[1]?.meta).not.toHaveProperty(attachedSectionsMeta);
  });

  it('a Word file in the prompt hands the run the sections of its docx-parts, with no page', async () => {
    const heading = (text: string) =>
      `<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const word = docxBodyBytes(
      heading('Ansvar') +
        paragraph('Den behandlingsansvarlige.') +
        heading('Kontakt') +
        paragraph('Skriv.'),
    );
    const { intake } = setUp([
      {
        // Mammoth's flat reading, and the docx-parts upload.convert keeps beside it (#1524).
        reading: pages('Ansvar Den behandlingsansvarlige. Kontakt Skriv.'),
        units: await docxParts(word),
      },
    ]);
    const file = {
      name: 'veileder.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      body: word,
    };

    const { parts } = await partsOf(await intake.store(principal, [file], capability));

    expect(parts.map((p) => (p.body.kind === 'text' ? p.body.text : ''))).toEqual([
      'Ansvar Den behandlingsansvarlige. Kontakt Skriv.',
    ]);
    expect(parts[0]?.meta?.[attachedSectionsMeta]).toEqual([
      { text: 'Ansvar\n\nDen behandlingsansvarlige.', headers: ['Ansvar'] },
      { text: 'Kontakt\n\nSkriv.', headers: ['Kontakt'] },
    ]);
  });

  it('a file in the prompt with no parts hands the run no sections', async () => {
    const { intake } = setUp([{ reading: pages('Side en.') }]);

    const { parts } = await partsOf(await intake.store(principal, [pdf(fileName)], capability));

    expect(parts[0]?.meta).not.toHaveProperty(attachedSectionsMeta);
  });
});
