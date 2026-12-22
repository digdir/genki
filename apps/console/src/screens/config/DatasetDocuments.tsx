import {
  Alert,
  Button,
  Pagination,
  Paragraph,
  Textfield,
  usePagination,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState, type FormEvent } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { EmptyState, ErrorState, Loading } from '../../states';
import type { DatasetDocumentsPage } from '../../types';
import { TableRegion } from '../../ui';
import { DocumentPartsButton } from './DocumentPartsButton';

const pageSize = 20;

const Pages = ({
  page,
  answer,
  onPage,
}: {
  page: number;
  answer: DatasetDocumentsPage;
  onPage: (page: number) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const counted = Math.max(1, Math.ceil((answer.found ?? answer.total) / pageSize));
  // An engine that cannot count exactly may have more than it says.
  const more = !answer.totalExact && answer.documents.length === pageSize;
  const totalPages = Math.max(counted, more ? page + 1 : page);
  const { pages, prevButtonProps, nextButtonProps, hasPrev, hasNext } = usePagination({
    currentPage: page,
    totalPages,
    showPages: 7,
  });
  if (totalPages < 2) return null;
  return (
    <Pagination aria-label={t('datasets.documentPages')} data-size="sm">
      <Pagination.List>
        <Pagination.Item>
          <Pagination.Button {...prevButtonProps} onClick={() => hasPrev && onPage(page - 1)}>
            {t('datasets.previousPage')}
          </Pagination.Button>
        </Pagination.Item>
        {pages.map(({ page: n, itemKey, buttonProps }) => (
          <Pagination.Item key={itemKey}>
            {buttonProps ? (
              <Pagination.Button
                {...buttonProps}
                aria-label={t('datasets.pageNumber', { page: n })}
                onClick={() => onPage(Number(n))}
              >
                {f.number(Number(n))}
              </Pagination.Button>
            ) : (
              <span aria-hidden="true">…</span>
            )}
          </Pagination.Item>
        ))}
        <Pagination.Item>
          <Pagination.Button {...nextButtonProps} onClick={() => hasNext && onPage(page + 1)}>
            {t('datasets.nextPage')}
          </Pagination.Button>
        </Pagination.Item>
      </Pagination.List>
    </Pagination>
  );
};

/** A dataset's documents, found by title; `base` is the dataset's path. */
export const DatasetDocuments = ({ api, base }: { api: ApiClient; base: string }) => {
  const t = useT();
  const f = useFormat();
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState({ query: '', page: 1 });
  const [state, retry] = useAsync(
    (signal) =>
      api.datasetDocuments(
        base,
        { limit: pageSize, offset: (asked.page - 1) * pageSize, query: asked.query },
        signal,
      ),
    [api, base, asked],
  );
  // The last page stays while the next is read, so the reader keeps their place.
  const [last, setLast] = useState<{ query: string; page: DatasetDocumentsPage }>();
  if (state.status === 'ready' && state.data !== last?.page)
    setLast({ query: asked.query, page: state.data });
  const unsupported =
    state.status === 'error' &&
    state.error instanceof ApiError &&
    state.error.problem?.type === 'urn:genai:problem:dataset-documents-unsupported';
  if (unsupported)
    return (
      <Alert data-color="info" data-size="sm">
        {t('datasets.documentsUnsupported')}
      </Alert>
    );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAsked({ query: typed.trim(), page: 1 });
  };
  const answer =
    state.status === 'ready' ? state.data : last?.query === asked.query ? last.page : undefined;
  const count = answer && (answer.found ?? answer.total);
  const unlisted = answer?.statusCounts
    ? answer.statusCounts.failed + answer.statusCounts.pending
    : 0;
  return (
    <div className="stack">
      {answer && !answer.listing.query ? null : (
        <form className="toolbar" role="search" onSubmit={submit}>
          <Textfield
            label={t('datasets.searchTitles')}
            description={t('datasets.searchTitlesHint')}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          <Button type="submit">{t('datasets.searchDocuments')}</Button>
        </form>
      )}
      {state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={retry} />
      ) : !answer ? (
        <Loading label={t('datasets.documentsLoading')} shape="table" onRetry={retry} />
      ) : answer.documents.length === 0 ? (
        <EmptyState title={t('datasets.noDocuments')} />
      ) : (
        <div className="stack" aria-busy={state.status === 'loading'}>
          <Paragraph data-size="sm" className="meta" role="status">
            {t(answer.totalExact ? 'datasets.documentCount' : 'datasets.documentCountAbout', {
              count: count ?? 0,
            })}
          </Paragraph>
          <TableRegion label={t('datasets.tabDocuments')}>
            <table className="ds-table">
              <thead>
                <tr>
                  <th scope="col">{t('datasets.colTitle')}</th>
                  <th scope="col">{t('datasets.colPieces')}</th>
                  <th scope="col">{t('datasets.colParts')}</th>
                </tr>
              </thead>
              <tbody>
                {answer.documents.map((doc) => (
                  <tr key={doc.id}>
                    <th scope="row" className="row-head">
                      {doc.title ?? doc.id}
                    </th>
                    <td>{doc.chunkCount === undefined ? '–' : f.number(doc.chunkCount)}</td>
                    <td>
                      <DocumentPartsButton api={api} base={base} doc={doc} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableRegion>
        </div>
      )}
      {unlisted > 0 ? (
        <Paragraph data-size="sm" className="meta">
          {t('datasets.documentsUnlisted', { count: unlisted })}
        </Paragraph>
      ) : null}
      {answer ? (
        <Pages page={asked.page} answer={answer} onPage={(page) => setAsked({ ...asked, page })} />
      ) : null}
    </div>
  );
};
