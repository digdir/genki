import { DocumentParts } from '@genai/ui-blocks/document-parts';
import '@genai/ui-blocks/document-parts.css';
import { useFormat } from '@genai/i18n/react';
import { ApiError, type ApiClient } from '../../api';
import type { DatasetDocument } from '../../api/datasets';
import { documentStatusKeys } from '../../data/datasets';
import { useT, type PlainKey } from '../../i18n';
import { sourceOf, typeOf, unitOf, yearOf } from './DocumentsTable';

const problems: Record<string, PlainKey> = {
  'urn:genai:problem:dataset-parts-not-ready': 'datasets.partsNotReady',
  'urn:genai:problem:dataset-documents-unsupported': 'datasets.partsUnsupported',
  'urn:genai:problem:dataset-document-not-found': 'datasets.documentNotFound',
};

/** The parts genki split a document into, read with the portal's login. */
export const PartsWindow = ({
  api,
  tenant,
  dataset,
  doc,
  onClose,
}: {
  api: ApiClient;
  tenant: string;
  dataset: string;
  doc: DatasetDocument;
  onClose: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const { original } = doc;
  return (
    <DocumentParts
      title={doc.title ?? doc.id}
      facts={[
        [t('datasets.factStatus'), t(documentStatusKeys[doc.status])],
        [t('datasets.factDocumentId'), doc.id],
        [t('datasets.factAddress'), doc.url],
        [
          t('datasets.factOriginal'),
          original
            ? t('datasets.originalValue', { name: original.name, size: f.bytes(original.size) })
            : undefined,
        ],
        [t('datasets.columnSource'), sourceOf(t, doc)],
        [t('datasets.columnType'), typeOf(doc)],
        [t('datasets.facetUnit'), unitOf(doc)],
        [t('datasets.facetYear'), yearOf(doc)],
      ]}
      fields={doc.fields}
      load={(place, signal) => api.datasets.documentParts(tenant, dataset, doc.id, place, signal)}
      loadPdf={(file, signal) => api.datasets.documentPdf(tenant, dataset, doc.id, file, signal)}
      explain={(error) => {
        const key = error instanceof ApiError ? problems[error.problem?.type ?? ''] : undefined;
        return key && t(key);
      }}
      onClose={onClose}
    />
  );
};
