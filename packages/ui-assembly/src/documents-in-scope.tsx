// «Dokumentene som blir med» from genki's list (issue 1593): the filter's documents, searched, each a tick.
import type { DocumentList, FilterSet, ListedDocument } from '@genai/client';
import { maxDocumentQueryLength, maxDocumentsPage } from '@genai/contracts/document-list';
import { maxLeftOut } from '@genai/contracts/left-out';
import { DocumentsInScope, type CorpusOption, type DocumentInScope } from '@genai/ui-blocks';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DOCUMENTS_PAGE,
  FILTER_VALUES_LIMIT,
  type AssistantApi,
  type DatasetRef,
  type DocumentsPage,
} from './api.js';
import { useT } from './i18n.js';
import type { CorpusProfile, FieldSpec } from './profile.js';

/** How long the reader may pause in the search before the list is asked for again. */
export const SEARCH_PAUSE_MS = 300;

const none: readonly string[] = [];
const noneKnown: ReadonlySet<string> = new Set();

/** A count of the filter's documents less those left out that it is known to keep, so never too low. */
export const lessLeftOut = (count: number | undefined, keptOut: readonly string[]) =>
  count === undefined ? undefined : Math.max(0, count - keptOut.length);

/** What the filter's box lists, from `useAssistant`: the filter asked with, and what was taken out. */
export interface ListedScope {
  /** Changes with the collection, the thread and the filter, and with them the list. */
  key: string;
  /** The collection alone: one whose engine cannot list documents keeps the count alone. */
  collection: string;
  /** False while the filter a question would be asked with is not yet known. */
  ready: boolean;
  /** Why the filter cannot be asked with, such as a field with too many values chosen. */
  failed?: string | undefined;
  load: (page: DocumentsPage) => Promise<DocumentList>;
  leftOut: readonly string[];
  setIncluded: (id: string, included: boolean) => void;
  /** Forgets what was taken out of the collection, once its list can no longer be shown. */
  forget: () => void;
  /** The documents a page under `key` listed, which the filter keeps. */
  listed: (key: string, ids: readonly string[]) => void;
  fields: readonly FieldSpec[] | undefined;
  profile: CorpusProfile | undefined;
}

const textsOf = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap((one) =>
    typeof one === 'string' || typeof one === 'number' ? [String(one).trim()].filter(Boolean) : [],
  );

/** A listed document in the box: under its title «virksomhet, år», the profile's describing fields. */
export const inScopeOf = (
  document: ListedDocument,
  scope: Pick<ListedScope, 'fields' | 'profile' | 'leftOut'>,
  untitled: string,
): DocumentInScope => {
  const { profile, fields } = scope;
  // The type is the filter's first row already, and the number says nothing to the reader.
  const about = (profile?.about?.fields ?? fields?.map((field) => field.id) ?? []).filter(
    (id) => id !== profile?.typeField && id !== profile?.about?.idField,
  );
  const line = [...new Set(about.flatMap((id) => textsOf(document.fields[id])))].join(', ');
  return {
    id: document.id,
    title: document.title?.trim() || untitled,
    ...(line ? { organisation: line } : {}),
    included: !scope.leftOut.includes(document.id),
  };
};

/** genki's page, or a failure when the answer holds no list, so a stray answer draws no broken list. */
const listedIn = (found: DocumentList | undefined): DocumentList => {
  if (!Array.isArray(found?.documents)) throw new Error('no documents');
  return found;
};

/** Which of `ids` the filter still keeps, asked of genki with the id field narrowed to them. */
const stillKept = async (
  load: NonNullable<AssistantApi['loadDocuments']>,
  dataset: DatasetRef,
  filters: FilterSet | undefined,
  idField: FieldSpec,
  ids: readonly string[],
) => {
  const kept = new Set<string>();
  const step = Math.min(FILTER_VALUES_LIMIT, maxDocumentsPage);
  for (let from = 0; from < ids.length; from += step) {
    const chunk = ids.slice(from, from + step);
    const clause = {
      field: idField.id,
      type: 'multiselect' as const,
      'value-type': idField.integer ? ('integer' as const) : ('string' as const),
      'selected-options': idField.integer ? chunk.map(Number) : [...chunk],
    };
    const page = listedIn(
      await load(
        dataset,
        { fields: [...(filters?.fields ?? []), clause] },
        { limit: step, offset: 0 },
      ),
    );
    for (const document of page.documents) kept.add(document.id);
  }
  return kept;
};

/** The documents the reader left out, kept while the filter and the thread keep them (issue 1593, decision 3). */
export const useLeftOut = ({
  api,
  dataset,
  thread = '',
  filters,
  ready,
  idField,
}: {
  api: AssistantApi;
  dataset: DatasetRef | undefined;
  /** The thread on screen: another one, or «Ny tråd», forgets what was left out, as the filter belongs to it. */
  thread?: string | undefined;
  filters: FilterSet | undefined;
  ready: boolean;
  /** The field that holds a document's id; without it, what was left out stays as it is. */
  idField: FieldSpec | undefined;
}) => {
  const collection = dataset ? `${dataset.tenant ?? ''}/${dataset.key}` : '';
  const key = `${collection}#${thread}`;
  const [kept, setKept] = useState<{ key: string; ids: readonly string[] }>({ key, ids: none });
  const leftOut = kept.key === key ? kept.ids : none;
  // Another collection or thread forgets them, also on the way back: its ids say nothing of this one's.
  useEffect(
    () => setKept((current) => (current.key === key ? current : { key, ids: none })),
    [key],
  );
  const latest = useRef(leftOut);
  useEffect(() => {
    latest.current = leftOut;
  });
  // A filter not yet known, or too large to ask with, is none of the filters a page was listed for.
  const filterKey = ready ? JSON.stringify(filters ?? null) : 'unknown';
  const scope = `${key}|${filterKey}`;
  // The left-out documents this filter is known to keep: genki said so, or a page of it listed them.
  const [known, setKnown] = useState<{ scope: string; ids: ReadonlySet<string> }>({
    scope,
    ids: noneKnown,
  });
  const knownIds = known.scope === scope ? known.ids : noneKnown;
  const latestScope = useRef(scope);
  useEffect(() => {
    latestScope.current = scope;
  });
  const listed = useCallback((at: string, ids: Iterable<string>) => {
    if (at !== latestScope.current) return;
    setKnown((current) => ({
      scope: at,
      ids: new Set([...(current.scope === at ? current.ids : []), ...ids]),
    }));
  }, []);
  useEffect(() => {
    const asked = latest.current;
    const load = api.loadDocuments?.bind(api);
    if (!ready || !dataset || !idField || !load || asked.length === 0) return;
    let gone = false;
    stillKept(load, dataset, filters, idField, asked).then(
      (found) => {
        if (gone) return;
        setKept((current) =>
          current.key === key
            ? { key, ids: current.ids.filter((id) => found.has(id) || !asked.includes(id)) }
            : current,
        );
        listed(scope, found);
      },
      // genki could not say, so what was left out stays out, and the count does not count it.
      () => {},
    );
    return () => {
      gone = true;
    };
    // The filter, not the object that carries it, which is new on every render.
  }, [api, key, filterKey, ready, idField]);
  const setIncluded = useCallback(
    (id: string, included: boolean) =>
      setKept((current) => {
        const ids = current.key === key ? current.ids : none;
        if (included) return { key, ids: ids.filter((one) => one !== id) };
        if (ids.includes(id) || ids.length >= maxLeftOut) return { key, ids };
        return { key, ids: [...ids, id] };
      }),
    [key],
  );
  const forget = useCallback(() => setKept({ key, ids: none }), [key]);
  // Only these come off the count: one the filter may not keep would make it say too few.
  const keptOut = leftOut.filter((id) => knownIds.has(id));
  return { leftOut, keptOut, setIncluded, forget, listed, scope, collection };
};

interface Listed {
  key: string;
  documents: ListedDocument[];
  total?: number | undefined;
  listing?: 'loading' | 'failed' | undefined;
  /** Where the page that failed starts, when it was not the first: «Prøv igjen» asks for it alone. */
  failedAt?: number | undefined;
  /** A failure that asking again does not mend, said in place of «Prøv igjen». */
  problem?: Problem | undefined;
}

type Problem = 'search' | 'forbidden' | 'tooLarge';

const statusOf = (error: unknown) =>
  typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;

/** A 501 to a search is one the engine cannot do, a 403 a list the reader may not see, a 431 too long an address. */
const problemOf = (status: unknown, asked: string): Problem | undefined =>
  status === 501 && asked !== ''
    ? 'search'
    : status === 403
      ? 'forbidden'
      : status === 431
        ? 'tooLarge'
        : undefined;

const problems = {
  search: 'assembly.documentsNoSearch',
  forbidden: 'assembly.documentsForbidden',
  tooLarge: 'assembly.documentsTooLarge',
} as const;

export interface ListedDocumentsInScopeProps {
  scope: ListedScope;
  count?: number | undefined;
  total?: number | undefined;
  corpus?: CorpusOption | undefined;
  headingLevel?: 3 | 4 | 5 | 6 | undefined;
}

/** The box with genki's list: 25 at first, «Vis 25 til», and a search that asks genki again. */
export const ListedDocumentsInScope = ({
  scope,
  count,
  total,
  corpus,
  headingLevel,
}: ListedDocumentsInScopeProps) => {
  const t = useT();
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState('');
  useEffect(() => {
    const timer = setTimeout(
      () => setAsked(query.trim().slice(0, maxDocumentQueryLength)),
      SEARCH_PAUSE_MS,
    );
    return () => clearTimeout(timer);
  }, [query]);
  const latest = useRef(scope);
  useEffect(() => {
    latest.current = scope;
  });
  const key = `${scope.key}|${asked}`;
  const [listed, setListed] = useState<Listed>({ key: '', documents: [] });
  const [tries, setTries] = useState(0);
  // The collections whose engine answered that it cannot list documents.
  const [unlisted, setUnlisted] = useState<ReadonlySet<string>>(noneKnown);
  const { collection, failed } = scope;
  const listable = !unlisted.has(collection);
  useEffect(() => {
    if (!scope.ready || failed || !listable) return;
    let gone = false;
    const at = latest.current.key;
    setListed({ key, documents: [], listing: 'loading' });
    latest.current
      .load({ query: asked, limit: DOCUMENTS_PAGE, offset: 0 })
      .then(listedIn)
      .then(
        (found) => {
          if (gone) return;
          setListed({ key, documents: found.documents, total: found.total });
          latest.current.listed(
            at,
            found.documents.map((document) => document.id),
          );
        },
        (error: unknown) => {
          if (gone) return;
          const status = statusOf(error);
          // Only the plain list says the engine cannot list; a search it cannot do keeps the list.
          const cannotList = status === 501 && asked === '';
          if (cannotList) setUnlisted((all) => new Set(all).add(collection));
          else
            setListed({ key, documents: [], listing: 'failed', problem: problemOf(status, asked) });
          // With the ticks gone for good, nothing taken out may still go with a question.
          if (cannotList || status === 403) latest.current.forget();
        },
      );
    return () => {
      gone = true;
    };
    // `asked` and the collection are in `key`.
  }, [key, scope.ready, failed, listable, tries]);

  if (!listable)
    return (
      <DocumentsInScope count={count} total={total} corpus={corpus} headingLevel={headingLevel} />
    );

  const shown: Listed = failed
    ? { key, documents: [], listing: 'failed' }
    : listed.key === key
      ? listed
      : { key, documents: [], listing: 'loading' };
  const showMore = () => {
    const from = shown.documents.length;
    const at = scope.key;
    setListed((current) =>
      current.key === key ? { ...current, listing: 'loading', failedAt: undefined } : current,
    );
    scope
      .load({ query: asked, limit: DOCUMENTS_PAGE, offset: from })
      .then(listedIn)
      .then(
        (found) => {
          setListed((current) =>
            current.key === key
              ? {
                  key,
                  documents: [...current.documents, ...found.documents],
                  total: found.total ?? current.total,
                }
              : current,
          );
          latest.current.listed(
            at,
            found.documents.map((document) => document.id),
          );
        },
        (error: unknown) => {
          const status = statusOf(error);
          // An engine that stops listing between two pages keeps the count alone, as on the first page.
          if (status === 501 && asked === '') {
            setUnlisted((all) => new Set(all).add(collection));
            // By collection, not filter: the filter may have changed while the page loaded.
            if (latest.current.collection === collection) latest.current.forget();
            return;
          }
          setListed((current) =>
            current.key === key
              ? {
                  ...current,
                  listing: 'failed',
                  failedAt: from,
                  problem: problemOf(status, asked),
                }
              : current,
          );
        },
      );
  };

  return (
    <DocumentsInScope
      count={count}
      total={total}
      corpus={corpus}
      documents={shown.documents.map((document) =>
        inScopeOf(document, scope, t('sources.untitled')),
      )}
      onIncludedChange={scope.setIncluded}
      query={query}
      onQueryChange={setQuery}
      matching={shown.total}
      onShowMore={showMore}
      step={DOCUMENTS_PAGE}
      listing={shown.listing}
      failure={failed ?? (shown.problem ? t(problems[shown.problem]) : undefined)}
      // A filter too large to ask with, a search the engine cannot do, a 403 and a 431 fail the same way again.
      onRetry={
        failed || shown.problem
          ? undefined
          : shown.failedAt === undefined
            ? () => setTries((n) => n + 1)
            : showMore
      }
      leftOut={scope.leftOut.length}
      maxLeftOut={maxLeftOut}
      headingLevel={headingLevel}
    />
  );
};
