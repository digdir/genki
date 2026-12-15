import { Dropdown } from '@digdir/designsystemet-react';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  FilesIcon,
  FileTextIcon,
  FloppydiskIcon,
  FolderIcon,
  LinkIcon,
  ClipboardIcon,
} from '@navikt/aksel-icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { classes } from '../dom.js';
import { useFeedback, type FeedbackForm } from './Feedback.js';
import { useT } from './i18n.js';
import type { AnswerCopied, AnswerFeedback, AnswerFeedbackStatus } from './types.js';

export interface AnswerActionsProps {
  /** Shows «Kopier» with «Kun svaret». The app copies the answer's words, without its sources. */
  onCopyAnswer?: (() => void) | undefined;
  /** «Svaret med kildeliste» in «Kopier». The app copies the answer and its sources as markdown. */
  onCopyWithSources?: (() => void) | undefined;
  /** «Lenke til tråden» in «Kopier»; without it the choice is left out. */
  onCopyLink?: (() => void) | undefined;
  saveProjects?: readonly { id: string; name: string }[] | undefined;
  onSaveToProject?: ((projectId: string) => void) | undefined;
  onDownload?: ((format: 'docx' | 'pdf') => void) | undefined;
  /** What the app's last copy did. Pass a new object for each copy; the receipt clears itself. */
  copied?: AnswerCopied | undefined;
  /**
   * Shows a thumb up and a thumb down first in the row, with `onFeedback`. Off unless asked for:
   * kunnskapsassistenten took the feedback under each answer out on 6 October 2026, because it
   * adds a lot of noise under every answer, and its decision log has it to be rethought.
   */
  feedback?: boolean | undefined;
  /**
   * The app sends the rating, reasons and comment. Raised on the click on a thumb, and again in
   * full when the reasons and comment are sent or the rating changes. Drawn only with `feedback`.
   */
  onFeedback?: ((feedback: AnswerFeedback) => void) | undefined;
  /** How the app's sending went. */
  feedbackStatus?: AnswerFeedbackStatus | undefined;
  /** The service the thanks for feedback names; without it, «tjenesten». */
  serviceName?: string | undefined;
  /** `dialog`: a thumb opens «Tilbakemelding», as the dev boards draw it. Else the form is under the row. */
  feedbackForm?: FeedbackForm | undefined;
  /** The app's own actions, after «Kopier». */
  actions?: ReactNode;
  /** At the far end of the row, outside every button. */
  end?: ReactNode;
  /** Designsystemet's `data-color` for the block. Neutral unless given, as kunnskapsassistenten. */
  color?: string | undefined;
  className?: string | undefined;
}

/** How long a copy receipt stays on screen. */
export const RECEIPT_MS = 4000;

/** Shows each new receipt the app passes, and clears it after {@link RECEIPT_MS}. */
const useReceipt = (copied: AnswerCopied | undefined) => {
  const [shown, setShown] = useState(copied);
  useEffect(() => {
    setShown(copied);
    if (!copied) return;
    const timer = setTimeout(() => setShown(undefined), RECEIPT_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return shown;
};

/**
 * What a reader can do with a finished answer: say whether it was useful, and copy it, with or
 * without its sources, or the link to its thread, from one «Kopier» menu. The block only raises
 * events; the app copies and sends, and passes back what happened.
 */
export const AnswerActions = ({
  onCopyAnswer,
  onCopyWithSources,
  onCopyLink,
  saveProjects = [],
  onSaveToProject,
  onDownload,
  copied,
  feedback = false,
  onFeedback,
  feedbackStatus,
  serviceName,
  feedbackForm = 'inline',
  actions,
  end,
  color = 'neutral',
  className,
}: AnswerActionsProps) => {
  const t = useT();
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const receipt = useReceipt(copied);
  // Controlled: a choice closes the menu before the app copies, so the receipt is not hidden.
  const [open, setOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const asks = feedback && onFeedback !== undefined;
  const rating = useFeedback({
    status: feedbackStatus,
    serviceName,
    onSend: onFeedback ?? (() => {}),
    form: feedbackForm,
  });

  // The receipt grows the column under a reader at the end; `nearest` moves it no further
  // than it must. A drawn focus ring then takes back what it needs; a pointer draws none.
  useEffect(() => {
    if (!receipt) return;
    const focused = document.activeElement;
    receiptRef.current?.scrollIntoView?.({ block: 'nearest' });
    if (focused instanceof HTMLElement && focused.matches(':focus-visible'))
      focused.scrollIntoView?.({ block: 'nearest' });
  }, [receipt]);

  const copies = Boolean(onCopyAnswer || onCopyWithSources || onCopyLink);
  const intoProject = onSaveToProject && saveProjects.length > 0 ? onSaveToProject : undefined;
  const saves = Boolean(intoProject || onDownload);
  if (!copies && !saves && !asks && actions === undefined && end === undefined) return null;

  const receiptText = !receipt
    ? ''
    : receipt.kind === 'failed'
      ? t('answerActions.copyFailed')
      : receipt.kind === 'link'
        ? t('answerActions.linkCopied')
        : receipt.kind === 'saved'
          ? t('answerActions.saved', { project: receipt.project })
          : receipt.kind === 'saveFailed'
            ? t('answerActions.saveFailed')
            : receipt.sources
              ? t('answerActions.copiedWithSources', { count: receipt.sources })
              : t('answerActions.copied');

  // The choice goes with the closed menu, so focus goes back to «Kopier», where it came from.
  const choose = (action: () => void) => {
    setOpen(false);
    triggerRef.current?.focus();
    action();
  };
  const chooseSave = (action: () => void) => {
    setSaveOpen(false);
    saveRef.current?.focus();
    action();
  };
  const choice = (
    label: string,
    icon: ReactNode,
    action: () => void,
    pick: (action: () => void) => void = choose,
    key: string = label,
  ) => (
    <Dropdown.Item key={key}>
      <Dropdown.Button onClick={() => pick(action)}>
        {icon}
        {label}
      </Dropdown.Button>
    </Dropdown.Item>
  );

  return (
    <div
      className={classes('uib-answer-actions', className)}
      data-color={color}
      data-feedback-form={feedbackForm === 'dialog' ? 'dialog' : undefined}
    >
      <div className="uib-answer-actions-row">
        {asks ? rating.thumbs : null}
        {copies ? (
          <Dropdown.TriggerContext>
            <Dropdown.Trigger ref={triggerRef} variant="tertiary" data-size="sm">
              <FilesIcon aria-hidden />
              {t('answerActions.copy')}
              {open ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
            </Dropdown.Trigger>
            <Dropdown
              open={open}
              onOpen={() => setOpen(true)}
              onClose={() => setOpen(false)}
              placement="bottom-start"
              data-size="sm"
            >
              {/* Buttons, not role="menu", as Designsystemet recommends without the arrow keys. */}
              <Dropdown.List>
                {onCopyAnswer
                  ? choice(
                      t('answerActions.copyAnswer'),
                      <ClipboardIcon aria-hidden />,
                      onCopyAnswer,
                    )
                  : null}
                {onCopyWithSources
                  ? choice(
                      t('answerActions.copyWithSources'),
                      <FileTextIcon aria-hidden />,
                      onCopyWithSources,
                    )
                  : null}
                {onCopyLink
                  ? choice(t('answerActions.copyLink'), <LinkIcon aria-hidden />, onCopyLink)
                  : null}
              </Dropdown.List>
            </Dropdown>
          </Dropdown.TriggerContext>
        ) : null}
        {saves ? (
          <Dropdown.TriggerContext>
            <Dropdown.Trigger ref={saveRef} variant="tertiary" data-size="sm">
              <FloppydiskIcon aria-hidden />
              {t('answerActions.save')}
              {saveOpen ? <ChevronUpIcon aria-hidden /> : <ChevronDownIcon aria-hidden />}
            </Dropdown.Trigger>
            <Dropdown
              open={saveOpen}
              onOpen={() => setSaveOpen(true)}
              onClose={() => setSaveOpen(false)}
              placement="bottom-start"
              data-size="sm"
            >
              {intoProject ? (
                <>
                  <Dropdown.Heading>{t('answerActions.saveInProject')}</Dropdown.Heading>
                  <Dropdown.List>
                    {saveProjects.map((project) =>
                      choice(
                        project.name,
                        <FolderIcon aria-hidden />,
                        () => intoProject(project.id),
                        chooseSave,
                        project.id,
                      ),
                    )}
                  </Dropdown.List>
                </>
              ) : null}
              {onDownload ? (
                <>
                  <Dropdown.Heading>{t('answerActions.download')}</Dropdown.Heading>
                  <Dropdown.List>
                    {choice(
                      t('answerActions.downloadWord'),
                      <FileTextIcon aria-hidden />,
                      () => onDownload('docx'),
                      chooseSave,
                    )}
                    {choice(
                      t('answerActions.downloadPdf'),
                      <FileTextIcon aria-hidden />,
                      () => onDownload('pdf'),
                      chooseSave,
                    )}
                  </Dropdown.List>
                </>
              ) : null}
            </Dropdown>
          </Dropdown.TriggerContext>
        ) : null}
        {actions}
        {end !== undefined ? <span className="uib-answer-actions-end">{end}</span> : null}
        {/* Always drawn while there is something to copy, never hidden while empty: a
            live region and its text that arrive in the same frame announce nothing. */}
        {copies || saves ? (
          <p aria-live="polite" className="uib-answer-actions-receipt" ref={receiptRef}>
            {receiptText}
          </p>
        ) : null}
      </div>
      {asks ? rating.panel : null}
    </div>
  );
};
