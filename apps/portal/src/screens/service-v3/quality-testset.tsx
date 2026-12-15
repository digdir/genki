import {
  Button,
  Heading,
  Link,
  Select,
  Skeleton,
  Textarea,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { PlusIcon } from '@navikt/aksel-icons';
import { useState } from 'react';
import type { CaseType, ServiceTestSet } from '../../api/quality';
import { Icon } from '../../components/Icon';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import { useRights } from '../../Shell';
import { ImportCases } from '../quality/ImportCases';
import { CaseList, NewTestSet } from '../quality/LiveTestSets';
import { completedRuns, whenText } from '../quality/QualityOverview';
import { FeedbackProposals, setMeta } from '../quality/QualityPage';
import { caseTypeKeys, problemTitle, testSetId, type SetFlash } from '../quality/shared';
import type { QualityStore } from './compare-store';
import { SuggestedTests } from '../services/assistant/SuggestedTests';
import '../services/assistant/assistant.css';
import { useServiceV3 } from './context';
import { useAnchor } from './quality-nav';
import { RunButton } from './quality-run';

const shownFirst = 5;

interface CaseForm {
  input: string;
  expected: string;
  type: CaseType;
}

const SetPicker = ({
  store,
  current,
  onChoose,
}: {
  store: QualityStore;
  current: ServiceTestSet;
  onChoose: (id: string) => void;
}) => {
  const { t, f } = usePortalFormat();
  const done = completedRuns(store.runs);
  return (
    <ul className="plain-list v3-quality-sets">
      {store.sets.map((s) => {
        const last = done.find((r) => r.testSet === s.id);
        return (
          <li key={s.id}>
            <button
              type="button"
              className="v3-quality-set"
              aria-pressed={s.id === current.id}
              onClick={() => onChoose(s.id)}
            >
              <span className="v3-quality-set-name">
                <strong>{s.name}</strong>
                <span>{last ? f.percent(last.score ?? 0, 0) : ''}</span>
              </span>
              <span className="v3-quality-meta">
                {last
                  ? t('qualityTabs.setRun', {
                      meta: setMeta(t, s, last),
                      when: `${whenText(t, f, last.endedAt ?? last.startedAt)} (${
                        typeof last.version === 'number'
                          ? t('qualityTabs.versionN', { n: last.version })
                          : t('v3Quality.colDraft').toLocaleLowerCase()
                      })`,
                    })
                  : t('qualityTabs.setNotRun', { meta: setMeta(t, s, last) })}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
};

export const TestQuestions = ({ store, setFlash }: { store: QualityStore; setFlash: SetFlash }) => {
  const { t } = usePortalFormat();
  const { api, tenant, id, readOnly, assistant } = useServiceV3();
  const canManage = useRights().has('manage-services') && !readOnly;
  const [chosen, setChosen] = useState<string>();
  const set = store.sets.find((s) => s.id === chosen) ?? store.testSet;
  const heading = useAnchor<HTMLHeadingElement>('sets', true);
  const [round, setRound] = useState(0);
  const [all, setAll] = useState(false);
  const [form, setForm] = useState<CaseForm>();
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [cases] = useAsync(
    async (signal) => (set ? api.quality.cases(tenant, set.id, signal) : []),
    [api, tenant, set?.id, round],
    { keepPreviousFor: `${tenant}/${set?.id}` },
  );
  const list = cases.status === 'ready' ? cases.data : [];
  const changed = () => {
    setRound((r) => r + 1);
    store.reload();
  };
  const act = async (work: () => Promise<unknown>, done?: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await work();
      if (done) setFlash({ text: done, color: 'success' });
      return true;
    } catch (error) {
      setFlash({ text: problemTitle(error, t), color: 'danger' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!set || !form) return;
    if (!form.input.trim()) {
      setProblem(t('service.required'));
      return;
    }
    setBusy(true);
    try {
      await api.quality.addCase(
        tenant,
        set.id,
        {
          input: form.input.trim(),
          expected: form.expected.trim(),
          type: form.type,
          split: 'open',
        },
        t('v3Quality.addReason'),
      );
      setForm(undefined);
      setProblem(undefined);
      changed();
    } catch (error) {
      setProblem(problemTitle(error, t));
    } finally {
      setBusy(false);
    }
  };
  const createSet = (name: string) =>
    void act(
      async () => {
        const created = await api.quality.createTestSet(
          tenant,
          {
            id: testSetId(
              id,
              name,
              store.sets.map((s) => s.id),
            ),
            name,
            service: id,
          },
          t('quality.newSetReason', { service: id }),
        );
        setChosen(created.id);
        setCreating(false);
        store.reload();
      },
      t('quality.setCreated', { name }),
    );
  const shown = all ? list : list.slice(0, shownFirst);
  return (
    <section aria-labelledby="v3-quality-testset" className="v3-quality-section">
      <div className="v3-quality-head">
        <Heading level={2} data-size="xs" id="v3-quality-testset" tabIndex={-1} ref={heading}>
          {t('v3Quality.setsTitle')}
        </Heading>
        {canManage && !creating ? (
          <Button variant="tertiary" data-size="sm" onClick={() => setCreating(true)}>
            <Icon icon={PlusIcon} size={16} />
            {t('v3Quality.newSet')}
          </Button>
        ) : null}
      </div>
      {creating ? <NewTestSet busy={busy} onCreate={createSet} /> : null}
      {set && store.sets.length > 1 ? (
        <SetPicker
          store={store}
          current={set}
          onChoose={(next) => {
            setChosen(next);
            setAll(false);
            setForm(undefined);
          }}
        />
      ) : null}
      {set ? (
        <div className="v3-quality-head">
          <Heading level={3} data-size="2xs">
            {t('v3Quality.setQuestions', { name: set.name, count: set.cases })}
          </Heading>
          <div className="v3-quality-run">
            {set.id !== store.testSet?.id ? <RunButton store={store} set={set} /> : null}
            {canManage && !form ? (
              <Button
                variant="tertiary"
                data-size="sm"
                onClick={() => setForm({ input: '', expected: '', type: 'criteria' })}
              >
                <Icon icon={PlusIcon} size={16} />
                {t('v3Quality.newCase')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {form ? (
        <div className="v3-quality-form">
          <Textfield
            label={t('v3Quality.caseQuestion')}
            value={form.input}
            onChange={(e) => setForm({ ...form, input: e.target.value })}
            data-size="sm"
          />
          <div className="ds-field">
            <label htmlFor="v3-quality-expected" className="ds-label" data-size="sm">
              {t('v3Quality.caseExpected')}
            </label>
            <Textarea
              id="v3-quality-expected"
              rows={2}
              data-size="sm"
              value={form.expected}
              onChange={(e) => setForm({ ...form, expected: e.target.value })}
            />
          </div>
          <div className="ds-field">
            <label htmlFor="v3-quality-type" className="ds-label" data-size="sm">
              {t('v3Quality.caseType')}
            </label>
            <Select
              id="v3-quality-type"
              data-size="sm"
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value as CaseType })}
            >
              {(Object.keys(caseTypeKeys) as CaseType[]).map((type) => (
                <Select.Option key={type} value={type}>
                  {t(caseTypeKeys[type])}
                </Select.Option>
              ))}
            </Select>
          </div>
          {problem ? <ValidationMessage>{problem}</ValidationMessage> : null}
          <div className="v3-quality-actions">
            <Button
              data-size="sm"
              aria-disabled={busy || undefined}
              onClick={() => !busy && void save()}
            >
              {t('v3Quality.saveCase')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setForm(undefined)}>
              {t('v3Quality.cancel')}
            </Button>
          </div>
        </div>
      ) : null}
      {!set ? null : cases.status === 'loading' && list.length === 0 ? (
        <Skeleton variant="text" width="50%" />
      ) : (
        <CaseList
          cases={shown}
          busy={busy}
          marked={[]}
          onDelete={(c) =>
            void act(
              () =>
                api.quality.deleteCase(
                  tenant,
                  set.id,
                  c.id,
                  t('quality.deleteReason', { name: set.name }),
                ),
              t('quality.caseDeleted'),
            ).then((ok) => ok && changed())
          }
        />
      )}
      {list.length > shownFirst ? (
        <Link asChild data-size="sm">
          <button type="button" className="link-button" onClick={() => setAll((on) => !on)}>
            {all ? t('v3Quality.showFewer') : t('v3Quality.showAllCases', { count: list.length })}
          </button>
        </Link>
      ) : null}
      {canManage && set ? (
        <ImportCases
          api={api}
          tenant={tenant}
          testSet={set}
          existingIds={list.map((c) => c.id)}
          setFlash={setFlash}
          onImported={changed}
        />
      ) : null}
      {canManage ? (
        <SuggestedTests
          state={assistant.tests}
          off={assistant.availability.kind !== 'ready'}
          onSuggest={() => void assistant.suggestTests()}
          onDecide={(cid, decision) => {
            assistant.decideTest(cid, decision);
            if (decision === 'accepted') changed();
          }}
        />
      ) : null}
      <FeedbackProposals api={api} tenant={tenant} serviceId={id} setFlash={setFlash} />
    </section>
  );
};
