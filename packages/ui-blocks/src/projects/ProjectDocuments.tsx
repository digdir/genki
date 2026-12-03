import { OwnDocuments, type OwnDocument } from '../documents/Documents.js';
import { limitText } from '../documents/uploadText.js';
import { useT } from './i18n.js';

const accept = [
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
].join(',');

/** «Egne dokumenter» in the form and on the project's page: `OwnDocuments` in the project's words. */
export const ProjectDocuments = ({
  items,
  maxBytes,
  onUpload,
  onRemove,
  count,
  headingLevel,
}: {
  items: readonly OwnDocument[];
  maxBytes: number;
  onUpload: (file: File) => unknown;
  onRemove: (id: string) => void;
  /** In the heading, on the project's page. */
  count?: number | undefined;
  headingLevel: 2 | 3;
}) => {
  const t = useT();
  return (
    <OwnDocuments
      documents={items}
      onUpload={onUpload}
      onRemove={onRemove}
      accept={accept}
      types={['PDF', 'Word', t('projects.documentsText')]}
      maxBytes={maxBytes}
      heading={
        count === undefined
          ? t('projects.documentsHeading')
          : t('projects.documentsHeadingCount', { count })
      }
      lead={t('projects.documentsLead')}
      hint={t('projects.documentsHint', { max: limitText(maxBytes) })}
      {...(count === undefined ? {} : { label: t('projects.documentsUpload') })}
      tag={false}
      showReady={count !== undefined}
      headingLevel={headingLevel}
    />
  );
};
