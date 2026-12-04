import { Link } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useId } from 'react';
import type { PlaygroundResult, PlaygroundSource } from '../../api/playground';
import { AnswerFigures } from '../../components/AnswerFigures';
import { AnswerMarkdown, type CiteRenderer } from '../../components/AnswerMarkdown';
import { formatKr, formatSecondsShort, sourceUrl } from '../../data/playground';
import { useT, type T } from '../../i18n';
import { useServiceV3 } from './context';
import { removedClaims } from './run-explain';
import { v3Href } from './tabs';
import type { TrySide } from './try-store';

interface CitedSource {
  n: number | undefined;
  source: PlaygroundSource;
}

export const citedSources = (result: PlaygroundResult | undefined): CitedSource[] => {
  if (!result) return [];
  const numbered = (result.citations ?? [])
    .map((c) => ({ n: c.index, source: result.sources.find((s) => s.chunkId === c.chunkId) }))
    .filter((c): c is { n: number; source: PlaygroundSource } => !!c.source)
    .sort((a, b) => a.n - b.n);
  return numbered.length ? numbered : result.sources.map((source) => ({ n: undefined, source }));
};

const titleOf = (source: PlaygroundSource) => source.title ?? source.document ?? source.chunkId;

const placeOf = (source: PlaygroundSource, t: T) =>
  source.page !== undefined
    ? source.pageEnd !== undefined && source.pageEnd !== source.page
      ? t('v3Try.sourcePages', { from: source.page, to: source.pageEnd })
      : t('v3Try.sourcePage', { page: source.page })
    : source.headers?.length
      ? source.headers.join(' › ')
      : undefined;

const sourceId = (prefix: string, n: number) => `${prefix}-source-${n}`;

const citeOf =
  (cited: CitedSource[], prefix: string, t: T): CiteRenderer =>
  (n, key) => {
    const found = cited.find((c) => c.n === n);
    if (!found) return undefined;
    return (
      <button
        key={key}
        type="button"
        className="v3-run-cite"
        aria-label={t('v3Try.sourceMarker', { n, title: titleOf(found.source) })}
        onClick={() => document.getElementById(sourceId(prefix, n))?.focus()}
      >
        {n}
      </button>
    );
  };

const Sources = ({ cited, prefix }: { cited: CitedSource[]; prefix: string }) => {
  const t = useT();
  if (!cited.length) return null;
  const numbered = cited[0]?.n !== undefined;
  return (
    <div className="v3-run-sources">
      <p className="v3-run-sources-title">{t('v3Try.sourcesTitle')}</p>
      <ol className="v3-run-sources-list" data-numbered={numbered || undefined}>
        {cited.map(({ n, source }) => {
          const place = placeOf(source, t);
          const href = sourceUrl(source);
          return (
            <li
              key={`${n ?? ''}-${source.chunkId}`}
              id={n === undefined ? undefined : sourceId(prefix, n)}
              tabIndex={n === undefined ? undefined : -1}
            >
              {n === undefined ? null : (
                <span className="v3-run-cite" aria-hidden="true">
                  {n}
                </span>
              )}
              <span>
                {href ? (
                  <Link href={href} target="_blank" rel="noopener noreferrer">
                    {titleOf(source)}
                  </Link>
                ) : (
                  titleOf(source)
                )}
                {place ? <span className="v3-run-sources-place"> · {place}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

export { useModelName } from './setup-models';

export const MetaLine = ({
  timeMs,
  costNok,
  model,
}: {
  timeMs: number;
  costNok: number | null;
  model?: string | undefined;
}) => {
  const t = useT();
  const f = useFormat();
  return (
    <p className="v3-run-meta">
      <strong>{formatSecondsShort(timeMs, f, t)}</strong>
      {' · '}
      {formatKr(costNok, f, t)}
      {model ? ` · ${model}` : ''}
    </p>
  );
};

const Refused = ({ text }: { text: string }) => {
  const t = useT();
  const { routeId } = useServiceV3();
  return (
    <div className="v3-run-refused">
      <p className="v3-run-failed">{text}</p>
      <Link href={v3Href(routeId, 'setup')}>{t('v3Try.linkModel')}</Link>
    </div>
  );
};

export const SideAnswer = ({ side }: { side: TrySide }) => {
  const t = useT();
  const prefix = useId();
  const removed = removedClaims(side.retracted, side.text);
  if (side.status === 'failed' && side.refused && side.error) return <Refused text={side.error} />;
  if (side.status === 'failed' && !side.text)
    return <p className="v3-run-failed">{side.error ?? t('v3Try.failed')}</p>;
  if (side.status === 'running' && !side.text)
    return <p className="v3-run-waiting">{t('v3Try.answering')}</p>;
  const noAnswer = side.status === 'done' && (side.result?.noAnswer || !side.text.trim());
  const cited = noAnswer ? [] : citedSources(side.result);
  return (
    <div className="v3-run-answer">
      {noAnswer ? (
        <p>
          <strong>{t('v3Try.noAnswer')}</strong>
        </p>
      ) : (
        <AnswerMarkdown
          text={side.text.replace(/[ \t]+(\[\d+(?:\s*,\s*\d+)*\])/gu, '$1')}
          cite={citeOf(cited, prefix, t)}
        />
      )}
      {noAnswer ? null : <AnswerFigures figures={side.result?.figures} />}
      {removed.length ? (
        <p className="v3-run-removed">
          <span className="visually-hidden">{t('v3Try.removedLabel')} </span>
          {removed.map((claim) => (
            <del key={claim}>{claim} </del>
          ))}
        </p>
      ) : null}
      <Sources cited={cited} prefix={prefix} />
    </div>
  );
};

export const revealInRail = (el: Element | null | undefined) => {
  const panel = el?.closest<HTMLElement>('.v3-rail-panel');
  if (!el || !panel) return;
  const covered = panel.querySelector<HTMLElement>('.v3-run-composer')?.offsetHeight ?? 0;
  const box = el.getBoundingClientRect();
  const view = panel.getBoundingClientRect();
  const below = box.bottom - (view.bottom - covered);
  if (below > 0) panel.scrollTop += Math.min(below, Math.max(0, box.top - view.top));
};

export const scrollRailToEnd = (from: HTMLElement | null) => {
  const panel = from?.closest<HTMLElement>('.v3-rail-panel');
  if (panel) panel.scrollTop = panel.scrollHeight;
};
