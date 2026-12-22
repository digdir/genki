import type { DocumentPartsData, PartsPlace } from '@genai/ui-blocks/document-parts';
import type { DatasetDocumentDetail } from '../api/datasets';

type Unit = NonNullable<DocumentPartsData['unit']>;

/** A document's parts as the API gives them: a PDF by its pages, any other from its chunks. */
export const mockDocumentParts = (
  doc: DatasetDocumentDetail,
  { file, unit }: Omit<PartsPlace, 'from'>,
): DocumentPartsData => {
  const texts = doc.chunks?.map((chunk) => chunk.text) ?? (doc.excerpt ? [doc.excerpt] : []);
  const pdf = doc.original?.type === 'pdf';
  const title = doc.title ?? doc.id;
  const lines = [title, ...texts];
  const parts: Unit['parts'] = lines.map((text, seq) => ({
    key: String(seq),
    seq,
    kind: seq === 0 ? 'title' : 'text',
    level: null,
    layer: 'body',
    headingPath: seq === 0 ? [] : [title],
    text,
    start: null,
    end: null,
    regions: pdf
      ? [
          {
            unit: 1,
            box: [0.12, 0.08 + seq * 0.12, 0.88, 0.17 + seq * 0.12],
            start: null,
            end: null,
          },
        ]
      : [],
    searched: true,
    chunks: [{ id: `${doc.id}#${Math.max(0, seq - 1)}`, position: Math.max(0, seq - 1) }],
  }));
  return {
    files: [
      {
        number: 1,
        sha256: null,
        source: pdf ? 'index' : 'chunks',
        units: 1,
        unitKind: pdf ? 'page' : 'section',
        chunks: texts.length,
        positions: [0, Math.max(0, texts.length - 1)],
        ...(pdf ? { pdf: { available: false, reason: 'not-kept' }, parts: lines.length } : {}),
      },
    ],
    file,
    ...(unit === 1
      ? {
          unit: {
            unit,
            kind: pdf ? 'page' : 'section',
            label: null,
            width: null,
            height: null,
            parts,
            chunks: texts.map((text, position) => ({
              id: `${doc.id}#${position}`,
              position,
              text,
              contextLine: null,
              headingPath: [],
              pageFrom: pdf ? 1 : null,
              pageTo: pdf ? 1 : null,
              metadata: {},
              textStart: null,
              textEnd: null,
              parts: parts
                .filter((part) => part.chunks.some((chunk) => chunk.position === position))
                .map(({ key, kind, level, text: words }) => ({
                  key,
                  kind,
                  level,
                  unit: 1,
                  text: words.slice(0, 120),
                })),
            })),
          },
        }
      : {}),
  };
};
