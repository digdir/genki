import {
  Field,
  Heading,
  Label,
  Link,
  Paragraph,
  Search,
  Skeleton,
  Tag,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { ChevronDownIcon, ChevronRightIcon } from '@navikt/aksel-icons';
import { Fragment, useState } from 'react';
import type { CaseType, EvalCaseResult } from '../../api/quality';
import type { CaseOutcome, ComparedCase } from '../../api/service-tabs';
import { Icon } from '../../components/Icon';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import type { T } from '../../i18n';
import { caseTypeKeys } from '../quality/shared';
import type { EditionComparison } from './compare';
import { useServiceV3 } from './context';
import { useAnchor } from './quality-nav';

type Shown = 'changed' | 'failed' | 'all';

const shownFirst = 20;

const outcomeText = (t: T, o: CaseOutcome | null) =>
  o === null
    ? t('v3Quality.caseNotRun')
    : o.pass
      ? t('v3Quality.casePassed')
      : t('v3Quality.caseFailed');

const isChanged = (c: ComparedCase) => c.change === 'worse' || c.change === 'better';

const matches = (shown: Shown, c: ComparedCase) =>
  shown === 'all' ? true : shown === 'changed' ? isChanged(c) : c.candidate?.pass === false;

const AnswerCard = ({ title, result }: { title: string; result: EvalCaseResult | undefined }) => {
  const { t } = usePortalFormat();
  const { rail } = useServiceV3();
  return (
    <div className="v3-quality-answer">
      <span className="v3-quality-answer-title">{title}</span>
      <Paragraph data-size="sm">{result?.output || t('v3Quality.noAnswer')}</Paragraph>
      {result?.reason ? (
        <Paragraph data-size="xs" className="v3-quality-meta">
          {result.reason}
        </Paragraph>
      ) : null}
      {result?.task ? (
        <Link asChild data-size="sm">
          <button
            type="button"
            className="link-button"
            onClick={() => result.task && rail.showRun(result.task)}
          >
            {t('v3Quality.openRun')}
          </button>
        </Link>
      ) : null}
    </div>
  );
};

/** Each test question in the measured runs, against I bruk when both editions are measured. */
export const QuestionByQuestion = ({ comparison }: { comparison: EditionComparison }) => {
  const { t } = usePortalFormat();
  const { api, tenant, id } = useServiceV3();
  const [chosen, setShown] = useState<Shown>();
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string>();
  const inUseRun = comparison.inUse?.run.id;
  const draftRun = comparison.draft?.run.id;
  const candidate = draftRun ?? inUseRun;
  const baseline = draftRun && inUseRun ? inUseRun : undefined;
  const heading = useAnchor<HTMLHeadingElement>('cases', candidate !== undefined);
  const [compared] = useAsync(
    async (signal) =>
      candidate
        ? api.serviceTabs.compare(
            tenant,
            id,
            { candidate, baseline: baseline ?? candidate, limit: 200 },
            signal,
          )
        : undefined,
    [api, tenant, id, candidate, baseline],
  );
  const [answers] = useAsync(
    async (signal) => {
      if (!open || !candidate) return undefined;
      const [before, after] = await Promise.all([
        baseline ? api.quality.run(tenant, baseline, signal) : undefined,
        api.quality.run(tenant, candidate, signal),
      ]);
      return { before: before?.cases, after: after.cases };
    },
    [api, tenant, candidate, baseline, open !== undefined],
    { keepPreviousFor: `${baseline}/${candidate}` },
  );
  if (!candidate) return null;
  const cases = compared.status === 'ready' ? (compared.data?.data ?? []) : [];
  const shown: Shown = chosen ?? (baseline && cases.some(isChanged) ? 'changed' : 'failed');
  const filters: Shown[] = baseline ? ['changed', 'failed', 'all'] : ['failed', 'all'];
  const needle = query.trim().toLocaleLowerCase();
  const filtered = cases
    .filter((c) => matches(shown, c))
    .filter((c) => !needle || c.input.toLocaleLowerCase().includes(needle));
  const listed = all ? filtered : filtered.slice(0, shownFirst);
  const found = (list: EvalCaseResult[] | undefined, caseId: string) =>
    list?.find((r) => r.caseId === caseId);
  const draftTitle = t(draftRun ? 'v3Quality.colDraft' : 'v3Quality.colInUse');
  const columns = baseline ? 4 : 3;
  const filterLabel = (f: Shown) =>
    t(
      f === 'changed'
        ? 'v3Quality.showChangedN'
        : f === 'failed'
          ? 'v3Quality.showFailedN'
          : 'v3Quality.showAllN',
      { count: cases.filter((c) => matches(f, c)).length },
    );
  return (
    <section aria-labelledby="v3-quality-cases" className="v3-quality-section">
      <div className="v3-quality-head">
        <Heading level={2} data-size="xs" id="v3-quality-cases" tabIndex={-1} ref={heading}>
          {t('v3Quality.casesTitle')}
        </Heading>
        <ToggleGroup
          data-size="sm"
          variant="secondary"
          aria-label={t('v3Quality.show')}
          value={shown}
          onChange={(value) => {
            setShown(value as Shown);
            setAll(false);
          }}
        >
          {filters.map((f) => (
            <ToggleGroup.Item key={f} value={f}>
              {filterLabel(f)}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup>
      </div>
      {cases.length > shownFirst ? (
        <Field className="v3-quality-search">
          <Label htmlFor="v3-quality-search" className="visually-hidden">
            {t('v3Quality.searchLabel')}
          </Label>
          <Search data-size="sm">
            <Search.Input
              id="v3-quality-search"
              placeholder={t('v3Quality.searchLabel')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </Search>
        </Field>
      ) : null}
      {compared.status === 'loading' ? (
        <Skeleton variant="text" width="60%" />
      ) : compared.status === 'error' ? (
        <Paragraph data-size="sm">{t('qualityTabs.compareFailed')}</Paragraph>
      ) : listed.length === 0 ? (
        <Paragraph data-size="sm" className="v3-quality-meta">
          {shown === 'changed'
            ? t('v3Quality.noneChanged')
            : shown === 'failed' && !needle
              ? t('v3Quality.noneFailed')
              : t('qualityTabs.compareNone')}
        </Paragraph>
      ) : (
        <table className="v3-quality-cases">
          <thead>
            <tr>
              <th scope="col">{t('v3Quality.colQuestion')}</th>
              {baseline ? <th scope="col">{t('v3Quality.colInUse')}</th> : null}
              <th scope="col">{draftTitle}</th>
              <td />
            </tr>
          </thead>
          <tbody>
            {listed.map((c) => {
              const expanded = open === c.case;
              const type = caseTypeKeys[c.type as CaseType];
              return (
                <Fragment key={c.case}>
                  <tr data-change={c.change}>
                    <th scope="row">
                      <button
                        type="button"
                        className="v3-quality-case-toggle"
                        aria-expanded={expanded}
                        onClick={() => setOpen(expanded ? undefined : c.case)}
                      >
                        <Icon icon={expanded ? ChevronDownIcon : ChevronRightIcon} size={16} />
                        <span>{c.input}</span>
                      </button>
                      {c.candidate?.pass === false && c.candidate.reason ? (
                        <span className="v3-quality-reason">{c.candidate.reason}</span>
                      ) : null}
                    </th>
                    {baseline ? <td>{outcomeText(t, c.baseline)}</td> : null}
                    <td data-pass={c.candidate?.pass}>{outcomeText(t, c.candidate)}</td>
                    <td>
                      {baseline && isChanged(c) ? (
                        <Tag
                          data-size="sm"
                          data-color={c.change === 'worse' ? 'danger' : 'success'}
                        >
                          {t(
                            c.change === 'worse'
                              ? 'qualityTabs.changeWorse'
                              : 'qualityTabs.changeBetter',
                          )}
                        </Tag>
                      ) : null}
                    </td>
                  </tr>
                  {expanded ? (
                    <tr className="v3-quality-case-detail">
                      <td colSpan={columns}>
                        {type ? (
                          <Paragraph data-size="xs" className="v3-quality-meta">
                            {t('v3Quality.checkedOn', { type: t(type) })}
                          </Paragraph>
                        ) : null}
                        {answers.status === 'ready' && answers.data ? (
                          <div className="v3-quality-answers" data-single={!baseline || undefined}>
                            {baseline ? (
                              <AnswerCard
                                title={t('v3Quality.colInUse')}
                                result={found(answers.data.before, c.case)}
                              />
                            ) : null}
                            <AnswerCard
                              title={draftTitle}
                              result={found(answers.data.after, c.case)}
                            />
                          </div>
                        ) : (
                          <Skeleton variant="text" width="80%" />
                        )}
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
      {filtered.length > shownFirst ? (
        <Link asChild data-size="sm">
          <button type="button" className="link-button" onClick={() => setAll((on) => !on)}>
            {all
              ? t('v3Quality.showFewer')
              : t('v3Quality.showAllCases', { count: filtered.length })}
          </button>
        </Link>
      ) : null}
    </section>
  );
};
