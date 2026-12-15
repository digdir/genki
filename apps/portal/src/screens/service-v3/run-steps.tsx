import { Button } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState } from 'react';
import { useT, type T } from '../../i18n';
import type { TimelineBlock, TimelineStep } from '../../types';
import { techniqueLine } from './run-explain';
import { useModelName } from './run-answer';

const rowsOf = (block: TimelineBlock): [string, string][] =>
  (block.items ?? []).map((x) => (Array.isArray(x) ? [x[0], x[1]] : [x, '']));

const skipKeys = {
  no_text: 'v3Try.skipNoText',
  unsupported_type: 'v3Try.skipUnsupportedType',
  conversion_failed: 'v3Try.skipConversionFailed',
  outside_access: 'v3Try.skipOutsideAccess',
} as const;

const isOutsideAccess = (reason: string, t: T) =>
  reason === 'outside_access' || reason === t('v3Try.skipOutsideAccess');

/** Skipped documents in plain words; documents outside the user's access are counted, never named. */
export const noticeRows = (rows: [string, string][], t: T): [string, string][] => {
  const outside = rows.filter(([, reason]) => isOutsideAccess(reason, t)).length;
  const named = rows
    .filter(([, reason]) => !isOutsideAccess(reason, t))
    .map(([document, reason]): [string, string] => [
      document,
      reason in skipKeys ? t(skipKeys[reason as keyof typeof skipKeys]) : reason,
    ]);
  return outside ? [...named, [t('v3Try.skippedOutside', { count: outside }), '']] : named;
};

const BlockView = ({
  block,
  notice,
  named,
}: {
  block: TimelineBlock;
  notice: boolean;
  named: (text: string) => string;
}) => {
  const t = useT();
  switch (block.kind) {
    case 'quote':
      return block.text ? <blockquote className="v3-steps-quote">«{block.text}»</blockquote> : null;
    case 'tags':
      return (
        <ul className="v3-steps-tags">
          {rowsOf(block).map(([title, meta], i) => (
            <li key={`${title}-${i}`}>{meta ? `${title} · ${meta}` : title}</li>
          ))}
        </ul>
      );
    case 'list':
      return (
        <div>
          {block.label ? <p className="v3-steps-label">{block.label}</p> : null}
          <ul className="v3-steps-tags">
            {(notice ? noticeRows(rowsOf(block), t) : rowsOf(block)).map(([title, meta], i) => (
              <li key={`${title}-${i}`}>{meta ? `${title} · ${meta}` : title}</li>
            ))}
          </ul>
        </div>
      );
    case 'kv':
    case 'fields':
      return (
        <dl className="v3-steps-kv">
          {(block.rows ?? []).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{named(v)}</dd>
            </div>
          ))}
        </dl>
      );
    case 'answer':
    case 'reasoning':
    case 'note':
    case 'error':
      return block.text || block.body ? (
        <p className="v3-steps-text">
          {block.label || block.title ? <strong>{block.label ?? block.title}: </strong> : null}
          {block.text ?? block.body}
        </p>
      ) : null;
    case 'doc':
      return block.title ? <p className="v3-steps-text">{block.title}</p> : null;
    default:
      return null;
  }
};

export const hasModelDetails = (step: TimelineStep) =>
  step.raw !== undefined ||
  step.blocks.some((block) => {
    const text = (block.text ?? block.body ?? '').trim();
    return block.kind === 'answer' && text !== '' && text !== step.summary.trim();
  });

const StepCard = ({
  step,
  n,
  answer = false,
}: {
  step: TimelineStep;
  n: number | undefined;
  answer?: boolean;
}) => {
  const t = useT();
  const f = useFormat();
  const modelName = useModelName();
  const [open, setOpen] = useState(false);
  const isModel = step.type === 'model';
  const named = (text: string) =>
    step.model ? text.split(step.model).join(modelName(step.model)) : text;
  const meta = [
    step.model ? modelName(step.model) : step.type === 'assess' ? t('v3Try.ruleBased') : undefined,
    step.tokens && !step.model ? t('v3Try.stepTokens', { count: step.tokens }) : undefined,
    step.durationSeconds !== undefined
      ? t('common.seconds', { value: f.decimal(step.durationSeconds) })
      : undefined,
  ].filter(Boolean);
  const title = answer ? t('v3Try.writeAnswer') : step.title;
  const summary =
    step.model && step.summary.startsWith(`${step.model} · `)
      ? step.summary.slice(step.model.length + 3)
      : step.summary;
  const blocks = step.blocks.filter((b) => b.kind !== 'answer' || !isModel || open);
  const showBlocks = !isModel || open;
  return (
    <li
      className="v3-steps-card"
      data-warning={step.warning || step.state === 'failed' || undefined}
    >
      <div className="v3-steps-head">
        <strong>{n === undefined ? title : `${n} ${title}`}</strong>
        {meta.length ? <span className="v3-steps-meta">{meta.join(' · ')}</span> : null}
      </div>
      {summary ? <p className="v3-steps-summary">{named(summary)}</p> : null}
      {showBlocks
        ? blocks.map((block, i) => (
            <BlockView key={i} block={block} notice={step.type === 'searchnote'} named={named} />
          ))
        : null}
      {isModel && open && step.raw !== undefined ? (
        <pre className="v3-steps-raw">{JSON.stringify(step.raw, null, 2)}</pre>
      ) : null}
      {isModel && hasModelDetails(step) ? (
        <Button
          variant="tertiary"
          data-size="sm"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t('v3Try.hideModelIo') : t('v3Try.showModelIo')}
        </Button>
      ) : null}
    </li>
  );
};

const numbered = (steps: TimelineStep[]) => {
  let n = 0;
  return steps.map((step) => (step.type === 'searchnote' ? undefined : (n += 1)));
};

const phasesOf = (steps: TimelineStep[], t: T) => {
  const numbers = numbered(steps);
  return steps.reduce<
    { phase: string; title: string; steps: [TimelineStep, number | undefined][] }[]
  >((groups, step, i) => {
    const last = groups.at(-1);
    const phase =
      step.iteration !== undefined
        ? t('v3Try.round', { n: step.iteration + 1 })
        : (step.phase ?? '');
    if (last && last.phase === phase) last.steps.push([step, numbers[i]]);
    else
      groups.push({
        phase,
        title: step.iteration === undefined ? (step.phaseTitle ?? phase) : phase,
        steps: [[step, numbers[i]]],
      });
    return groups;
  }, []);
};

export const RunSteps = ({ steps }: { steps: TimelineStep[] }) => {
  const t = useT();
  const shown = steps.filter(
    (s) => s.type !== 'trigger' && s.type !== 'result' && s.type !== 'technique',
  );
  const technique = techniqueLine(steps);
  const lead = technique ? <p className="v3-run-meta">{technique}</p> : null;
  if (!shown.length) return lead ?? <p className="v3-run-meta">{t('v3Try.noSteps')}</p>;
  const numbers = numbered(shown);
  const written = shown.filter((s) => s.type === 'model').at(-1);
  if (!shown.some((s) => s.phase || s.iteration !== undefined))
    return (
      <>
        {lead}
        <ol className="v3-steps" aria-label={t('v3Try.traceTab')}>
          {shown.map((step, i) => (
            <StepCard key={step.id} step={step} n={numbers[i]} answer={step === written} />
          ))}
        </ol>
      </>
    );
  return (
    <>
      {lead}
      <ol className="v3-steps-phases" aria-label={t('v3Try.traceTab')}>
        {phasesOf(shown, t).map((group, g) => (
          <li key={`${g}-${group.phase}`} className="v3-steps-phase">
            <h3 className="v3-steps-phase-title">{group.title}</h3>
            <ol className="v3-steps">
              {group.steps.map(([step, n]) => (
                <StepCard key={step.id} step={step} n={n} answer={step === written} />
              ))}
            </ol>
          </li>
        ))}
      </ol>
    </>
  );
};
