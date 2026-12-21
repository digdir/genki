import {
  Button,
  Card,
  Divider,
  Heading,
  Paragraph,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileTextIcon,
  UploadIcon,
} from '@navikt/aksel-icons';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Markdown, visibleText, type MarkdownHighlight } from '../markdown/Markdown.js';
import { citedRange } from './citedRange.js';
import { isOwn } from './own.js';
import { excerptMarkdown, headingText } from './excerptMarkdown.js';
import { useT } from './i18n.js';
import { documentKeys, orderedExcerpts, type Pairing } from './pairing.js';
import { documentNumbers } from '../answer/citations.js';
import type {
  SourceDocument,
  SourceExcerpt,
  SourceSelection,
  SourceTarget,
  TextQuote,
} from './types.js';

type Level = 2 | 3 | 4 | 5 | 6;

/** One answer in the thread, as Kilder lists its excerpts. */
export interface ExcerptAnswer {
  /** The question it answers, under «Kilder til svar N». */
  question: string;
  sources: readonly SourceDocument[];
  /** Per source, the name it is shown by. */
  names: readonly string[];
  /** Its footnotes paired with what they cite: a row per excerpt, or per document's excerpts. */
  pairing: Pairing | undefined;
  /** The footnotes the thread's earlier answers drew, so the numbers run on from them. */
  offset?: number | undefined;
  /** Per footnote, the words it rests on, marked in its excerpt when it is shown whole. */
  quotes?: readonly (TextQuote | undefined)[] | undefined;
}

/** «Enkelte svar», one answer's excerpts, or «Hele tråden», every answer's. */
export type ExcerptScope = 'answer' | 'thread';

interface Row {
  /** Unique in the thread: the answer and the excerpt. */
  key: string;
  answer: number;
  /** What its footnotes lead to: the excerpt's chunk id, or when they name documents its document's key. */
  target: string;
  source: SourceDocument;
  excerpt: SourceExcerpt;
  name: string;
  /** The footnotes in its answer that lead to it, as indexes into the answer's footnotes. */
  citations: readonly number[];
  /** The numbers they are drawn with, run on through the thread. */
  numbers: readonly number[];
}

interface DocumentGroup {
  key: string;
  name: string;
  own: boolean;
  rows: Row[];
}

export interface ExcerptToolProps {
  /** The thread's answers, or the one answer when the app keeps no thread. */
  answers: readonly ExcerptAnswer[];
  /** Which answer is shown, and whose footnote `footnote` is. */
  answer: number;
  /** Without it, no «Hele tråden» and no stepping between the answers. */
  onAnswerChange?: ((index: number) => void) | undefined;
  /** Index in the shown answer's footnotes; none shows the list. */
  footnote: number | undefined;
  onFootnoteChange: (citation: number | undefined) => void;
  /** Without it, no «Åpne i dokumentvisning» button. */
  onOpenDocument?: ((selection: Required<SourceSelection>) => void) | undefined;
  /** Each request from outside to show a footnote, such as a footnote followed in the answer. */
  request?: SourceTarget | undefined;
  /** Escape, back to the footnote the reader followed in the answer. */
  onReturn?: (() => void) | undefined;
  /** The level of the groups' headings; the documents' titles are one under. */
  level: 2 | 3 | 4 | 5;
  /** Stands in the list for the shown answer without excerpts: its sources while they come, or why. */
  fallback?: ReactNode;
}

const yearOf = (date: string | undefined) => {
  const year = date ? new Date(date).getUTCFullYear() : Number.NaN;
  return Number.isNaN(year) ? undefined : String(year);
};

/** The answer's cited excerpts, in the order of their first footnote. */
const rowsOf = (answer: ExcerptAnswer, index: number, untitled: string): Row[] => {
  const { pairing, sources, names } = answer;
  const offset = answer.offset ?? 0;
  if (!pairing) return [];
  if (pairing.mode === 'document') {
    // Footnotes that name documents: each document's excerpts, under the document's number.
    const keys = documentKeys(sources);
    return [...documentNumbers(pairing)].flatMap(([key, n]): Row[] => {
      const at = keys.indexOf(key);
      const source = sources[at];
      if (!source) return [];
      const citations = pairing.uses.get(key) ?? [];
      return orderedExcerpts(source).map((excerpt) => ({
        key: `${index}:${key}:${excerpt.chunkId}`,
        answer: index,
        target: key,
        source,
        excerpt,
        name: names[at] || untitled,
        citations,
        numbers: [n + offset],
      }));
    });
  }
  // The map's order is the order of first citation.
  return [...pairing.numbers.keys()].flatMap((chunkId): Row[] => {
    const at = sources.findIndex((s) => s.excerpts.some((e) => e.chunkId === chunkId));
    const source = sources[at];
    const excerpt = source?.excerpts.find((e) => e.chunkId === chunkId);
    if (!source || !excerpt) return [];
    const citations = pairing.uses.get(chunkId) ?? [];
    return [
      {
        key: `${index}:${chunkId}`,
        answer: index,
        target: chunkId,
        source,
        excerpt,
        name: names[at] || untitled,
        citations,
        numbers: citations.map((i) => i + 1 + offset),
      },
    ];
  });
};

/** One document across the thread: its id, or else its own file's or its title's name. */
const documentKey = (row: Row) =>
  row.source.documentId ?? `${isOwn(row.source) ? 'own' : 'title'}:${row.name}`;

/** The documents in the order their first row comes, each with its rows in that order. */
const documentsOf = (rows: readonly Row[]): DocumentGroup[] => {
  const documents = new Map<string, DocumentGroup>();
  for (const row of rows) {
    const key = documentKey(row);
    const document = documents.get(key);
    if (document) document.rows.push(row);
    else documents.set(key, { key, name: row.name, own: isOwn(row.source), rows: [row] });
  }
  return [...documents.values()];
};

/** Kilder for answers that cite excerpts (dev-kilder-hoyre-h1b): the whole thread or one answer. */
export const ExcerptTool = ({
  answers,
  answer,
  onAnswerChange,
  footnote,
  onFootnoteChange,
  onOpenDocument,
  request,
  onReturn,
  level,
  fallback,
}: ExcerptToolProps) => {
  const t = useT();
  const groupId = useId();
  const [scope, setScope] = useState<ExcerptScope>('answer');
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const title = useRef<HTMLHeadingElement>(null);
  const stepped = useRef(false);
  const left = useRef<string | undefined>(undefined);
  // Which of a document's excerpts is shown, when the footnote names the whole document.
  const [picked, setPicked] = useState<string | undefined>(undefined);
  // Back on the list, the choice is spent: a footnote followed later opens its document's first.
  if (footnote === undefined && picked !== undefined) setPicked(undefined);
  // A new request from outside, such as a figure cell's mark, spends the choice too.
  const [asked, setAsked] = useState(request);
  if (asked !== request) {
    setAsked(request);
    setPicked(undefined);
  }

  const threaded = onAnswerChange !== undefined;
  const inThread = threaded && scope === 'thread';
  const untitled = t('sources.untitled');
  const rowsByAnswer = useMemo(
    () => answers.map((a, i) => rowsOf(a, i, untitled)),
    [answers, untitled],
  );
  // What the list shows, in footnote order: by answer, then by each excerpt's first footnote.
  const visible = useMemo(
    () => (inThread ? rowsByAnswer.flat() : (rowsByAnswer[answer] ?? [])),
    [inThread, rowsByAnswer, answer],
  );

  const shownAnswer = answers[answer];
  const target = footnote === undefined ? undefined : shownAnswer?.pairing?.targets[footnote];
  const leads =
    target === undefined ? [] : (rowsByAnswer[answer] ?? []).filter((row) => row.target === target);
  // The row chosen, else the excerpt asked for, such as a figure cell's, else the document's first.
  const shown =
    leads.find((row) => row.key === picked) ??
    leads.find((row) => row.excerpt.chunkId === request?.chunkId) ??
    leads[0];
  const quote = footnote === undefined ? undefined : shownAnswer?.quotes?.[footnote];
  const shownText = shown ? excerptMarkdown(shown.excerpt.text) : '';
  const highlight = useMemo((): MarkdownHighlight | undefined => {
    if (!quote || !shownText) return undefined;
    const drawn = visibleText(shownText, false);
    const range = citedRange(shown?.excerpt.text ?? '', drawn.text, quote);
    return range
      ? {
          hits: [{ itemId: 'cited', ...range, className: 'uib-sources-cited' }],
          offsets: drawn.offsets,
        }
      : undefined;
  }, [quote, shownText, shown]);

  // Focus: the document on the way in, the step pressed on a step, the row on the way back.
  useEffect(() => {
    if (shown) {
      left.current = shown.key;
      if (stepped.current) stepped.current = false;
      else title.current?.focus({ preventScroll: true });
      return;
    }
    const row = left.current === undefined ? undefined : rowRefs.current.get(left.current);
    left.current = undefined;
    row?.focus();
  }, [shown?.key, footnote, request]);

  // A request for a whole document, such as from a block's button: its first row in the list.
  useEffect(() => {
    // Not when an excerpt is shown whole: the request was a footnote's.
    if (!request || request.chunkId !== undefined || shown) return;
    const row = visible.find(
      (one) =>
        one.answer === answer &&
        (request.documentId !== undefined
          ? one.source.documentId === request.documentId
          : request.index !== undefined && one.source.index === request.index),
    );
    if (!row) return;
    // After the panel has opened: a hidden row takes no focus.
    const frame = requestAnimationFrame(() => {
      const element = rowRefs.current.get(row.key);
      element?.scrollIntoView?.({ block: 'nearest' });
      element?.focus();
    });
    return () => cancelAnimationFrame(frame);
    // Only on a new request: the reader moves on from there.
  }, [request]);

  // «(side 32)», or «(side 32–33)» when the excerpt runs on to a later page (#1377).
  const pageOf = (excerpt: SourceExcerpt) =>
    excerpt.page === undefined
      ? undefined
      : excerpt.pageEnd !== undefined && excerpt.pageEnd > excerpt.page
        ? t('sources.pagesShort', { from: excerpt.page, to: excerpt.pageEnd })
        : t('sources.pageShort', { page: excerpt.page });
  // «(Side 32)» on its own line under a row's preview, as the board draws it.
  const rowPageOf = (excerpt: SourceExcerpt) =>
    excerpt.page === undefined
      ? undefined
      : excerpt.pageEnd !== undefined && excerpt.pageEnd > excerpt.page
        ? t('sources.pagesRow', { from: excerpt.page, to: excerpt.pageEnd })
        : t('sources.pageRow', { page: excerpt.page });
  const sectionOf = (excerpt: SourceExcerpt) => {
    const path = headingText(excerpt.heading);
    return path?.split(' › ').at(-1);
  };
  const open = (row: Row) => {
    const first = row.citations[0];
    if (first === undefined) return;
    setPicked(row.key);
    if (row.answer !== answer) onAnswerChange?.(row.answer);
    onFootnoteChange(first);
  };

  // Own documents first, always; then the service's own, as the board draws them.
  const own = documentsOf(visible.filter((row) => isOwn(row.source)));
  const base = documentsOf(visible.filter((row) => !isOwn(row.source)));
  // The rows in the order the list draws them, for stepping.
  const ordered = [...own, ...base].flatMap((document) => document.rows);

  if (shown && footnote !== undefined) {
    // «Utdrag 2 av 5»: the excerpts in the list's order, wrapping at the ends.
    const at = Math.max(
      0,
      ordered.findIndex((row) => row.key === shown.key),
    );
    const total = Math.max(ordered.length, 1);
    const step = (by: 1 | -1) => {
      const next = ordered[(at + by + ordered.length) % ordered.length];
      if (!next || next.key === shown.key) return;
      stepped.current = true;
      open(next);
    };
    const meta = shown.source.meta?.length
      ? [...shown.source.meta]
      : [shown.source.documentType, yearOf(shown.source.publishedAt)];
    const shownPage = shown.source.meta?.length ? undefined : pageOf(shown.excerpt);
    const metaLine = [meta.filter(Boolean).join(', '), shownPage].filter(Boolean).join(' ');
    const section = sectionOf(shown.excerpt);
    return (
      <div
        className="uib-sources-ex-detail"
        data-color="neutral"
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key !== 'Escape' || !onReturn) return;
          event.preventDefault();
          onReturn();
        }}
      >
        <div className="uib-sources-ex-nav">
          <Button
            variant="tertiary"
            data-size="sm"
            data-color="neutral"
            className="uib-sources-ex-all"
            onClick={() => onFootnoteChange(undefined)}
          >
            <ArrowLeftIcon aria-hidden />
            {t('sources.allSources')}
          </Button>
          <div className="uib-sources-ex-step" role="group" aria-label={t('sources.stepExcerpts')}>
            <Button
              variant="tertiary"
              data-size="sm"
              data-color="neutral"
              icon
              aria-label={t('sources.previousExcerpt')}
              onClick={() => step(-1)}
            >
              <ChevronLeftIcon aria-hidden />
            </Button>
            <span className="uib-sources-ex-position" aria-live="polite">
              {t('sources.excerptOf', { n: at + 1, total })}
            </span>
            <Button
              variant="tertiary"
              data-size="sm"
              data-color="neutral"
              icon
              aria-label={t('sources.nextExcerpt')}
              onClick={() => step(1)}
            >
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        </div>
        <div className="uib-sources-ex-head">
          <span className="uib-sources-ex-number" data-selected>
            {shownAnswer?.pairing?.mode === 'excerpt'
              ? footnote + 1 + (shownAnswer.offset ?? 0)
              : shown.numbers[0]}
          </span>
          <div className="uib-sources-ex-titles">
            <Heading
              ref={title}
              level={level as Level}
              data-size="2xs"
              tabIndex={-1}
              className="uib-sources-ex-document"
            >
              {isOwn(shown.source) ? <OwnMark /> : null}
              <span>{shown.name}</span>
            </Heading>
            {metaLine ? <span className="uib-sources-ex-meta">{metaLine}</span> : null}
          </div>
        </div>
        {section ? (
          <Heading level={(level + 1) as Level} className="uib-sources-ex-section">
            {section}
          </Heading>
        ) : null}
        <div className="uib-sources-ex-text">
          {shown.excerpt.textUnavailable ? (
            <Paragraph data-size="sm">{t('sources.excerptUnavailable')}</Paragraph>
          ) : (
            <Markdown
              text={shownText}
              links={false}
              // A wide table scrolls sideways in its own box, so the panel does not.
              tableName={({ number, count }) =>
                count > 1
                  ? t('sources.lookupTableOf', { number, count, title: shown.name })
                  : t('sources.lookupTable', { title: shown.name })
              }
              className="uib-markdown uib-sources-ex-quote"
              highlight={highlight}
            />
          )}
        </div>
        {onOpenDocument ? (
          <div>
            <Button
              variant="secondary"
              data-size="sm"
              data-color="accent"
              onClick={() => onOpenDocument({ source: shown.source, excerpt: shown.excerpt })}
            >
              <FileTextIcon aria-hidden />
              {t('sources.openInDocumentView')}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  const groups = [
    ...(own.length ? [{ id: 'own', label: t('sources.fromOwn'), documents: own }] : []),
    ...(base.length ? [{ id: 'base', label: t('sources.fromBase'), documents: base }] : []),
  ];
  const count = answers.length;
  const wrap = (by: 1 | -1) => (answer + by + count) % count;
  const showList = visible.length > 0;

  return (
    <div className="uib-sources-ex-overview" data-color="neutral">
      {threaded ? (
        <ToggleGroup
          aria-label={t('sources.scopeLabel')}
          data-size="sm"
          variant="secondary"
          className="uib-sources-ex-scope"
          value={scope}
          onChange={(value) => setScope(value === 'thread' ? 'thread' : 'answer')}
        >
          <ToggleGroup.Item value="thread">{t('sources.wholeThread')}</ToggleGroup.Item>
          <ToggleGroup.Item value="answer">{t('sources.singleAnswers')}</ToggleGroup.Item>
        </ToggleGroup>
      ) : null}
      {threaded && !inThread ? (
        <div className="uib-sources-ex-answer">
          <div className="uib-sources-ex-answer-row">
            <span className="uib-sources-ex-answer-label">
              {t('sources.sourcesForAnswer', { n: answer + 1 })}
            </span>
            {count > 1 ? (
              <div
                className="uib-sources-ex-step"
                role="group"
                aria-label={t('sources.stepAnswers')}
              >
                <Button
                  variant="tertiary"
                  data-size="sm"
                  data-color="neutral"
                  icon
                  aria-label={t('sources.previousAnswer')}
                  onClick={() => onAnswerChange(wrap(-1))}
                >
                  <ChevronLeftIcon aria-hidden />
                </Button>
                <span className="uib-sources-ex-position" aria-live="polite">
                  {t('sources.answerPosition', { n: answer + 1, total: count })}
                </span>
                <Button
                  variant="tertiary"
                  data-size="sm"
                  data-color="neutral"
                  icon
                  aria-label={t('sources.nextAnswer')}
                  onClick={() => onAnswerChange(wrap(1))}
                >
                  <ChevronRightIcon aria-hidden />
                </Button>
              </div>
            ) : null}
          </div>
          {shownAnswer?.question ? (
            <span className="uib-sources-ex-question">
              {t('sources.quoted', { text: shownAnswer.question })}
            </span>
          ) : null}
        </div>
      ) : null}
      {showList
        ? groups.map((group) => (
            <section
              key={group.id}
              className="uib-sources-ex-group"
              aria-labelledby={`${groupId}-${group.id}`}
            >
              <Heading
                id={`${groupId}-${group.id}`}
                level={level as Level}
                data-size="2xs"
                className="uib-sources-ex-group-title"
              >
                {group.label}
              </Heading>
              <Divider />
              <ul className="uib-sources-ex-documents">
                {group.documents.map((document) => (
                  <li key={document.key}>
                    <Card data-color="neutral" className="uib-sources-ex-docs-card">
                      <Card.Block className="uib-sources-ex-doc-head">
                        <Heading
                          level={(level + 1) as Level}
                          data-size="2xs"
                          className="uib-sources-ex-doc-title"
                        >
                          {document.own ? <OwnMark /> : null}
                          <span>{document.name}</span>
                        </Heading>
                      </Card.Block>
                      <Card.Block className="uib-sources-ex-rows-block">
                        <ul className="uib-sources-ex-rows">
                          {document.rows.map((row) => {
                            const section =
                              sectionOf(row.excerpt) ?? t('sources.excerptUnnumbered');
                            const page = pageOf(row.excerpt);
                            const pageLine = rowPageOf(row.excerpt);
                            return (
                              <li key={row.key}>
                                <button
                                  type="button"
                                  // ds-ok: a full-width row inside a Card, with Designsystemet's own inset focus.
                                  className="uib-sources-ex-row ds-focus--inset"
                                  ref={(element) => {
                                    if (element) rowRefs.current.set(row.key, element);
                                    else rowRefs.current.delete(row.key);
                                  }}
                                  aria-label={[
                                    t('sources.excerptCard', {
                                      count: row.numbers.length,
                                      numbers: row.numbers.join(` ${t('sources.and')} `),
                                      title: section,
                                      document: row.name,
                                    }),
                                    inThread ? t('sources.inAnswer', { n: row.answer + 1 }) : '',
                                    page ?? '',
                                  ]
                                    .filter(Boolean)
                                    .join(', ')}
                                  onClick={() => open(row)}
                                >
                                  <span className="uib-sources-ex-top">
                                    <span className="uib-sources-ex-label">
                                      {t('sources.footnoteLabel', { count: row.numbers.length })}
                                    </span>
                                    <span className="uib-sources-ex-numbers">
                                      {row.numbers.map((n) => (
                                        <span key={n} className="uib-sources-ex-number">
                                          {n}
                                        </span>
                                      ))}
                                    </span>
                                    {inThread ? (
                                      <span className="uib-sources-ex-in-answer">
                                        {t('sources.answerLabel', { n: row.answer + 1 })}
                                      </span>
                                    ) : null}
                                  </span>
                                  <span className="uib-sources-ex-title">{section}</span>
                                  <span className="uib-sources-ex-preview">
                                    {row.excerpt.textUnavailable
                                      ? t('sources.excerptUnavailable')
                                      : visibleText(excerptMarkdown(row.excerpt.text), false).text}
                                  </span>
                                  {pageLine ? (
                                    <span className="uib-sources-ex-page">{pageLine}</span>
                                  ) : null}
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </Card.Block>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          ))
        : fallback}
    </div>
  );
};

/** The person's own document: Aksel's Upload before its title, named for a screen reader. */
const OwnMark = () => {
  const t = useT();
  return (
    <span className="uib-sources-ex-own" role="img" aria-label={t('sources.uploadedByYou')}>
      <UploadIcon aria-hidden />
    </span>
  );
};
