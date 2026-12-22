import type { ServiceDefinition } from '../../data/service-definition';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import { MetaLine, SideAnswer, useModelName } from './run-answer';
import { modelOfSteps } from './run-explain';
import { setupErrorText } from './try-refusal';
import { askTry } from './try-run';
import { tryKey, useTryState } from './try-store';

export const trialKey = (tenant: string, id: string, proposal: string) =>
  `${tryKey(tenant, id)}#ask:${proposal}`;

export const useProposalTrial = (proposal: string) => {
  const t = useT();
  const { api, tenant, id, definition, files } = useServiceV3();
  const modelName = useModelName();
  const key = trialKey(tenant, id, proposal);
  const state = useTryState(key);
  const latest = state.answers.at(-1);
  const running =
    !!latest && Object.values(latest.sides).some((side) => side?.status === 'running');
  const run = (question: string, proposed: ServiceDefinition | undefined) => {
    if (running) return;
    void askTry({
      api,
      tenant,
      id,
      key,
      question,
      primary: 'test',
      primaryEdition: { definition: proposed ?? definition, files, version: 'draft' },
      compareWith: proposed ? { definition, files, version: 'draft' } : undefined,
      compareAs: 'before',
      proposal: true,
      failedText: t('v3Try.failed'),
      refusedText: (model) => t('v3Try.modelRefused', { model: modelName(model) }),
      setupErrorText: (errors) => setupErrorText(errors, t),
    });
  };
  return { latest, running, run };
};

export const ProposalTrial = ({
  answer,
}: {
  answer: ReturnType<typeof useProposalTrial>['latest'];
}) => {
  const t = useT();
  const modelName = useModelName();
  const side = answer?.sides.test;
  if (!answer || !side) return null;
  const before = answer.sides.before;
  const bothDone = side.status === 'done' && before?.status === 'done';
  const same = bothDone && side.text.trim() === before.text.trim();
  return (
    <section className="v3-ask-trial" aria-label={t('v3Try.withProposal')}>
      <p className="v3-ask-trial-question">{answer.question}</p>
      <p className="v3-ask-trial-label">{t('v3Try.withProposal')}</p>
      <SideAnswer side={side} />
      {side.result ? (
        <MetaLine
          timeMs={side.result.timeMs}
          costNok={side.result.costNok}
          model={modelName(modelOfSteps(side.steps) ?? side.model)}
        />
      ) : null}
      {same ? <p className="v3-ask-trial-same">{t('v3Ask.sameAsBefore')}</p> : null}
      {before && !same && before.status !== 'running' ? (
        <details className="v3-ask-trial-before">
          <summary>{t('v3Ask.withoutProposal')}</summary>
          <SideAnswer side={before} />
        </details>
      ) : null}
    </section>
  );
};
