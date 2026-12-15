import { Alert, Button, Dialog, Heading, Paragraph } from '@digdir/designsystemet-react';
import { useState } from 'react';
import type { ApiClient } from '../../api';
import { ApiError } from '../../api/error';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import { useT, type PlainKey } from '../../i18n';
import { useRights } from '../../Shell';
import type { TaskRow } from '../../types';

export type RunAction = 'approve' | 'reject' | 'stop';

const titles: Record<RunAction, PlainKey> = {
  approve: 'runActions.approveTitle',
  reject: 'runActions.rejectTitle',
  stop: 'runActions.stopTitle',
};

const done: Record<RunAction, PlainKey> = {
  approve: 'runActions.approved',
  reject: 'runActions.rejected',
  stop: 'runActions.stopped',
};

const problems: Record<string, PlainKey> = {
  'urn:genai:problem:run-finished': 'runActions.finished',
  'urn:genai:problem:run-not-cancellable': 'runActions.notStoppable',
  'urn:genai:problem:run-not-waiting': 'runActions.notWaiting',
  'urn:genai:problem:approval-answered': 'runActions.answered',
  'urn:genai:problem:approval-expired': 'runActions.expired',
  'urn:genai:problem:approval-assigned': 'runActions.assigned',
  'urn:genai:problem:approval-people-only': 'runActions.peopleOnly',
  'urn:genai:problem:not-an-approval': 'runActions.notAnApproval',
};

const waitingFor: Record<string, PlainKey> = {
  approval: 'runActions.waitingApproval',
  review: 'runActions.waitingReview',
};

const waitingText = (reason = ''): PlainKey =>
  Object.hasOwn(waitingFor, reason) ? (waitingFor[reason] as PlainKey) : 'runActions.waiting';

const failureOf = (error: unknown): PlainKey => {
  if (!(error instanceof ApiError)) return 'runActions.failed';
  return (
    problems[error.problem?.type ?? ''] ??
    (error.status === 403 ? 'runActions.refused' : 'runActions.failed')
  );
};

export const RunActions = ({
  api,
  tenant,
  row,
  onChanged,
}: {
  api: ApiClient;
  tenant: string;
  row: TaskRow;
  onChanged: (action: RunAction) => void;
}) => {
  const t = useT();
  const rights = useRights();
  const [action, setAction] = useState<RunAction>();
  const [reason, setReason] = useState('');
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<PlainKey>();
  const [message, setMessage] = useState<PlainKey>();
  const expiresAt = row.interrupt?.expiresAt;
  const waiting =
    row.status === 'interrupted' &&
    row.interrupt !== undefined &&
    (expiresAt === undefined || Date.parse(expiresAt) > Date.now());
  const live = ['queued', 'running', 'interrupted'].includes(row.status);
  const canAct = rights.has('use-services') || rights.has('manage-services');
  const stoppable = live && row.cancellable === true;
  if (message) return <Done text={t(message)} />;
  if (!canAct || (!waiting && !stoppable)) return null;

  const open = (next: RunAction) => {
    setAction(next);
    setReason('');
    setShowError(false);
    setFailure(undefined);
  };
  const close = () => setAction(undefined);

  const confirm = async () => {
    if (!action || busy) return;
    if (reasonProblem(reason, t)) {
      setShowError(true);
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      if (action === 'stop') await api.cancelTask(tenant, row.id, reason.trim());
      else
        await api.answerApproval(
          tenant,
          row.id,
          { decision: action, interrupt: row.interrupt?.id ?? '' },
          reason.trim(),
        );
      setMessage(done[action]);
      setAction(undefined);
      onChanged(action);
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {waiting ? (
        <Alert data-color="warning" data-size="sm" className="log-run-waiting">
          <Paragraph data-size="sm">{t(waitingText(row.interrupt?.reason))}</Paragraph>
          <div className="actions">
            <Button data-size="sm" onClick={() => open('approve')}>
              {t('runActions.approve')}
            </Button>
            <Button data-size="sm" variant="secondary" onClick={() => open('reject')}>
              {t('runActions.reject')}
            </Button>
          </div>
        </Alert>
      ) : null}
      {stoppable ? (
        <div>
          <Button
            data-size="sm"
            variant="tertiary"
            data-color="danger"
            onClick={() => open('stop')}
          >
            {t('runActions.stop')}
          </Button>
        </div>
      ) : null}
      {action ? (
        <Dialog
          open
          modal
          closeButton={false}
          onCancel={(e) => {
            e.preventDefault();
            close();
          }}
          aria-labelledby="run-action-h"
        >
          <div className="stack">
            <Heading level={2} data-size="sm" id="run-action-h">
              {t(titles[action])}
            </Heading>
            <ReasonField value={reason} onChange={setReason} showError={showError} />
            {failure ? (
              <Alert data-color="danger" data-size="sm" role="alert">
                {t(failure)}
              </Alert>
            ) : null}
            <div className="actions">
              <Button
                data-size="sm"
                {...(action === 'approve' ? {} : { 'data-color': 'danger' as const })}
                aria-disabled={busy || undefined}
                onClick={() => void confirm()}
              >
                {t(
                  action === 'approve'
                    ? 'runActions.approve'
                    : action === 'reject'
                      ? 'runActions.reject'
                      : 'runActions.stop',
                )}
              </Button>
              <Button data-size="sm" variant="secondary" onClick={close}>
                {t('runActions.cancel')}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
};

const Done = ({ text }: { text: string }) => (
  <p role="status" className="log-copy-ok">
    {text}
  </p>
);
