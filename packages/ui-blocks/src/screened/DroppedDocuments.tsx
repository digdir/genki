import { Button, Details, Link, List, Paragraph } from '@digdir/designsystemet-react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';

export interface DroppedDocument {
  id: string;
  title: string;
  url?: string | undefined;
  reason: string;
}

export interface DroppedDocumentsProps {
  documents: readonly DroppedDocument[];
  addedBack?: readonly string[] | undefined;
  onAddBack?: ((document: DroppedDocument) => void) | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

export const DroppedDocuments = ({
  documents,
  addedBack = [],
  onAddBack,
  disabled,
  className,
}: DroppedDocumentsProps) => {
  const t = useT();
  if (documents.length === 0) return null;
  return (
    <Details className={classes('uib-screened', className)} data-size="sm">
      <Details.Summary>{t('screened.title', { count: documents.length })}</Details.Summary>
      <Details.Content>
        <List.Unordered className="uib-screened-list">
          {documents.map((document) => {
            const added = addedBack.includes(document.id);
            return (
              <List.Item key={document.id} className="uib-screened-item">
                <div className="uib-screened-text">
                  {document.url ? (
                    <Link href={document.url} target="_blank" rel="noreferrer">
                      {document.title}
                    </Link>
                  ) : (
                    <span>{document.title}</span>
                  )}
                  {document.reason ? (
                    <Paragraph className="uib-screened-reason" data-size="sm">
                      {document.reason}
                    </Paragraph>
                  ) : null}
                </div>
                {onAddBack ? (
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    aria-pressed={added}
                    aria-label={t('screened.addBackLabel', { title: document.title })}
                    disabled={disabled ?? false}
                    onClick={() => onAddBack(document)}
                  >
                    {added ? t('screened.added') : t('screened.addBack')}
                  </Button>
                ) : null}
              </List.Item>
            );
          })}
        </List.Unordered>
      </Details.Content>
    </Details>
  );
};
