import { Button, Chip, Skeleton, Textarea } from '@digdir/designsystemet-react';
import { ArrowUpIcon, SparklesIcon } from '@navikt/aksel-icons';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AssistantProposal } from '../../api/assistant';
import { Icon } from '../../components/Icon';
import {
  applySpec,
  asServiceDefinition,
  type ServiceDefinition,
} from '../../data/service-definition';
import { ownInstructionsOf, withOwnInstructions } from '../../data/service-languages';
import { useT } from '../../i18n';
import { Questions } from '../services/assistant/cards';
import { proposalKey, type TurnEntry } from '../services/assistant/useAssistant';
import { instructionRows, proposalDiff, type ProposalRow } from './ask-diff';
import { askSectionTexts, offTopic } from './ask-section';
import { askDecisions, type AskDecision } from './ask-store';
import { ProposalTrial, useProposalTrial } from './ask-trial';
import { useServiceV3 } from './context';
import { scrollRailToEnd } from './run-answer';
import { useTestQuestions } from './try-cases';
import './run-drawer.css';
import './ask.css';

const order = (id: string) => Number(id.replace(/\D+/g, '')) || 0;

const DiffRows = ({ rows, label }: { rows: ProposalRow[]; label: string }) => (
  <div className="v3-ask-diff" role="group" aria-label={label}>
    {rows.map((row, i) =>
      row.kind === 'line' ? (
        <p key={i} className="v3-ask-line" data-op={row.op}>
          {row.op === 'remove' ? <del>{row.text}</del> : <ins>{row.text}</ins>}
        </p>
      ) : (
        <p key={i} className="v3-ask-change">
          {row.text}
        </p>
      ),
    )}
  </div>
);

const More = ({ thinking }: { thinking: boolean }) => {
  const t = useT();
  return (
    <>
      {thinking ? (
        <p className="v3-ask-waiting" role="status">
          {t('v3Ask.thinking')}
        </p>
      ) : null}
      <Skeleton className="v3-ask-more" variant="text" width={thinking ? '80%' : '40%'} />
    </>
  );
};

const Thinking = () => (
  <div className="v3-ask-reply" aria-busy>
    <More thinking />
  </div>
);

const ProposalCard = ({
  title,
  rows,
  decision,
  canApply,
  onApply,
  onDiscard,
  trial,
  reasons = [],
  note,
  failed,
  onUndone,
  elsewhere,
}: {
  title: string;
  rows: ProposalRow[];
  decision: AskDecision | undefined;
  canApply: boolean;
  onApply: () => void | Promise<void>;
  onDiscard: () => void;
  trial: { id: string; question: string | undefined; proposed: ServiceDefinition | undefined };
  reasons?: string[];
  note?: string | undefined;
  failed?: string | undefined;
  onUndone?: () => void;
  elsewhere?: { label: string; ask: () => void } | undefined;
}) => {
  const t = useT();
  const { definition, replace } = useServiceV3();
  const { latest, running, run } = useProposalTrial(trial.id);
  const [applying, setApplying] = useState(false);
  const [before, setBefore] = useState<ServiceDefinition>();
  const question = trial.question;
  const proposed = trial.proposed;
  return (
    <article className="v3-ask-proposal" aria-label={title} data-decision={decision}>
      <p className="v3-ask-proposal-head">
        <Icon icon={SparklesIcon} size={16} />
        {title}
      </p>
      {reasons.length === 1 ? <p className="v3-ask-reason">{reasons[0]}</p> : null}
      {reasons.length > 1 ? (
        <ul className="v3-ask-reason">
          {reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      ) : null}
      {rows.length ? <DiffRows rows={rows} label={t('v3Ask.diffLabel')} /> : null}
      {note ? <p className="v3-ask-note">{note}</p> : null}
      {failed ? <p className="v3-ask-note">{failed}</p> : null}
      <ProposalTrial answer={latest} />
      {decision ? (
        <div className="v3-ask-proposal-actions">
          <p className="v3-ask-decided" role="status">
            {decision === 'applied' ? t('v3Ask.applied') : t('v3Ask.discarded')}
          </p>
          {decision === 'applied' && before && onUndone ? (
            <Button
              variant="tertiary"
              data-size="sm"
              onClick={() => {
                replace(before);
                setBefore(undefined);
                onUndone();
              }}
            >
              {t('v3Ask.undo')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="v3-ask-proposal-actions">
          {canApply ? (
            <Button
              data-size="sm"
              aria-disabled={applying || undefined}
              onClick={() => {
                if (applying) return;
                setBefore(definition);
                setApplying(true);
                void Promise.resolve(onApply()).finally(() => setApplying(false));
              }}
            >
              {t('v3Ask.apply')}
            </Button>
          ) : null}
          {elsewhere ? (
            <Button variant="secondary" data-size="sm" onClick={elsewhere.ask}>
              {elsewhere.label}
            </Button>
          ) : null}
          <Button variant="tertiary" data-size="sm" onClick={onDiscard}>
            {t('v3Ask.discard')}
          </Button>
          {question && proposed ? (
            <Button
              variant="tertiary"
              data-size="sm"
              className="v3-ask-try"
              aria-disabled={running ? true : undefined}
              onClick={() => run(question, proposed)}
            >
              {t('v3Ask.tryQuestions')}
            </Button>
          ) : null}
        </div>
      )}
    </article>
  );
};

export const AskPane = () => {
  const t = useT();
  const {
    api,
    tenant,
    id,
    live,
    definition,
    assistant,
    applyProposal,
    patch,
    highlight,
    changeNames,
    readOnly,
    rail,
  } = useServiceV3();
  const { state: cases } = useTestQuestions(api, tenant, id, live);
  const [text, setText] = useState('');
  const [flowFailed, setFlowFailed] = useState<string[]>([]);
  const end = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, [rail.askTopic]);
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = 'auto';
    box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
  }, [text]);
  const scope = `${tenant}/${id}`;
  const decisions = useSyncExternalStore(askDecisions.subscribe, () => askDecisions.read(scope));
  const entries = Object.values(assistant.entries).sort((a, b) => order(a.id) - order(b.id));
  const improve = assistant.improve;
  const busy = assistant.pending || assistant.streaming;
  const improveLabel = t('v3Ask.improve');

  const last = entries.at(-1);
  useEffect(() => {
    scrollRailToEnd(end.current);
  }, [entries.length, improve.status, last?.streaming, last?.proposals.length]);

  const startImprove = () => {
    if (!readOnly && improve.status === 'idle')
      void assistant.startImprove(ownInstructionsOf(definition.spec));
  };

  const send = () => {
    const message = text.trim();
    if (!message || busy || readOnly) return;
    setText('');
    if (message.toLowerCase() === improveLabel.toLowerCase()) startImprove();
    else
      void assistant.send(
        rail.askTopic ? `${t('v3Ask.topic', { topic: rail.askTopic })}\n\n${message}` : message,
        undefined,
        message,
        rail.askSection,
      );
  };

  const decide = (key: string, decision: AskDecision) => askDecisions.set(scope, key, decision);

  const tryQuestion =
    rail.lastQuestion ?? (cases.status === 'ready' ? cases.questions[0]?.input : undefined);

  const proposalCard = (entry: TurnEntry, proposal: AssistantProposal) => {
    const key = proposalKey(entry.id, proposal.id);
    const diff = proposalDiff(entry.draft, proposal, t, changeNames);
    const section = entry.request.section;
    const off = offTopic(section, entry.draft, proposal);
    const appliesHere =
      !off &&
      !readOnly &&
      proposal.validation.ok &&
      (!!proposal.after || proposal.kind === 'interface');
    const elsewhere = off?.elsewhere;
    const title = diff?.labels.length
      ? t('v3Ask.proposalTitle', { what: diff.labels.join(', ') })
      : t('v3Ask.proposalTitle', { what: proposal.title });
    return (
      <ProposalCard
        key={key}
        title={title}
        rows={diff?.rows ?? []}
        decision={decisions[key]}
        canApply={appliesHere}
        note={
          off && section
            ? t('v3Ask.outsideTopic', { topic: t(askSectionTexts[section].title) })
            : diff
              ? undefined
              : proposal.detail
        }
        elsewhere={
          off && !readOnly
            ? elsewhere
              ? {
                  label: t('v3Setup.ask', { section: t(askSectionTexts[elsewhere].title) }),
                  ask: () =>
                    rail.askAbout(
                      elsewhere,
                      t(askSectionTexts[elsewhere].title),
                      t(askSectionTexts[elsewhere].question),
                    ),
                }
              : { label: t('v3Ask.askWithoutTopic'), ask: rail.clearAskTopic }
            : undefined
        }
        onApply={async () => {
          if (proposal.flows?.length) {
            setFlowFailed((f) => f.filter((k) => k !== key));
            try {
              await assistant.publishFlows(proposal);
            } catch {
              setFlowFailed((f) => [...f, key]);
              return;
            }
          }
          applyProposal(entry, proposal);
          decide(key, 'applied');
          highlight(diff?.field ?? proposal.section ?? 'instructions');
        }}
        onDiscard={() => decide(key, 'discarded')}
        onUndone={() => askDecisions.unset(scope, key)}
        reasons={
          diff && proposal.detail && proposal.detail !== proposal.title ? [proposal.detail] : []
        }
        failed={flowFailed.includes(key) ? t('assistant.flowPublishFailed') : undefined}
        trial={{
          id: key,
          question: readOnly || off ? undefined : tryQuestion,
          proposed: proposal.after ? asServiceDefinition(proposal.after) : undefined,
        }}
      />
    );
  };

  const improveCard = () => {
    if (improve.status === 'busy') return <Thinking />;
    if (improve.status !== 'open' && improve.status !== 'applied') return null;
    const after = improve.data.after;
    return (
      <ProposalCard
        title={t('v3Ask.proposalTitle', { what: t('v3Ask.instructions') })}
        rows={instructionRows(improve.previous, after)}
        reasons={improve.data.changes}
        decision={improve.status === 'applied' ? 'applied' : undefined}
        canApply={!readOnly}
        onApply={() => {
          patch((current) => withOwnInstructions(current.spec, after));
          assistant.setImprove({ ...improve, status: 'applied' });
          highlight('instructions');
        }}
        onDiscard={() => assistant.setImprove({ status: 'idle' })}
        onUndone={() => assistant.setImprove({ ...improve, status: 'open' })}
        trial={{
          id: `improve:${after}`,
          question: readOnly ? undefined : tryQuestion,
          proposed: applySpec(definition, (d) => withOwnInstructions(d.spec, after)),
        }}
      />
    );
  };

  const availability = assistant.availability;

  return (
    <div className="v3-ask" data-size="sm">
      <div className="v3-ask-log" aria-live="polite">
        {!entries.length && improve.status === 'idle' ? (
          <div className="v3-ask-start">
            <p className="v3-ask-intro">{t('v3Ask.intro')}</p>
            {readOnly ? null : (
              <Button variant="secondary" data-size="sm" onClick={startImprove}>
                {improveLabel}
              </Button>
            )}
          </div>
        ) : null}
        {entries.map((entry) => (
          <div key={entry.id} className="v3-ask-turn">
            {entry.message ? <p className="v3-ask-you">{entry.message}</p> : null}
            {entry.text || entry.streaming ? (
              <div className="v3-ask-reply" aria-busy={entry.streaming || undefined}>
                {entry.text
                  .split('\n\n')
                  .flatMap((part, i) => (part ? [<p key={i}>{part}</p>] : []))}
                {entry.streaming ? <More thinking={!entry.text} /> : null}
              </div>
            ) : null}
            {entry.questions.length && !entry.streaming && !readOnly ? (
              <Questions entry={entry} onSend={(answers) => assistant.answer(entry, answers)} />
            ) : null}
            {entry.proposals.map((p) => proposalCard(entry, p))}
            {entry.rejected.map((r) => (
              <p key={`${r.code}-${r.attempted}`} className="v3-ask-note">
                {t('v3Ask.rejected', { what: r.attempted, reason: r.reason })}
              </p>
            ))}
          </div>
        ))}
        {improveCard()}
        {availability.kind !== 'ready' ? (
          <div className="v3-ask-note" role="status">
            <p>{t(availability.kind === 'budget' ? 'v3Ask.budget' : 'v3Ask.unavailable')}</p>
            {availability.kind === 'unavailable' && !readOnly ? (
              <Button variant="tertiary" data-size="sm" onClick={assistant.retry}>
                {t('v3Ask.retry')}
              </Button>
            ) : null}
          </div>
        ) : null}
        <div ref={end} />
      </div>
      {readOnly ? null : (
        <form
          className="v3-run-composer"
          data-topic={rail.askTopic ? true : undefined}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          {rail.askTopic ? (
            <div className="v3-ask-topic">
              <Chip.Removable
                data-size="sm"
                data-color="info"
                aria-label={t('v3Ask.topicRemove', { topic: rail.askTopic })}
                onClick={rail.clearAskTopic}
              >
                {t('v3Ask.topic', { topic: rail.askTopic })}
              </Chip.Removable>
            </div>
          ) : null}
          <Textarea
            ref={input}
            data-size="sm"
            rows={3}
            aria-label={t('v3Ask.composerLabel')}
            placeholder={rail.askQuestion ?? t('v3Ask.composer')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          <Button
            type="submit"
            data-size="sm"
            icon
            aria-label={t('v3Ask.send')}
            aria-disabled={!text.trim() || busy ? true : undefined}
          >
            <Icon icon={ArrowUpIcon} size={20} />
          </Button>
        </form>
      )}
    </div>
  );
};
