import { Button, Heading, Paragraph, Textfield } from '@digdir/designsystemet-react';
import type { BlockData } from '@genai/contracts/block-fields';
import { XMarkIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api';
import type { BlockCase } from '../../api/design';
import { Problems } from './Problems';
import { idFromName } from './naming';
import { useT } from '../../i18n';
import { useStudio, type Toast } from './studio-context';
import { changedOnly, emitSource, issueUrl, lineDiff } from './studio-model';

export const issueBody = (request: string, before: string, after: string) => {
  const diff = changedOnly(lineDiff(before, after))
    .map((l) => `${l.sign}${l.text}`)
    .join('\n');
  return `${request}\n\n\`\`\`diff\n${diff}\n\`\`\`\n`;
};

export const IssueDialog = ({ onClose }: { onClose: () => void }) => {
  const ctx = useStudio();
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
  }, []);
  const request =
    ctx.claude && 'text' in ctx.claude
      ? ctx.claude.text
      : t('studio.issueDefault', { name: ctx.name });
  const title = t('studio.issueTitle', { name: ctx.name });
  const body = issueBody(request, emitSource(ctx.saved), ctx.source);
  return (
    <dialog
      ref={ref}
      className="ds-dialog studio-dialog"
      aria-labelledby="studio-issue-h"
      onClose={onClose}
    >
      <div className="studio-ph">
        <Heading level={2} data-size="xs" id="studio-issue-h">
          {t('studio.issueHeading')}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('studio.close')}
          onClick={onClose}
        >
          <XMarkIcon aria-hidden />
        </Button>
      </div>
      <div className="studio-sec">
        <Paragraph data-size="sm">{t('studio.issueLead')}</Paragraph>
        <span className="studio-lbl">{t('studio.issueTitleLabel')}</span>
        <strong>{title}</strong>
        <span className="studio-lbl">{t('studio.issueBodyLabel')}</span>
        <pre className="studio-hand studio-issue-body">{body}</pre>
      </div>
      <div className="studio-sec studio-row studio-end">
        <Button variant="secondary" onClick={onClose}>
          {t('design.archiveCancel')}
        </Button>
        <a
          className="ds-button"
          data-variant="primary"
          href={issueUrl(title, body)}
          target="_blank"
          rel="noreferrer"
          onClick={onClose}
        >
          {t('studio.openGithub')}
        </a>
      </div>
    </dialog>
  );
};

export const StudioToast = ({
  toast,
  onUndo,
  onClose,
}: {
  toast: Toast;
  onUndo: () => void;
  onClose: () => void;
}) => {
  const t = useT();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const timer = setTimeout(() => close.current(), 8000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div className="studio-toast" role="status">
      <span>{toast.text}</span>
      {toast.undo ? (
        <button type="button" onClick={onUndo}>
          {t('studio.undo')}
        </button>
      ) : null}
      <button type="button" aria-label={t('studio.close')} onClick={onClose}>
        ×
      </button>
    </div>
  );
};

type CaseField = 'name' | 'question' | 'answer';

export const caseFieldOf = (path: string): CaseField | undefined =>
  path === 'name' || path === 'case'
    ? 'name'
    : path === 'data.question.text'
      ? 'question'
      : path === 'data.answer.text'
        ? 'answer'
        : undefined;

export const SaveCaseDialog = ({
  from,
  onClose,
  onSaved,
}: {
  from: BlockData;
  onClose: () => void;
  onSaved: (saved: BlockCase) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
  }, []);
  const [name, setName] = useState('');
  const [question, setQuestion] = useState(from.question?.text ?? '');
  const [answer, setAnswer] = useState(from.answer?.text ?? '');
  const [errors, setErrors] = useState<Partial<Record<CaseField, string>>>({});
  const [other, setOther] = useState<unknown>(undefined);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    if (!name.trim()) {
      setErrors({ name: t('studio.caseNameNeeded') });
      return;
    }
    setBusy(true);
    setErrors({});
    setOther(undefined);
    try {
      const data: BlockData = {
        ...from,
        question: { ...from.question, text: question },
        ...(from.answer ? { answer: { ...from.answer, text: answer } } : {}),
      };
      onSaved(
        await ctx.api.design.saveCase(
          ctx.tenant,
          ctx.detail.id,
          idFromName(name),
          { name: name.trim(), state: 'filled', data },
          t('studio.caseReason', { name: name.trim() }),
        ),
      );
    } catch (e) {
      const found: Partial<Record<CaseField, string>> = {};
      const rest = (e instanceof ApiError && e.status === 422 ? (e.problem?.errors ?? []) : [])
        .map((p) => {
          const field = caseFieldOf(p.path);
          if (field) found[field] = t('studio.casePersonal');
          return field;
        })
        .filter(Boolean);
      setErrors(found);
      if (rest.length === 0) setOther(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className="ds-dialog studio-dialog"
      aria-labelledby="studio-case-h"
      onClose={onClose}
    >
      <div className="studio-ph">
        <Heading level={2} data-size="xs" id="studio-case-h">
          {t('studio.saveCase')}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('studio.close')}
          onClick={onClose}
        >
          <XMarkIcon aria-hidden />
        </Button>
      </div>
      <div className="studio-sec">
        <Textfield
          label={t('studio.caseName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          {...(errors.name ? { error: errors.name } : {})}
        />
        <Textfield
          multiline
          rows={2}
          label={t('studio.caseQuestion')}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          {...(errors.question ? { error: errors.question } : {})}
        />
        {from.answer ? (
          <Textfield
            multiline
            rows={5}
            label={t('studio.caseAnswer')}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            {...(errors.answer ? { error: errors.answer } : {})}
          />
        ) : null}
        {other ? <Problems error={other} /> : null}
      </div>
      <div className="studio-sec studio-row studio-end">
        <Paragraph data-size="sm">{t('studio.caseNames')}</Paragraph>
        <Button variant="secondary" onClick={onClose}>
          {t('design.archiveCancel')}
        </Button>
        <Button aria-disabled={busy || undefined} onClick={() => void save()}>
          {t('studio.caseSave')}
        </Button>
      </div>
    </dialog>
  );
};
