import {
  Button,
  Card,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Table,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import type { Figure, FigureCell, FigureText } from '@genai/contracts/figures';
import { useFormat } from '@genai/i18n/react';
import { BarChartIcon, Buildings3Icon, ExpandIcon } from '@navikt/aksel-icons';
import { useId, useMemo, useRef, useState, type AriaAttributes } from 'react';
import { useT } from './i18n.js';

export type FigureView = 'tree' | 'table' | 'chart';

/** How a cell's excerpts are numbered and opened, from the answer the figure stands in. */
export interface FigureCellSources {
  number: (chunkId: string) => number | undefined;
  label: (chunkId: string, number: number) => string;
  onOpen?: ((chunkId: string) => void) | undefined;
}

export interface AnswerFigureProps {
  figure: Figure;
  /** The figure's number in the answer, as the text refers to it: «(figur 1)». */
  number: number;
  /** The level of the figure's title. */
  headingLevel?: 2 | 3 | 4 | 5 | undefined;
  className?: string | undefined;
  /** For an extracted figure: the footnote each cell's excerpts get. */
  cellSources?: FigureCellSources | undefined;
}

const shortTree = 5;

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

/** The views a figure's data can be drawn as, the table always among them. */
export const figureViews = (figure: Figure): FigureView[] => [
  ...(figure.tree ? (['tree'] as const) : []),
  'table',
  ...(figure.chart ? (['chart'] as const) : []),
];

type Sort = { key: string; direction: 'ascending' | 'descending' } | undefined;

const compare = (a: FigureCell, b: FigureCell, collator: Intl.Collator) => {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
};

const Source = ({ figure, own }: { figure: Figure; own: (text: FigureText) => string }) => {
  const t = useT();
  const cite = own(figure.source.cite);
  const label = t('figure.sourceLabel');
  const rest = cite.startsWith(label) ? cite.slice(label.length).trimStart() : cite;
  const credit = figure.source.credit ? own(figure.source.credit) : undefined;
  return (
    <>
      <strong>{label}</strong> {rest}
      {credit ? ` ${credit}` : null}
      <br />
      {figure.origin === 'extracted' ? t('figure.extractedByAi') : t('figure.madeFromData')}
    </>
  );
};

/** A tool's data under an answer as a tree, a table or a bar chart, with a large format. */
export const AnswerFigure = ({
  figure,
  number,
  headingLevel = 3,
  className,
  cellSources,
}: AnswerFigureProps) => {
  const t = useT();
  const f = useFormat();
  const titleId = useId();
  const bigTitleId = useId();
  const views = figureViews(figure);
  const [view, setView] = useState<FigureView>(
    figure.tree ? 'tree' : figure.chart ? 'chart' : 'table',
  );
  const [all, setAll] = useState(false);
  const [big, setBig] = useState(false);
  const [sort, setSort] = useState<Sort>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const closeBig = () => {
    setBig(false);
    opener.current?.focus();
  };
  const own = (text: FigureText) => (f.locale === 'en' ? text.en || text.nb : text.nb || text.en);
  const title = own(figure.title);
  const kind = t('figure.number', { n: number });

  const rows = useMemo(() => {
    if (!sort) return figure.table.rows;
    const collator = new Intl.Collator(f.locale === 'en' ? 'en' : 'nb', { numeric: true });
    const sign = sort.direction === 'ascending' ? 1 : -1;
    return figure.table.rows.toSorted(
      (a, b) => sign * compare(a[sort.key] ?? null, b[sort.key] ?? null, collator),
    );
  }, [figure.table.rows, sort, f.locale]);

  const extracted = figure.origin === 'extracted';
  const first = figure.table.columns[0]?.key;
  const shown = (value: FigureCell | undefined) =>
    typeof value === 'number' ? f.number(value) : (value ?? '');
  const marks = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const n = cellSources?.number(id);
      if (n === undefined) return [];
      const label = cellSources?.label(id, n) ?? String(n);
      const open = cellSources?.onOpen;
      return [
        <sup key={id} className="uib-answer-footnote">
          {open ? (
            <Link
              className="uib-answer-mark"
              href="#"
              aria-label={label}
              title={label}
              onClick={(event) => {
                event.preventDefault();
                open(id);
              }}
            >
              <span className="uib-answer-copy">[</span>
              {n}
              <span className="uib-answer-copy">]</span>
            </Link>
          ) : (
            <span className="uib-answer-mark" role="img" aria-label={label} title={label}>
              <span className="uib-answer-copy">[</span>
              {n}
              <span className="uib-answer-copy">]</span>
            </span>
          )}
        </sup>,
      ];
    });
  const cell = (value: FigureCell | undefined, key: string, ids: readonly string[]) => {
    if (extracted && key !== first && (value === null || value === undefined))
      return <span className="uib-figure-missing">{t('figure.notFound')}</span>;
    if (!extracted || ids.length === 0) return shown(value);
    return (
      <>
        {shown(value)}
        {marks(ids)}
      </>
    );
  };
  const citesOf = (row: Record<string, FigureCell>, key: string) => {
    const at = figure.table.rows.indexOf(row);
    return at < 0 ? [] : (figure.table.cites?.[String(at)]?.[key] ?? []);
  };

  const pick = (chosen: string) => {
    if (chosen === 'tree' || chosen === 'table' || chosen === 'chart') setView(chosen);
  };

  const toggle = (name: string) =>
    views.length > 1 ? (
      <ToggleGroup
        aria-label={t('figure.showAs')}
        name={name}
        className="uib-figure-views"
        data-color="neutral"
        data-size="sm"
        variant="secondary"
        value={view}
        onChange={pick}
      >
        {views.map((v) => (
          <ToggleGroup.Item key={v} value={v}>
            {t(`figure.${v}`)}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup>
    ) : null;

  const tree = (whole: boolean) => {
    const items = figure.tree?.items ?? [];
    const shown = whole || all ? items : items.slice(0, shortTree);
    return (
      <div className={classes('uib-figure-tree', whole && 'uib-figure-tree-big')}>
        <Paragraph data-size="sm" className="uib-figure-tree-root">
          <Buildings3Icon aria-hidden />
          <span>{figure.tree?.root}</span>
        </Paragraph>
        {/* ds-ok: Designsystemet has no tree view. */}
        <ul className="uib-figure-tree-items">
          {shown.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
        {!whole && items.length > shortTree ? (
          <div>
            <Button
              variant="tertiary"
              data-color="accent"
              data-size="sm"
              className="uib-figure-more"
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? t('figure.showFewer') : t('figure.showAll', { count: items.length })}
            </Button>
          </div>
        ) : null}
      </div>
    );
  };

  const sortOf = (key: string): AriaAttributes['aria-sort'] =>
    sort?.key === key ? sort.direction : 'none';
  const sortBy = (key: string) =>
    setSort(
      sort?.key === key && sort.direction === 'ascending'
        ? { key, direction: 'descending' }
        : { key, direction: 'ascending' },
    );

  const table = (whole: boolean) => (
    <div
      className={classes('uib-figure-table', !whole && 'uib-figure-scroll ds-focus')}
      {...(whole
        ? {}
        : { tabIndex: 0, role: 'group', 'aria-label': t('figure.tableRegion', { title }) })}
    >
      <Table data-size="sm" zebra>
        <Table.Head>
          <Table.Row>
            {figure.table.columns.map((c) => (
              <Table.HeaderCell
                key={c.key}
                scope="col"
                sort={sortOf(c.key)}
                data-numeric={c.numeric || undefined}
                onClick={() => sortBy(c.key)}
              >
                {own(c.label)}
              </Table.HeaderCell>
            ))}
          </Table.Row>
        </Table.Head>
        <Table.Body>
          {rows.map((row, r) => (
            <Table.Row key={r}>
              {figure.table.columns.map((c) => (
                <Table.Cell key={c.key} data-numeric={c.numeric || undefined}>
                  {cell(row[c.key], c.key, citesOf(row, c.key))}
                </Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table>
    </div>
  );

  const chart = (whole: boolean) => {
    const bars = figure.chart?.bars ?? [];
    const top = Math.max(...bars.map((b) => Math.abs(b.value)), 0);
    const label = t('figure.chartLabel', {
      bars: f.list(bars.map((b) => t('figure.bar', { label: b.label, value: f.number(b.value) }))),
    });
    return (
      <div className={classes('uib-figure-chart', whole && 'uib-figure-chart-big')}>
        <div role="img" aria-label={label} className="uib-figure-bars">
          {bars.map((b, i) => (
            <div key={i} className="uib-figure-bar-row" aria-hidden="true">
              <span className="uib-figure-bar-label">{b.label}</span>
              <span className="uib-figure-bar-track">
                <span
                  className="uib-figure-bar"
                  style={{ inlineSize: `${top > 0 ? (Math.abs(b.value) / top) * 100 : 0}%` }}
                />
              </span>
              <span className="uib-figure-bar-value">{f.number(b.value)}</span>
            </div>
          ))}
        </div>
        {figure.chart?.note ? (
          <Paragraph data-size="xs" className="uib-figure-chart-note">
            {own(figure.chart.note)}
          </Paragraph>
        ) : null}
      </div>
    );
  };

  const body = (whole: boolean) =>
    view === 'tree' && figure.tree
      ? tree(whole)
      : view === 'chart' && figure.chart
        ? chart(whole)
        : table(whole);

  return (
    <>
      <Card
        asChild
        data-color="neutral"
        variant="default"
        className={classes('uib-figure', className)}
      >
        <figure aria-labelledby={titleId}>
          <Card.Block className="uib-figure-head">
            <div className="uib-figure-title-row">
              <div className="uib-figure-titles">
                <Paragraph data-size="xs" className="uib-figure-kind">
                  <BarChartIcon aria-hidden />
                  {kind}
                </Paragraph>
                <Heading level={headingLevel} data-size="2xs" id={titleId}>
                  {title}
                </Heading>
              </div>
              <Button
                ref={opener}
                variant="tertiary"
                data-color="neutral"
                data-size="sm"
                icon
                aria-label={t('figure.open')}
                title={t('figure.openShort')}
                aria-haspopup="dialog"
                onClick={() => setBig(true)}
              >
                <ExpandIcon aria-hidden />
              </Button>
            </div>
            {toggle(`${titleId}-view`)}
            <div className="uib-figure-body">{body(false)}</div>
          </Card.Block>
          <Card.Block>
            <Paragraph data-size="xs" className="uib-figure-source">
              <Source figure={figure} own={own} />
            </Paragraph>
          </Card.Block>
        </figure>
      </Card>
      {big ? (
        <Dialog
          open
          onClose={closeBig}
          closedby="any"
          closeButton={t('figure.close')}
          aria-labelledby={bigTitleId}
          data-color="neutral"
          className="uib-figure-dialog"
        >
          <Dialog.Block className="uib-figure-big-head">
            <Paragraph data-size="xs" className="uib-figure-kind">
              <BarChartIcon aria-hidden />
              {kind}
            </Paragraph>
            <Heading level={2} data-size="sm" id={bigTitleId}>
              {title}
            </Heading>
          </Dialog.Block>
          <Dialog.Block className="uib-figure-big-body">
            {toggle(`${bigTitleId}-view`)}
            <div className="uib-figure-canvas">{body(true)}</div>
            <Paragraph data-size="xs" className="uib-figure-source uib-figure-big-source">
              <Source figure={figure} own={own} />
            </Paragraph>
          </Dialog.Block>
        </Dialog>
      ) : null}
    </>
  );
};
