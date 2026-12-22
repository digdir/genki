import { Button } from '@digdir/designsystemet-react';
import { lazy, Suspense, useState } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import type { DatasetDocument } from '../../types';

const DocumentPartsWindow = lazy(() =>
  import('./DocumentPartsWindow').then((m) => ({ default: m.DocumentPartsWindow })),
);

/** «Vis deler», which opens the document's parts over the page. */
export const DocumentPartsButton = ({
  api,
  base,
  doc,
}: {
  api: ApiClient;
  base: string;
  doc: DatasetDocument;
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        data-size="sm"
        aria-haspopup="dialog"
        aria-label={t('datasets.showPartsOf', { title: doc.title ?? doc.id })}
        onClick={() => setOpen(true)}
      >
        {t('datasets.showParts')}
      </Button>
      {open ? (
        <Suspense>
          <DocumentPartsWindow api={api} base={base} doc={doc} onClose={() => setOpen(false)} />
        </Suspense>
      ) : null}
    </>
  );
};
