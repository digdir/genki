import type { Translation } from '@genai/i18n';
import type { answerDocuments as nb } from '../nb/answer-documents.js';

export const answerDocuments = {
  sources: 'Sources',
  page: 'p. {page}',
  untitled: 'Answer',
  figure: 'Figure {n}',
  extracted: 'Extracted by AI from the sources.',
} satisfies Translation<typeof nb>;
