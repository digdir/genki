import { Button } from '@digdir/designsystemet-react';
import type { ApiClient } from '../../api';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import { tryKey, useTryState } from './try-store';

/**
 * What a never-published service should do next. Oppsett ends with it and the header's
 * primary button shows it, so the two never point different ways. Utforming is not a step:
 * a chat service publishes fine on the recommended layout.
 */
export type NextStep = { kind: 'try' } | { kind: 'publish'; href: string };

export const nextStepOf = ({
  published,
  tried,
  publishHref,
}: {
  published: boolean;
  tried: boolean;
  publishHref: string | undefined;
}): NextStep | undefined =>
  published
    ? undefined
    : !tried
      ? { kind: 'try' }
      : publishHref
        ? { kind: 'publish', href: publishHref }
        : undefined;

/** Whether anyone has tried the service: an answer in this session, or a trial in its log. */
export const useTried = (
  service: { api: ApiClient; tenant: string; id: string; live: boolean },
  on: boolean,
) => {
  const { api, tenant, id, live } = service;
  const answers = useTryState(tryKey(tenant, id)).answers;
  const here = answers.some((answer) =>
    Object.values(answer.sides).some((side) => side?.status === 'done'),
  );
  const [logged] = useAsync(
    async (signal) =>
      on && live
        ? api.serviceTabs
            .taskPage(tenant, { service: id, origin: 'playground', limit: 1, offset: 0 }, signal)
            .then((page) => page.total > 0)
            .catch(() => false)
        : false,
    [api, tenant, id, live, on],
  );
  return here || (logged.status === 'ready' && logged.data);
};

export const useNextStepLabel = () => {
  const t = useT();
  return (step: NextStep) => t(step.kind === 'try' ? 'v3Frame.tryNext' : 'v3Frame.toPublish');
};

/** The one next step at the end of Oppsett. */
export const SetupNextStep = ({ step }: { step: NextStep }) => {
  const { rail } = useServiceV3();
  const label = useNextStepLabel()(step);
  return (
    <div className="v3-setup-next">
      {step.kind === 'try' ? (
        <Button variant="primary" onClick={() => rail.show('try')}>
          {label}
        </Button>
      ) : (
        <Button asChild variant="primary">
          <a href={step.href}>{label}</a>
        </Button>
      )}
    </div>
  );
};
