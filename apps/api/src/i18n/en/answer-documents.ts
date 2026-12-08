import type { Translation } from '@genai/i18n';
import type { answerDocuments as nb } from '../nb/answer-documents.js';

export const answerDocuments = {
  sources: 'Sources',
  page: 'p. {page}',
  untitled: 'Answer',
} satisfies Translation<typeof nb>;
