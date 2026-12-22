// One-page PDFs with the same two paragraphs, for the places a page's own geometry can move a box.

export interface PageShape {
  rotate?: number;
  crop?: [number, number, number, number];
}

export const pageCases: Record<string, PageShape> = {
  plain: {},
  rotated: { rotate: 90 },
  cropped: { crop: [40, 300, 560, 800] },
};

const paragraphs = [
  [720, 'Organisasjon og ledelse i direktoratet'],
  [660, 'Ved utgangen av 2023 hadde direktoratet 838 ansatte fordelt'],
  [646, 'mellom kontorene i Oslo, Trondheim og Stavanger.'],
  [560, 'Ledergruppen besto av sju avdelinger og en stab, som hver'],
  [546, 'rapporterer til toppledelsen gjennom hele perioden.'],
] as const;

export const pdfWith = ({ rotate = 0, crop }: PageShape): Uint8Array => {
  // A rotated page's text is written turned, so it reads upright once the page is turned back.
  const content = paragraphs
    .map(([y, text]) =>
      rotate === 90
        ? `BT /F1 12 Tf 0 1 -1 0 ${595 - (y - 247)} 72 Tm (${text}) Tj ET`
        : `BT /F1 12 Tf 1 0 0 1 72 ${y} Tm (${text}) Tj ET`,
    )
    .join('\n');
  const page = [
    '/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]',
    ...(crop ? [`/CropBox [${crop.join(' ')}]`] : []),
    ...(rotate ? [`/Rotate ${rotate}`] : []),
    '/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R',
  ].join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< ${page} >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
};
