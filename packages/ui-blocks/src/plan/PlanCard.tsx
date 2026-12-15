import {
  Button,
  Card,
  Chip,
  Heading,
  Paragraph,
  Textfield,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import type { ResearchPlan } from '@genai/contracts';
import { PlusIcon, TrashIcon } from '@navikt/aksel-icons';
import { useId, useRef, useState } from 'react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';
import { ScopeCard } from './ScopeCard.js';

export const maxPlanCardQuestions = 10;

const formats = ['answer', 'bullets', 'table'] as const;

type ScopeKey = 'types' | 'bodies' | 'years';

export interface PlanCardProps {
  /** The plan as the service proposed it, the contract's `plan`. */
  plan: ResearchPlan;
  /** The person pressed «Start»: the plan as edited, without empty sub-questions. */
  onStart?: ((plan: ResearchPlan) => void) | undefined;
  /** Read only, as once the plan has started or while another answer is coming. */
  disabled?: boolean | undefined;
  /** The heading's level; 3 unless given. */
  headingLevel?: 2 | 3 | 4 | 5 | 6 | undefined;
  /** Designsystemet's `data-color`. Neutral unless given. */
  color?: string | undefined;
  className?: string | undefined;
}

const minutesOf = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** A plan to edit before a long run: sub-questions, scope and form, then «Start». */
const QuestionsCard = ({
  plan,
  onStart,
  disabled,
  headingLevel = 3,
  color = 'neutral',
  className,
}: PlanCardProps) => {
  const t = useT();
  const titleId = useId();
  const [questions, setQuestions] = useState<string[]>(plan.questions);
  const [scope, setScope] = useState(plan.scope);
  const [format, setFormat] = useState(plan.format);
  const list = useRef<HTMLOListElement>(null);
  const asked = questions.map((q) => q.trim()).filter(Boolean);
  const chips = (['types', 'bodies', 'years'] as const).flatMap((key) =>
    (scope[key] ?? []).map((value) => ({ key, value: value as string | number })),
  );

  const unscope = (key: ScopeKey, value: string | number) =>
    setScope((now) => {
      const left = (now[key] ?? []).filter((v) => v !== value);
      const rest = Object.fromEntries(Object.entries(now).filter(([k]) => k !== key));
      return left.length ? { ...rest, [key]: left } : rest;
    });

  const add = () => {
    setQuestions((now) => [...now, '']);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus(),
    );
  };

  const start = () =>
    onStart?.({
      ...plan,
      questions: asked,
      scope,
      format,
    });

  return (
    <Card
      aria-labelledby={titleId}
      className={classes('uib-plan', className)}
      data-color={color}
      data-size="sm"
      variant="tinted"
    >
      <Heading className="uib-plan-title" data-size="2xs" id={titleId} level={headingLevel}>
        {t('plan.title')}
      </Heading>
      <ol className="uib-plan-questions" ref={list}>
        {questions.map((question, i) => (
          <li className="uib-plan-question" key={i}>
            <Textfield
              aria-label={t('plan.question', { n: i + 1 })}
              className="uib-plan-question-field"
              data-size="sm"
              disabled={disabled ?? false}
              onChange={(e) =>
                setQuestions((now) => now.map((q, j) => (j === i ? e.target.value : q)))
              }
              value={question}
            />
            <Button
              aria-label={t('plan.remove', { n: i + 1 })}
              data-size="sm"
              disabled={disabled || questions.length < 2}
              icon
              onClick={() => setQuestions((now) => now.filter((_, j) => j !== i))}
              variant="tertiary"
            >
              <TrashIcon aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      {!disabled && questions.length < maxPlanCardQuestions ? (
        <Button className="uib-plan-add" data-size="sm" onClick={add} variant="tertiary">
          <PlusIcon aria-hidden />
          {t('plan.add')}
        </Button>
      ) : null}
      {chips.length ? (
        <div aria-label={t('plan.scope')} className="uib-plan-scope" role="group">
          {chips.map(({ key, value }) => (
            <Chip.Removable
              aria-label={t('plan.removeScope', { value: String(value) })}
              disabled={disabled ?? false}
              key={`${key}:${value}`}
              onClick={() => unscope(key, value)}
            >
              {String(value)}
            </Chip.Removable>
          ))}
        </div>
      ) : null}
      <div className="uib-plan-foot">
        <ToggleGroup
          aria-label={t('plan.format')}
          data-size="sm"
          onChange={(value) => {
            if (!disabled && formats.includes(value as ResearchPlan['format']))
              setFormat(value as ResearchPlan['format']);
          }}
          value={format}
          variant="secondary"
        >
          {formats.map((f) => (
            <ToggleGroup.Item key={f} value={f}>
              {t(`plan.${f}`)}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup>
        {plan.estimateSeconds ? (
          <Paragraph className="uib-plan-estimate" data-size="sm">
            {t('plan.estimate', { minutes: minutesOf(plan.estimateSeconds) })}
          </Paragraph>
        ) : null}
        {disabled ? null : (
          <Button
            className="uib-plan-start"
            data-size="sm"
            disabled={asked.length === 0}
            onClick={start}
          >
            {t('plan.start')}
          </Button>
        )}
      </div>
    </Card>
  );
};

export const PlanCard = (props: PlanCardProps) =>
  props.plan.research ? (
    <ScopeCard {...props} scope={props.plan.research} />
  ) : (
    <QuestionsCard {...props} />
  );
