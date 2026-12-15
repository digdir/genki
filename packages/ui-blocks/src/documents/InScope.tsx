// «Dokumentene som blir med», the dev boards' box under the filter (dev-filter-panel; «9 ·
// Filtrering», choice 7): how many documents the next question reads from, on a neutral ground,
// and, where the host has them, the documents themselves, each with a tick to leave it out.
import { Button, Checkbox, Input } from '@digdir/designsystemet-react';
import { ChevronDownIcon, ChevronUpIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState } from 'react';
import { corpusName, type CorpusOption } from '../corpus/Corpus.js';
import { classes } from '../dom.js';
import { useT } from './i18n.js';

/** A document the next question reads from, as the host knows it. */
export interface DocumentInScope {
  id: string;
  title: string;
  /** Its type, drawn as a tag: «Evaluering». */
  type?: string | undefined;
  /** Who published it. */
  organisation?: string | undefined;
  year?: number | string | undefined;
  pages?: number | undefined;
  /** Ticked: it is read. Unticked: the reader left it out. */
  included: boolean;
}

export interface DocumentsInScopeProps {
  /** How many documents the next question reads from; the summary is drawn only when known. */
  count?: number | undefined;
  /** How many the collection has in all. */
  total?: number | undefined;
  /** The collection, which names the summary: «… i Kudos». */
  corpus?: CorpusOption | undefined;
  /** The documents, in the order the host lists them. The list is drawn only with them. */
  documents?: readonly DocumentInScope[] | undefined;
  /** The reader ticked or unticked a document. Without it the ticks cannot be changed. */
  onIncludedChange?: ((id: string, included: boolean) => void) | undefined;
  /** The search the host lists `documents` for; with `onQueryChange` the box filters none. */
  query?: string | undefined;
  /** The reader typed in the search: the host lists the documents that match. */
  onQueryChange?: ((query: string) => void) | undefined;
  /** How many documents the filter and the search keep; `documents` are the first of them. */
  matching?: number | undefined;
  /** «Vis 25 til»: the host lists `step` more. Drawn while fewer than `matching` are listed. */
  onShowMore?: (() => void) | undefined;
  /** How many documents «Vis … til» adds. */
  step?: number | undefined;
  /** The host's list is on its way, or it could not be had; `onRetry` asks for it again. */
  listing?: 'loading' | 'failed' | undefined;
  /** Why the list could not be had, said in place of «Fikk ikke hentet dokumentene.». */
  failure?: string | undefined;
  onRetry?: (() => void) | undefined;
  /** How many documents the reader has left out in all, also those not listed now. */
  leftOut?: number | undefined;
  /** The most documents the reader may leave out: from there a ticked box cannot be unticked. */
  maxLeftOut?: number | undefined;
  /** Open when it first shows; the reader folds it with «Skjul». */
  defaultOpen?: boolean | undefined;
  headingLevel?: 3 | 4 | 5 | 6 | undefined;
  className?: string | undefined;
}

/** The documents the next question reads from: their number, and the list where the host has it. */
export const DocumentsInScope = ({
  count,
  total,
  corpus,
  documents,
  onIncludedChange,
  query: hostQuery,
  onQueryChange,
  matching,
  onShowMore,
  step = 25,
  listing,
  failure,
  onRetry,
  leftOut,
  maxLeftOut,
  defaultOpen = true,
  headingLevel = 3,
  className,
}: DocumentsInScopeProps) => {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  // Where «Vis … til» was pressed: if the focus went with the button, it goes to the first new document.
  const moreFrom = useRef<number | undefined>(undefined);
  const list = useRef<HTMLUListElement>(null);
  const listedNow = documents?.length ?? 0;
  const left = matching === undefined ? 0 : matching - listedNow;
  useEffect(() => {
    const from = moreFrom.current;
    if (from === undefined || listedNow <= from) return;
    moreFrom.current = undefined;
    const page = list.current?.ownerDocument;
    if (left > 0 || (page?.activeElement && page.activeElement !== page.body)) return;
    list.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[from]?.focus();
  }, [listedNow, left]);
  const name = corpusName(corpus) ?? t('corpus.unnamed');
  const summary =
    count === undefined
      ? undefined
      : total === undefined
        ? t('documents.inScopeCountOnly', { count, name })
        : t('documents.inScopeCount', { count, total, name });
  const listed = documents ?? [];
  // The host searches and pages the list, so the box draws its search though no page is listed.
  const hostLists = onQueryChange !== undefined;
  if (summary === undefined && listed.length === 0 && !hostLists) return null;

  const searched = hostLists ? (hostQuery ?? '') : query;
  const needle = query.trim().toLocaleLowerCase(t.locale);
  const shown =
    needle && !hostLists
      ? listed.filter((document) =>
          [document.title, document.organisation ?? ''].some((text) =>
            text.toLocaleLowerCase(t.locale).includes(needle),
          ),
        )
      : listed;
  const more = Math.min(step, left);
  const full = maxLeftOut !== undefined && (leftOut ?? 0) >= maxLeftOut;
  // «Snevre inn» only where «Vis … til», if any, cannot list the rest at once.
  const unreachable = left > (onShowMore ? step : 0);
  // Said politely as it changes: how many are listed of those matching.
  const status = hostLists
    ? [
        !matching || listing === 'failed'
          ? undefined
          : t('documents.inScopeShowing', { shown: listed.length, total: matching }),
        unreachable && listing !== 'failed' ? t('documents.inScopeNarrow') : undefined,
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  // At the most that may go, each ticked box points here: why it cannot be unticked.
  const fullId = `${id}-full`;
  const searchHintId = `${id}-search-hint`;
  const failed =
    listing === 'failed' ? (
      <div className="uib-documents-scope-failed">
        <p className="uib-documents-scope-hint">{failure ?? t('documents.inScopeFailed')}</p>
        {onRetry ? (
          <Button variant="tertiary" data-size="sm" onClick={onRetry}>
            {t('documents.inScopeRetry')}
          </Button>
        ) : null}
      </div>
    ) : null;
  const Heading = `h${headingLevel}` as 'h3';

  return (
    <section className={classes('uib-documents-scope', className)} aria-labelledby={`${id}-title`}>
      <Heading className="uib-documents-scope-heading">
        <button
          type="button"
          className="uib-documents-scope-toggle"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen((shown) => !shown)}
        >
          <span id={`${id}-title`} className="uib-documents-scope-title">
            {t('documents.inScope')}
          </span>{' '}
          <span className="uib-documents-scope-fold">
            {open ? t('documents.inScopeHide') : t('documents.inScopeShow')}
            {open ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
          </span>
        </button>
      </Heading>

      <div id={`${id}-body`} className="uib-documents-scope-body" hidden={!open}>
        {summary === undefined ? null : (
          // A live region from its first render, so a tick's new count is heard and the first is not.
          <p className="uib-documents-scope-summary" role="status">
            {summary}
          </p>
        )}

        {listed.length > 0 || hostLists ? (
          <>
            <p className="uib-documents-scope-hint">
              {hostLists ? (
                <>
                  {t('documents.inScopeUntick')}{' '}
                  <span id={searchHintId}>{t('documents.inScopeSearchHostHint')}</span>
                </>
              ) : (
                t('documents.inScopeHint')
              )}
            </p>
            <Input
              type="search"
              className="uib-documents-scope-search"
              aria-label={t('documents.inScopeSearch')}
              aria-describedby={hostLists ? searchHintId : undefined}
              placeholder={t(
                hostLists
                  ? 'documents.inScopeSearchHostPlaceholder'
                  : 'documents.inScopeSearchHint',
              )}
              value={searched}
              onChange={(event) =>
                hostLists
                  ? onQueryChange(event.currentTarget.value)
                  : setQuery(event.currentTarget.value)
              }
            />
            {failed && shown.length === 0 ? (
              failed
            ) : shown.length === 0 ? (
              <p className="uib-documents-scope-hint">
                {listing === 'loading'
                  ? t('documents.inScopeLoading')
                  : searched.trim() || !hostLists
                    ? t('documents.inScopeNone')
                    : t('documents.inScopeEmpty')}
              </p>
            ) : (
              <ul className="uib-documents-scope-list" aria-labelledby={`${id}-title`} ref={list}>
                {shown.map((document) => {
                  const about = [
                    document.organisation,
                    document.year === undefined ? undefined : String(document.year),
                    document.pages === undefined
                      ? undefined
                      : t('documents.pages', { count: document.pages }),
                  ].filter(Boolean);
                  const kept = full && document.included && onIncludedChange !== undefined;
                  return (
                    <li key={document.id}>
                      <Checkbox
                        className="uib-documents-scope-document"
                        checked={document.included}
                        readOnly={!onIncludedChange}
                        disabled={!onIncludedChange}
                        aria-disabled={kept || undefined}
                        aria-describedby={kept ? fullId : undefined}
                        onChange={(event) => {
                          const included = event.currentTarget.checked;
                          // Past the most that may go, the tick stays and the note says why.
                          if (!included && full) return;
                          onIncludedChange?.(document.id, included);
                        }}
                        label={
                          <span className="uib-documents-scope-text">
                            <span className="uib-documents-scope-name">{document.title}</span>
                            <span className="uib-documents-scope-about">
                              {document.type ? (
                                <span className="uib-documents-scope-type">{document.type}</span>
                              ) : null}
                              {about.length > 0 ? <span>{about.join(' · ')}</span> : null}
                            </span>
                          </span>
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            )}
            {failed && shown.length > 0 ? failed : null}
            {more > 0 && onShowMore && listing !== 'failed' ? (
              <Button
                variant="secondary"
                data-size="sm"
                className="uib-documents-scope-more"
                aria-disabled={listing === 'loading' || undefined}
                onClick={() => {
                  if (listing === 'loading') return;
                  moreFrom.current = listed.length;
                  onShowMore();
                }}
              >
                {t('documents.inScopeMore', { count: more })}
              </Button>
            ) : null}
            {hostLists || full ? (
              <p className="uib-documents-scope-status" role="status">
                {status}
                {full && status ? ' ' : null}
                {full ? (
                  <span id={fullId}>{t('documents.inScopeLeftOutMax', { max: maxLeftOut })}</span>
                ) : null}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
};
