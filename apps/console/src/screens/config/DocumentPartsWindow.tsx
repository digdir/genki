import { DocumentParts } from '@genai/ui-blocks/document-parts';
import '@genai/ui-blocks/document-parts.css';
import { useFormat } from '@genai/i18n/react';
import { ApiError, type ApiClient } from '../../api';
import { useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import type { DatasetDocument } from '../../types';

const problems: Record<string, PlainKey> = {
  'urn:genai:problem:dataset-parts-not-ready': 'datasets.partsNotReady',
  'urn:genai:problem:dataset-documents-unsupported': 'datasets.documentsUnsupported',
  'urn:genai:problem:dataset-document-not-found': 'datasets.documentNotFound',
};

const statuses: Record<NonNullable<DatasetDocument['status']>, PlainKey> = {
  indexed: 'datasets.docStatusIndexed',
  failed: 'datasets.docStatusFailed',
  pending: 'datasets.docStatusPending',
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
  const f = useFormat();
  // A search hit says little of its document, so the rest is read here.
  const [read] = useAsync(
    (signal) => (doc.status ? Promise.resolve(doc) : api.datasetDocument(base, doc.id, signal)),
    [api, base, doc.id],
  );
  const { status, url, original, fields } = read.status === 'ready' ? read.data : doc;
  return (
    <DocumentParts
      title={doc.title ?? doc.id}
      facts={[
        [t('datasets.documentStatus'), status && t(statuses[status])],
        [t('datasets.documentId'), doc.id],
        [t('datasets.documentAddress'), url],
        [t('datasets.documentOriginal'), original && `${original.name}, ${f.bytes(original.size)}`],
      ]}
      {...(fields ? { fields } : {})}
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
