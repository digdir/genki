import { Alert, Button, Textarea } from '@digdir/designsystemet-react';
import { approvalUsd, editCostUsd } from '@genai/contracts';
import { useFormat } from '@genai/i18n/react';
import { useRef, useState } from 'react';
import {
  ApiError,
  type ApiClient,
  type DemoDetail,
  type DemoDraft,
  type DemoRecording,
  type DemoSpec,
} from '../../api';
import { useT } from '../../i18n';
import { DialogError, ReasonDialog } from '../../ui';
import { canRecord, failureText, problemText, queueing, specOnly, type Edition } from './shared';
import { hasEditList } from './useFilm';

const suggestions = [
  'studio.suggestCalmer',
  'studio.suggestShorterStart',
  'studio.suggestMusic',
] as const;

type StepChange = 'same' | 'changed' | 'new' | 'removed';

export const stepChanges = (current: DemoSpec['steps'], proposed: DemoSpec['steps']) => [
  ...proposed.map((step, i) => {
    const before = current[i];
    const change: StepChange = !before ? 'new' : before.say === step.say ? 'same' : 'changed';
    return { n: i + 1, say: step.say, before: before?.say, change };
  }),
  ...current.slice(proposed.length).map((step, i) => ({
    n: proposed.length + i + 1,
    say: step.say,
    before: undefined,
    change: 'removed' as StepChange,
  })),
];

const changeLabels = {
  changed: 'studio.diffChanged',
  new: 'studio.diffNew',
  removed: 'studio.diffRemoved',
} as const;

const draftError = (error: unknown, t: ReturnType<typeof useT>) =>
  error instanceof ApiError && error.problem?.type === 'urn:genai:problem:demo-writer-budget'
    ? t('studio.draftBudget')
    : t('studio.draftFailed');

export const DirectorDraft = ({
  api,
  demo,
  current,
  onAccept,
}: {
  api: ApiClient;
  demo?: string;
  current: DemoSpec['steps'];
  onAccept: (spec: DemoSpec) => void;
}) => {
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [proposal, setProposal] = useState<DemoDraft | undefined>();
  const draft = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      setProposal(await api.draftDemo(text.trim(), demo));
    } catch (failure) {
      setError(draftError(failure, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="director director-start">
      <div className="chat">
        <div className="chat-director">
          <span className="chat-avatar" aria-hidden="true">
            R
          </span>
          <div className="chat-bubble">{t('studio.draftHello')}</div>
        </div>
        {proposal ? (
          <section className="plan draft-diff" aria-label={t('studio.draftProposed')}>
            <div className="plan-head">{t('studio.draftProposed')}</div>
            <ol>
              {stepChanges(current, proposal.spec.steps).map((step) => (
                <li key={step.n} className={`diff-${step.change}`}>
                  {step.change === 'same' ? null : (
                    <span className="diff-mark">{t(changeLabels[step.change])}</span>
                  )}
                  {step.change === 'removed' ? <del>{step.say}</del> : step.say}
                  {step.change === 'changed' ? (
                    <del className="diff-before">{step.before}</del>
                  ) : null}
                </li>
              ))}
            </ol>
            {proposal.drafter === 'rules' ? (
              <p className="draft-note">{t('studio.draftByRules')}</p>
            ) : null}
            <div className="plan-ok">
              <Button data-size="sm" onClick={() => onAccept(proposal.spec)}>
                {t('studio.draftAccept')}
              </Button>
              <Button data-size="sm" variant="tertiary" onClick={() => setProposal(undefined)}>
                {t('studio.draftDiscard')}
              </Button>
            </div>
          </section>
        ) : null}
      </div>
      <form
        className="chat-ask"
        onSubmit={(e) => {
          e.preventDefault();
          void draft();
        }}
      >
        <Textarea
          aria-label={t('studio.draftLabel')}
          placeholder={t('studio.draftPlaceholder')}
          rows={3}
          maxLength={2000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" data-size="sm" disabled={!text.trim()} loading={busy}>
          {t('studio.draftSend')}
        </Button>
      </form>
      {error ? (
        <Alert data-color="danger" data-size="sm">
          {error}
        </Alert>
      ) : null}
    </div>
  );
};

const withoutCards = ({ intro: _intro, outro: _outro, music: _music, ...rest }: DemoDetail) => rest;

const RedraftSteps = ({
  api,
  demo,
  onSaved,
}: {
  api: ApiClient;
  demo: DemoDetail;
  onSaved: () => void;
}) => {
  const t = useT();
  const [accepted, setAccepted] = useState<DemoSpec | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const saving = useRef(false);
  const use = async (spec: DemoSpec | undefined, reason: string) => {
    try {
      await api.saveDemo(
        demo.id,
        specOnly(
          spec
            ? {
                ...withoutCards(demo),
                steps: spec.steps,
                ...(spec.intro ? { intro: spec.intro } : {}),
                ...(spec.outro ? { outro: spec.outro } : {}),
                ...(spec.music ? { music: spec.music } : {}),
              }
            : demo,
        ),
        reason,
        demo.version,
      );
    } catch (error) {
      const text = problemText(error, t);
      if (text) throw new DialogError(text);
      throw error;
    }
    setAccepted(undefined);
    onSaved();
  };
  const acceptOwn = (spec: DemoSpec) => {
    if (saving.current) return;
    saving.current = true;
    void use(spec, t('studio.reasonOwnDraft'))
      .catch((error: unknown) => setFailed(failureText(error, t)))
      .finally(() => {
        saving.current = false;
      });
  };
  return (
    <>
      <DirectorDraft
        key={demo.version}
        api={api}
        demo={demo.id}
        current={demo.steps}
        onAccept={(spec) => (demo.storyboard?.ownDraft ? acceptOwn(spec) : setAccepted(spec))}
      />
      {failed ? (
        <Alert data-color="danger" data-size="sm">
          {failed}
        </Alert>
      ) : null}
      <ReasonDialog
        open={accepted !== undefined}
        title={t('studio.draftUseTitle')}
        text={t('studio.draftUseText')}
        confirmLabel={t('studio.draftUse')}
        onClose={() => setAccepted(undefined)}
        onConfirm={(reason) => use(accepted, reason)}
      />
    </>
  );
};

export const StudioDirector = ({
  api,
  demo,
  editions,
  recording,
  onSaved,
}: {
  api: ApiClient;
  demo: DemoDetail;
  editions: Edition[];
  recording: DemoRecording | undefined;
  onSaved: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const [ask, setAsk] = useState('');
  const [planned, setPlanned] = useState<string | undefined>();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const usd = (value: number) => f.number(value, { maximumFractionDigits: 2 });
  const number = (id: string) => editions.find((e) => e.recording.id === id)?.n;
  const past = demo.recordings.filter((r) => r.editOf && r.instruction && r.status === 'recorded');
  const editable = recording && hasEditList(recording) && canRecord(demo.recorder);
  const next = editions.length + 1;
  const estimate = recording ? editCostUsd(recording.steps) : 0;
  const cap = approvalUsd(estimate);

  const plan = () => {
    const text = ask.trim();
    if (!text) return;
    setPlanned(text);
    setAsk('');
    setError(undefined);
  };

  if (!editions.length) return <RedraftSteps api={api} demo={demo} onSaved={onSaved} />;
  if (rewriting)
    return (
      <>
        <RedraftSteps api={api} demo={demo} onSaved={onSaved} />
        <Button data-size="sm" variant="tertiary" onClick={() => setRewriting(false)}>
          {t('studio.draftBackToFilm')}
        </Button>
      </>
    );

  const priced = { n: next, usd: usd(estimate), cap: usd(cap) };
  const send = async (reason: string) => {
    if (!recording || !planned) return;
    await queueing(t, () => api.requestEdit(demo.id, reason, recording.id, planned, cap));
    onSaved();
  };
  const make = async () => {
    if (busy) return;
    if (!demo.storyboard?.ownDraft) {
      setAsking(true);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await send(t('studio.reasonEdit', priced));
    } catch (failure) {
      setError(failure instanceof DialogError ? failure.message : t('studio.editFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="director">
      <ReasonDialog
        open={asking}
        title={t('studio.editTitle', { n: next })}
        text={t('studio.editText')}
        confirmLabel={t('studio.editPriced', priced)}
        onClose={() => setAsking(false)}
        onConfirm={send}
      />
      <Button data-size="sm" variant="tertiary" onClick={() => setRewriting(true)}>
        {t('studio.draftRewrite')}
      </Button>
      <div className="chat">
        {past.map((r) => (
          <div key={r.id} className="chat-past">
            {t('studio.pastEdit', { n: number(r.id) ?? '', instruction: r.instruction ?? '' })}
            {r.costUsd !== undefined ? ` · ${usd(r.costUsd)} USD` : ''}
          </div>
        ))}
        <div className="chat-director">
          <span className="chat-avatar" aria-hidden="true">
            R
          </span>
          <div className="chat-bubble">
            {editable
              ? t('studio.directorHello')
              : !canRecord(demo.recorder)
                ? t('demos.recordingNotSetUp')
                : t('studio.directorNoEditList')}
          </div>
        </div>
        {planned ? (
          <>
            <div className="chat-me">{planned}</div>
            <div className="chat-director is-wide">
              <span className="chat-avatar" aria-hidden="true">
                R
              </span>
              <section className="plan" aria-label={t('studio.planFor', { n: next })}>
                <div className="plan-head">{t('studio.planFor', { n: next })}</div>
                <ul>
                  <li>{t('studio.planInstruction', { instruction: planned })}</li>
                  <li>{t('studio.planSameCapture')}</li>
                </ul>
                <dl className="plan-cost">
                  <dt>{t('studio.estimated')}</dt>
                  <dd>{usd(estimate)} USD</dd>
                  {recording?.costCapUsd !== undefined ? (
                    <>
                      <dt>{t('studio.spentOnFilm')}</dt>
                      <dd>
                        {t('studio.spentOf', {
                          spent: usd(recording.costUsd ?? 0),
                          cap: recording.costCapUsd,
                        })}
                      </dd>
                    </>
                  ) : null}
                </dl>
                <div className="plan-ok">
                  {error ? (
                    <Alert data-color="danger" data-size="sm">
                      {error}
                    </Alert>
                  ) : null}
                  <Button data-size="sm" disabled={busy} onClick={() => void make()}>
                    {t('studio.editPriced', priced)}
                  </Button>
                  <Button
                    data-size="sm"
                    variant="tertiary"
                    onClick={() => {
                      setPlanned(undefined);
                      setError(undefined);
                    }}
                  >
                    {t('studio.draftDiscard')}
                  </Button>
                </div>
              </section>
            </div>
          </>
        ) : null}
      </div>
      {editable ? (
        <>
          <div className="chat-suggest">
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => setAsk(t(s))}>
                {t(s)}
              </button>
            ))}
          </div>
          <form
            className="chat-ask"
            onSubmit={(e) => {
              e.preventDefault();
              plan();
            }}
          >
            <Textarea
              aria-label={t('studio.askLabel')}
              placeholder={t('studio.askLabel')}
              rows={1}
              maxLength={2000}
              value={ask}
              onChange={(e) => setAsk(e.target.value)}
            />
            <Button type="submit" data-size="sm" disabled={!ask.trim()}>
              {t('studio.send')}
            </Button>
          </form>
        </>
      ) : null}
    </div>
  );
};
