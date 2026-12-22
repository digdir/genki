import { DocumentParts } from '@genai/ui-blocks/document-parts';
import '@genai/ui-blocks/document-parts.css';
import { ApiError, type ApiClient } from '../../api';
import { useT, type PlainKey } from '../../i18n';
import type { DatasetDocument } from '../../types';

const problems: Record<string, PlainKey> = {
  'urn:genai:problem:dataset-parts-not-ready': 'datasets.partsNotReady',
  'urn:genai:problem:dataset-documents-unsupported': 'datasets.documentsUnsupported',
  'urn:genai:problem:dataset-document-not-found': 'datasets.documentNotFound',
};

/** The parts genki split a document into, read with the console's login. */
export const DocumentPartsWindow = ({
  api,
  base,
  doc,
  onClose,
}: {
  api: ApiClient;
  base: string;
  doc: DatasetDocument;
  onClose: () => void;
}) => {
  const t = useT();
  return (
    <DocumentParts
      title={doc.title ?? doc.id}
      facts={[
        [t('datasets.documentId'), doc.id],
        [t('datasets.documentAddress'), doc.url],
      ]}
      {...(doc.fields ? { fields: doc.fields } : {})}
      load={(place, signal) => api.documentParts(base, doc.id, place, signal)}
      loadPdf={(file, signal) => api.documentPdf(base, doc.id, file, signal)}
      explain={(error) => {
        const key = error instanceof ApiError ? problems[error.problem?.type ?? ''] : undefined;
        return key && t(key);
      }}
      onClose={onClose}
    />
  );
};
