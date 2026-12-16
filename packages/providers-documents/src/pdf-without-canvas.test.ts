import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const pdfOf = (objects: string[]) => {
  const all = ['<< /Type /Catalog /Pages 2 0 R >>', ...objects];
  let out = '%PDF-1.4\n';
  const offsets = all.map((body, i) => {
    const offset = Buffer.byteLength(out, 'latin1');
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
};

const stream = (body: string) =>
  `<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`;

const page = (font: string, text: string) => [
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
  stream(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`),
  font,
];

const helveticaPdf = pdfOf(
  page('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'Arsrapport 2025'),
);

const bitmapGlyph = String.fromCharCode(0x00, 0x7e, 0x42, 0x42, 0x42, 0x42, 0x7e, 0x00);
const type3Pdf = pdfOf([
  ...page(
    '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 8 8] /FontMatrix [0.125 0 0 0.125 0 0] /CharProcs << /a 6 0 R /b 6 0 R >> /Encoding << /Type /Encoding /Differences [97 /a /b] >> /FirstChar 97 /LastChar 98 /Widths [8 8] /Resources << >> >>',
    'abba',
  ),
  stream(`8 0 0 0 8 8 d1\n8 0 0 8 0 0 cm\nBI /W 8 /H 8 /IM true /BPC 1 ID ${bitmapGlyph} EI\n`),
]);

const withoutCanvas = `
import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@napi-rs/canvas')) throw new Error('blocked ' + specifier);
    return next(specifier, context);
  },
});
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const task = getDocument({
  data: new Uint8Array(Buffer.concat(chunks)),
  disableFontFace: true,
  useSystemFonts: false,
  useWorkerFetch: false,
  verbosity: 0,
});
const pdf = await task.promise;
const content = await (await pdf.getPage(1)).getTextContent();
process.stdout.write(JSON.stringify({ text: content.items.map((item) => item.str).join(''), canvas: typeof globalThis.DOMMatrix }));
await task.destroy();
`;

const readWithoutCanvas = (pdf: Buffer) => {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', withoutCanvas], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    input: pdf,
    encoding: 'utf8',
  });
  if (child.status !== 0) throw new Error(child.stderr);
  return { ...(JSON.parse(child.stdout) as { text: string; canvas: string }), log: child.stderr };
};

describe('PDF text extraction without the optional @napi-rs/canvas package, as the API and worker image installs it', () => {
  it('reads the text layer of a PDF with a standard font', () => {
    const result = readWithoutCanvas(helveticaPdf);

    expect(result.log).toContain('Cannot load "@napi-rs/canvas"');
    expect(result.canvas).toBe('undefined');
    expect(result.text).toBe('Arsrapport 2025');
  });

  it('reads the text layer of a PDF with a bitmap Type3 font, whose glyphs pdf.js draws with DOMMatrix', () => {
    const result = readWithoutCanvas(type3Pdf);

    expect(result.canvas).toBe('undefined');
    expect(result.text).toBe('abba');
  });
});
