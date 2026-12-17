import {
  Button,
  Heading,
  Link,
  Paragraph,
  Search,
  Skeleton,
  Table,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { LayersIcon } from '@navikt/aksel-icons';
import { useId, useState, type ReactNode } from 'react';
import { useT } from './i18n.js';

/** What a work file is. A note comes with the notes block; the type is here so the page is ready. */
export type WorkFileKind = 'table' | 'figure' | 'note';

/** One row on «Arbeidsfiler»: something the reader made while working, not a file they uploaded. */
export interface WorkFile {
  id: string;
  name: string;
  kind: WorkFileKind;
  /** Where it was made or used: a thread's or a project's name. Left out, the cell is empty. */
  usedIn?: string | undefined;
  /** When it last changed, in milliseconds. */
  changedAt: number;
  /** Where it opens. Without an address of its own yet, the row's name is a button. */
  href?: string | undefined;
}

export interface WorkFilesProps {
  /** The reader's work files, newest first. Undefined while they load. */
  files: readonly WorkFile[] | undefined;
  /** The files could not be read. */
  failed?: boolean | undefined;
  /** Reads them again after a failure, behind «Prøv igjen». */
  onRetry?: (() => void) | undefined;
  /** A click on a file's name. */
  onOpen?: ((file: WorkFile) => void) | undefined;
  /** Where the notes block goes, under the list, once it is built. */
  notes?: ReactNode;
  /** «I dag» is reckoned from it; the clock by default. */
  now?: number | undefined;
  /** The heading's level: 1 on a page of its own, 2 under a host's own title. */
  headingLevel?: 1 | 2 | undefined;
}

const kindKey = {
  table: 'documents.workKindTable',
  figure: 'documents.workKindFigure',
  note: 'documents.workKindNote',
} as const;

/** «Arbeidsfiler»: tables, figures and later notes the reader made, in one list they can search. */
export const WorkFiles = ({
  files,
  failed,
  onRetry,
  onOpen,
  notes,
  now = Date.now(),
  headingLevel = 1,
}: WorkFilesProps) => {
  const t = useT();
  const f = useFormat();
  const statusId = useId();
  const [query, setQuery] = useState('');
  // The search box goes while the list reloads, so its words go too.
  if (files === undefined && query !== '') setQuery('');
  const wanted = query.trim().toLocaleLowerCase();
  const shown = files?.filter((file) => file.name.toLocaleLowerCase().includes(wanted));
  const changed = (at: number) =>
    f.date(at, 'short') === f.date(now, 'short') ? t('documents.workToday') : f.date(at, 'short');

  return (
    <article className="uib-work-files">
      <div>
        <Heading level={headingLevel} data-size="md">
          {t('documents.work')}
        </Heading>
        <Paragraph className="uib-work-files-lead">{t('documents.workLead')}</Paragraph>
      </div>
      {failed ? (
        <div className="uib-work-files-failed">
          <Paragraph data-size="sm">{t('documents.workFailed')}</Paragraph>
          {onRetry ? (
            <Button variant="tertiary" data-size="sm" onClick={onRetry}>
              {t('documents.workRetry')}
            </Button>
          ) : null}
        </div>
      ) : files === undefined ? (
        <div aria-busy="true" aria-label={t('documents.workLoading')}>
          <Skeleton variant="rectangle" height="6rem" />
        </div>
      ) : files.length === 0 ? (
        <Paragraph className="uib-work-files-empty">{t('documents.workEmpty')}</Paragraph>
      ) : (
        <>
          {/* The form makes Search.Clear (a reset) work; the table filters as the person types. */}
          <search className="uib-work-files-search">
            <form onSubmit={(event) => event.preventDefault()} onReset={() => setQuery('')}>
              <Search>
                <Search.Input
                  aria-label={t('documents.workSearch')}
                  aria-describedby={statusId}
                  placeholder={t('documents.workSearch')}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
                <Search.Clear />
              </Search>
            </form>
          </search>
          <Paragraph asChild data-size="sm">
            <output id={statusId} className="uib-work-files-status">
              {wanted && shown?.length === 0 ? t('documents.workNoMatch') : null}
            </output>
          </Paragraph>
          {shown && shown.length > 0 ? (
            <Table data-size="sm" className="uib-work-files-table">
              <Table.Head>
                <Table.Row>
                  <Table.HeaderCell scope="col">{t('documents.workName')}</Table.HeaderCell>
                  <Table.HeaderCell scope="col">{t('documents.workKind')}</Table.HeaderCell>
                  <Table.HeaderCell scope="col">{t('documents.workUsedIn')}</Table.HeaderCell>
                  <Table.HeaderCell scope="col">{t('documents.workChanged')}</Table.HeaderCell>
                </Table.Row>
              </Table.Head>
              <Table.Body>
                {shown.map((file) => (
                  <Table.Row key={file.id}>
                    <Table.Cell>
                      {file.href ? (
                        <Link href={file.href} onClick={onOpen && (() => onOpen(file))}>
                          {file.name}
                        </Link>
                      ) : !onOpen ? (
                        file.name
                      ) : (
                        <Link asChild>
                          <button
                            type="button"
                            className="uib-work-files-open"
                            onClick={() => onOpen(file)}
                          >
                            {file.name}
                          </button>
                        </Link>
                      )}
                    </Table.Cell>
                    <Table.Cell>{t(kindKey[file.kind])}</Table.Cell>
                    <Table.Cell>{file.usedIn ?? ''}</Table.Cell>
                    <Table.Cell>{changed(file.changedAt)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          ) : null}
        </>
      )}
      {notes}
    </article>
  );
};

export interface WorkFilesLinkProps {
  /** `page` on «Arbeidsfiler», else left out. */
  current?: 'page' | undefined;
  /** Opens «Arbeidsfiler». It has no address yet, so it is a button. */
  onOpen: () => void;
}

/** «Arbeidsfiler» in the side panel, under «Ny tråd», beside «Prosjekter». */
export const WorkFilesLink = ({ current, onOpen }: WorkFilesLinkProps) => {
  const t = useT();
  return (
    // ds-ok: drawn as «Prosjekter» and the thread rows beside it in the side panel, not a Button.
    <button type="button" className="uib-work-files-link" aria-current={current} onClick={onOpen}>
      <LayersIcon aria-hidden="true" />
      {t('documents.work')}
    </button>
  );
};
