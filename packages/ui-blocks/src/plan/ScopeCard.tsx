import {
  Button,
  Card,
  Chip,
  Fieldset,
  Heading,
  Paragraph,
  Radio,
  Tag,
  Textfield,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import {
  scopeFormats,
  scopePlan,
  type ResearchScope,
  type ScopeFilters,
  type ScopeFormat,
} from '@genai/contracts';
import { PlusIcon, TrashIcon } from '@navikt/aksel-icons';
import { useId, useState } from 'react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';
import type { PlanCardProps } from './PlanCard.js';

const maxScopeCardQuestions = 10;

const linesOf = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

type FilterKey = 'types' | 'years' | 'orgs';

export const ScopeCard = ({
  plan,
  scope: proposed,
  onStart,
  disabled,
  headingLevel = 3,
  color = 'neutral',
  className,
}: PlanCardProps & { scope: ResearchScope }) => {
  const t = useT();
  const titleId = useId();
  const choiceName = useId();
  const [editing, setEditing] = useState(false);
  const [brief, setBrief] = useState(proposed.brief);
  const [term, setTerm] = useState(proposed.term ?? '');
  const [chosen, setChosen] = useState('');
  const [include, setInclude] = useState(proposed.include.join('\n'));
  const [exclude, setExclude] = useState(proposed.exclude.join('\n'));
  const [questions, setQuestions] = useState<string[]>(proposed.subQuestions);
  const [filters, setFilters] = useState<ScopeFilters>(proposed.filters);
  const [format, setFormat] = useState<ScopeFormat>(proposed.format);
  const asked = questions.map((q) => q.trim()).filter(Boolean);
  const open = proposed.ambiguity && !chosen;
  const years = filters.years;
  const changed =
    format !== proposed.format || JSON.stringify(filters) !== JSON.stringify(proposed.filters);

  const drop = (key: FilterKey, value?: string) =>
    setFilters((now) => {
      const left = key === 'years' ? [] : (now[key] ?? []).filter((v) => v !== value);
      const rest = Object.fromEntries(Object.entries(now).filter(([k]) => k !== key));
      return left.length ? { ...rest, [key]: left } : rest;
    });

  const start = () => {
    const meant = (chosen || term).trim();
    const research: ResearchScope = {
      ...(proposed.question ? { question: proposed.question } : {}),
      brief: brief.trim() || proposed.brief,
      ...(meant ? { term: meant } : {}),
      include: linesOf(include),
      exclude: linesOf(exclude),
      subQuestions: asked,
      filters,
      format,
      estimate: proposed.estimate,
    };
    onStart?.(scopePlan(research, plan.depth) ?? plan);
  };

  const yearText = years
    ? years.from !== undefined && years.to !== undefined
      ? years.from === years.to
        ? String(years.from)
        : t('plan.years', { from: String(years.from), to: String(years.to) })
      : years.from !== undefined
        ? t('plan.yearsFrom', { from: String(years.from) })
        : t('plan.yearsTo', { to: String(years.to) })
    : undefined;

  const chip = (key: FilterKey, label: string, value?: string) => (
    <Chip.Removable
      aria-label={t('plan.removeScope', { value: label })}
      disabled={disabled ?? false}
      key={`${key}:${label}`}
      onClick={() => drop(key, value)}
    >
      {label}
    </Chip.Removable>
  );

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
      {proposed.ambiguity ? (
        <Fieldset data-size="sm">
          <Fieldset.Legend>{proposed.ambiguity.question}</Fieldset.Legend>
          {proposed.ambiguity.options.map((option) => (
            <Radio
              checked={chosen === option}
              disabled={disabled ?? false}
              key={option}
              label={option}
              name={choiceName}
              onChange={() => setChosen(option)}
              value={option}
            />
          ))}
        </Fieldset>
      ) : null}
      {editing ? (
        <div className="uib-plan-section">
          <Textfield
            data-size="sm"
            label={t('plan.brief')}
            multiline
            onChange={(e) => setBrief(e.target.value)}
            rows={2}
            value={brief}
          />
          {proposed.ambiguity ? null : (
            <Textfield
              data-size="sm"
              label={t('plan.term')}
              onChange={(e) => setTerm(e.target.value)}
              value={term}
            />
          )}
          <Textfield
            data-size="sm"
            description={t('plan.rulesHint')}
            label={t('plan.include')}
            multiline
            onChange={(e) => setInclude(e.target.value)}
            rows={2}
            value={include}
          />
          <Textfield
            data-size="sm"
            description={t('plan.rulesHint')}
            label={t('plan.exclude')}
            multiline
            onChange={(e) => setExclude(e.target.value)}
            rows={2}
            value={exclude}
          />
        </div>
      ) : (
        <div className="uib-plan-section">
          <Paragraph className="uib-plan-brief" data-size="sm">
            {brief}
          </Paragraph>
          {proposed.include.length || proposed.exclude.length ? (
            <dl className="uib-plan-rules">
              {proposed.include.length ? (
                <>
                  <dt>{t('plan.include')}</dt>
                  <dd>{proposed.include.join('; ')}</dd>
                </>
              ) : null}
              {proposed.exclude.length ? (
                <>
                  <dt>{t('plan.exclude')}</dt>
                  <dd>{proposed.exclude.join('; ')}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
      )}
      <div className="uib-plan-section">
        <Paragraph className="uib-plan-label" data-size="sm">
          {t('plan.scope')}
        </Paragraph>
        <div aria-label={t('plan.scope')} className="uib-plan-scope" role="group">
          {(filters.types ?? []).map((type) => chip('types', type, type))}
          {yearText ? chip('years', yearText) : null}
          {(filters.orgs ?? []).map((org) => chip('orgs', org, org))}
          {filters.orgs?.length ? null : (
            <Tag data-color="neutral" data-size="sm">
              {t('plan.allOrgs')}
            </Tag>
          )}
        </div>
      </div>
      <div className="uib-plan-section">
        <Paragraph className="uib-plan-label" data-size="sm">
          {t('plan.subQuestions')}
        </Paragraph>
        {editing ? (
          <>
            <ol className="uib-plan-questions">
              {questions.map((question, i) => (
                <li className="uib-plan-question" key={i}>
                  <Textfield
                    aria-label={t('plan.question', { n: i + 1 })}
                    className="uib-plan-question-field"
                    data-size="sm"
                    onChange={(e) =>
                      setQuestions((now) => now.map((q, j) => (j === i ? e.target.value : q)))
                    }
                    value={question}
                  />
                  <Button
                    aria-label={t('plan.remove', { n: i + 1 })}
                    data-size="sm"
                    disabled={questions.length < 2}
                    icon
                    onClick={() => setQuestions((now) => now.filter((_, j) => j !== i))}
                    variant="tertiary"
                  >
                    <TrashIcon aria-hidden />
                  </Button>
                </li>
              ))}
            </ol>
            {questions.length < maxScopeCardQuestions ? (
              <Button
                className="uib-plan-add"
                data-size="sm"
                onClick={() => setQuestions((now) => [...now, ''])}
                variant="tertiary"
              >
                <PlusIcon aria-hidden />
                {t('plan.add')}
              </Button>
            ) : null}
          </>
        ) : (
          <ol className="uib-plan-questions uib-plan-asked">
            {asked.map((question, i) => (
              <li key={i}>{question}</li>
            ))}
          </ol>
        )}
      </div>
      <div className="uib-plan-section">
        <Paragraph className="uib-plan-label" data-size="sm">
          {t('plan.answerAs')}
        </Paragraph>
        <ToggleGroup
          aria-label={t('plan.answerAs')}
          data-size="sm"
          onChange={(value) => {
            if (!disabled && scopeFormats.includes(value as ScopeFormat))
              setFormat(value as ScopeFormat);
          }}
          value={format}
          variant="secondary"
        >
          <ToggleGroup.Item value="answer-table">{t('plan.answerTable')}</ToggleGroup.Item>
          <ToggleGroup.Item value="report">{t('plan.report')}</ToggleGroup.Item>
          <ToggleGroup.Item value="answer">{t('plan.shortAnswer')}</ToggleGroup.Item>
        </ToggleGroup>
      </div>
      <div className="uib-plan-foot">
        {!changed && (proposed.estimate.seconds || proposed.estimate.kr) ? (
          <Paragraph className="uib-plan-estimate" data-size="sm">
            {t('plan.cost', {
              minutes: Math.max(1, Math.round(proposed.estimate.seconds / 60)),
              kr: Math.max(1, Math.round(proposed.estimate.kr)),
            })}
          </Paragraph>
        ) : null}
        {disabled ? null : (
          <div className="uib-plan-actions">
            {editing ? null : (
              <Button data-size="sm" onClick={() => setEditing(true)} variant="secondary">
                {t('plan.edit')}
              </Button>
            )}
            <Button
              className="uib-plan-start"
              data-size="sm"
              disabled={asked.length === 0 || Boolean(open)}
              onClick={start}
            >
              {t('plan.start')}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
};
