import { Button, Tag, Textarea } from '@digdir/designsystemet-react';
import { useId, useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { newDatasetHref } from '../datasets/model';
import './setup-layout.css';

// Oppsett parts the definition cannot hold yet; kept in memory only, never sent to the API.

const kept = new Map<string, string>();

/** What was entered for this service in this page session, kept across area switches. */
const useKept = (service: string) => {
  const [, rerender] = useState(0);
  const update = (wish: string) => {
    kept.set(service, wish);
    rerender((n) => n + 1);
  };
  return [kept.get(service) ?? '', update] as const;
};

/** Forgets everything kept; on logout and in tests. */
export const forgetNotYetSaved = () => kept.clear();

const Part = ({
  id,
  label,
  help,
  coming,
  children,
}: {
  id: string;
  label: string;
  help: string;
  coming?: boolean;
  children: ReactNode;
}) => {
  const t = useT();
  return (
    <div className="stack-xs not-yet-saved" role="group" aria-labelledby={`${id}-label`}>
      <span className="not-yet-saved-head">
        <span id={`${id}-label`} className="area-label">
          {label}
        </span>
        {coming ? (
          <Tag data-size="sm" data-color="neutral">
            {t('setupList.comingTag')}
          </Tag>
        ) : null}
      </span>
      <span id={`${id}-help`} className="meta area-help">
        {help}
      </span>
      {children}
    </div>
  );
};

/** Web pages and own documents under Kunnskap, as new document collections for this service. */
export const MoreSources = ({ service, canCreate }: { service: string; canCreate: boolean }) => {
  const t = useT();
  const id = useId();
  const parts = [
    ['web', 'setupList.webPages', 'setupList.webPagesHelp'],
    ['upload', 'setupList.ownDocuments', 'setupList.ownDocumentsHelp'],
  ] as const;
  return (
    <>
      {parts.map(([kind, label, help]) => (
        <Part key={kind} id={`${id}-${kind}`} label={t(label)} help={t(help)}>
          {!canCreate ? null : (
            <Button asChild variant="secondary" data-size="sm" className="align-start">
              <a href={newDatasetHref(kind, service)} aria-describedby={`${id}-${kind}-label`}>
                {t('setupList.createDataset')}
              </a>
            </Button>
          )}
        </Part>
      ))}
    </>
  );
};

/** The owner's own words about what the service should give, under Sluttresultat. */
export const ResultWish = ({ service, readOnly }: { service: string; readOnly: boolean }) => {
  const t = useT();
  const id = useId();
  const [wish, update] = useKept(service);
  return (
    <Part
      id={`${id}-wish`}
      label={t('setupList.resultWish')}
      help={t('setupList.resultWishHelp')}
      coming
    >
      <Textarea
        rows={3}
        aria-labelledby={`${id}-wish-label`}
        aria-describedby={`${id}-wish-help ${id}-wish-note`}
        readOnly={readOnly}
        value={wish}
        onChange={(e) => update(e.target.value)}
      />
      <p id={`${id}-wish-note`} className="meta">
        {t('setupList.notSavedYet')}
      </p>
    </Part>
  );
};
