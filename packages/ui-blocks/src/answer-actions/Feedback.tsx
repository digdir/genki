import {
  Button,
  Chip,
  Dialog,
  Field,
  Fieldset,
  Heading,
  Label,
  Tag,
  Textarea,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import {
  PaperplaneIcon,
  ThumbDownFillIcon,
  ThumbDownIcon,
  ThumbUpFillIcon,
  ThumbUpIcon,
  XMarkIcon,
} from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Tooltip } from '../tooltip/Tooltip.js';
import { translator, useT } from './i18n.js';
import type { AnswerFeedback, AnswerFeedbackStatus, AnswerRating } from './types.js';

const reasonKeys = [
  'answerActions.reasonWrong',
  'answerActions.reasonNoSource',
  'answerActions.reasonOutdated',
  'answerActions.reasonHard',
] as const;

// The reasons are sent in bokmål, whatever language the person reads, as genki stores them.
const stored = translator('nb');

export const FEEDBACK_MAX_LENGTH = 300;

/** Where the details after a thumb are asked for: under the row, or in «Tilbakemelding». */
export type FeedbackForm = 'inline' | 'dialog';

interface FeedbackProps {
  status: AnswerFeedbackStatus | undefined;
  /** The service the thanks names, «Tilbakemeldingen din gjør Kunnskapsassistenten bedre». */
  serviceName?: string | undefined;
  onSend: (feedback: AnswerFeedback) => void;
  form: FeedbackForm;
}

/**
 * «Var svaret nyttig?», generalised from genki's former chat client: two thumbs for the actions' row, and
 * under it the optional reasons and comment and how the sending went. A click on a thumb sends
 * the rating at once; the reasons and the comment come after, sent with the rating again. The
 * platform keeps the latest feedback on a run, so each send replaces the one before.
 */
export const useFeedback = ({
  status,
  serviceName,
  onSend,
  form: shape,
}: FeedbackProps): {
  thumbs: ReactNode;
  panel: ReactNode;
} => {
  const t = useT();
  const [rating, setRating] = useState<AnswerRating>();
  const [picked, setPicked] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  // The details last sent, which a new rating is sent with, as the platform takes the whole.
  const [details, setDetails] = useState<{ reasons: string[]; comment: string }>({
    reasons: [],
    comment: '',
  });
  // Whether the last send had the details, which decides what the status line says.
  const [withDetails, setWithDetails] = useState(false);
  const [open, setOpen] = useState(false);
  // Sent, and the app has not said how it went since: the status is about an earlier send.
  const [awaiting, setAwaiting] = useState(false);
  useEffect(() => setAwaiting(false), [status]);
  const result = awaiting ? undefined : status;
  const commentId = useId();
  const counterId = useId();
  const headingId = useId();
  const busy = status === 'sending';
  const inDialog = shape === 'dialog';
  const form = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const thumbs = useRef<Partial<Record<AnswerRating, HTMLButtonElement | null>>>({});
  const opened = useRef(false);
  const wasOpen = useRef(false);

  const send = (feedback: AnswerFeedback, full: boolean) => {
    setWithDetails(full);
    setAwaiting(true);
    onSend(feedback);
  };

  // The same thumb again only sends again when the last send failed; the other one changes it.
  const choose = (value: AnswerRating) => {
    if (busy || (value === rating && result !== 'failed')) return;
    opened.current = !open;
    setRating(value);
    setOpen(true);
    send(
      {
        rating: value,
        reasons: value === 'down' ? details.reasons : [],
        comment: details.comment,
      },
      false,
    );
  };

  // The form opens under the answer, often at the foot of the column, where a docked question
  // field can hide its buttons. Brought into sight once, when the reader opens it; the field's
  // scroll margin keeps it clear of the field.
  useEffect(() => {
    if (!opened.current) return;
    opened.current = false;
    if (!inDialog) form.current?.scrollIntoView?.({ block: 'nearest' });
  }, [rating]);

  // Shown, the dialog's first control takes focus: a no's first reason, else the field; closed, the chosen thumb.
  useEffect(() => {
    if (!inDialog) return;
    const firstReason = form.current?.querySelector<HTMLInputElement>(
      '.uib-answer-actions-reasons input',
    );
    if (open) (rating === 'down' && firstReason ? firstReason : field.current)?.focus();
    else if (wasOpen.current && rating) thumbs.current[rating]?.focus();
    wasOpen.current = open;
  }, [open]);

  // Closing the form takes away the button that had focus, so focus goes to the chosen thumb.
  const close = () => {
    if (!inDialog && form.current?.contains(document.activeElement) && rating)
      thumbs.current[rating]?.focus();
    setOpen(false);
  };

  // The form closes once the details are sent. The effect runs on the render that saw them sent.
  const detailsSent = result === 'sent' && withDetails;
  useEffect(() => {
    if (detailsSent) close();
  }, [detailsSent]);

  const submit = () => {
    if (!rating || busy) return;
    const reasons = rating === 'down' ? picked : [];
    setDetails({ reasons, comment });
    send({ rating, reasons, comment }, true);
  };

  // Thanks only once the person is done (after «Send», «Hopp over» or the dialog); a failure is said at once.
  const message: { text: string; color: 'success' | 'danger' } | undefined =
    result === 'failed'
      ? { text: t('answerActions.notSent'), color: 'danger' }
      : result === 'sent' && !open
        ? {
            text: inDialog
              ? t('answerActions.thanksFeedback')
              : t('answerActions.thanks', {
                  service: serviceName ?? t('answerActions.theService'),
                }),
            color: 'success',
          }
        : undefined;
  // Designsystemet's ValidationMessage in its success or danger colour; `inline` draws it as a span in a line.
  const said = (shown: typeof message, inline = false) =>
    shown ? (
      <ValidationMessage data-size="sm" data-color={shown.color} asChild={inline}>
        {inline ? <span>{shown.text}</span> : shown.text}
      </ValidationMessage>
    ) : null;

  // «Hva var galt?»: a no's reasons as chips, sent in bokmål with the rating as genki stores them.
  const reasonChips = (legend: ReactNode, size?: 'sm') => (
    <Fieldset {...(size ? { 'data-size': size } : {})}>
      <Fieldset.Legend>{legend}</Fieldset.Legend>
      <div className="uib-answer-actions-reasons">
        {reasonKeys.map((key) => {
          const reason = stored(key);
          return (
            <Chip.Checkbox
              key={key}
              {...(size ? { 'data-size': size } : {})}
              checked={picked.includes(reason)}
              onChange={() =>
                setPicked((list) =>
                  list.includes(reason) ? list.filter((r) => r !== reason) : [...list, reason],
                )
              }
            >
              {t(key)}
            </Chip.Checkbox>
          );
        })}
      </div>
    </Fieldset>
  );

  // Icons alone, named and with a tooltip, so the row stays one quiet line under the answer.
  const thumb = (value: AnswerRating) => {
    const pressed = rating === value;
    const label = value === 'up' ? t('answerActions.rateUp') : t('answerActions.rateDown');
    const Icon =
      value === 'up'
        ? pressed
          ? ThumbUpFillIcon
          : ThumbUpIcon
        : pressed
          ? ThumbDownFillIcon
          : ThumbDownIcon;
    return (
      <Tooltip content={label}>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={label}
          aria-pressed={pressed}
          ref={(button) => {
            thumbs.current[value] = button;
          }}
          onClick={() => choose(value)}
        >
          <Icon aria-hidden />
        </Button>
      </Tooltip>
    );
  };

  const group = (thanks?: ReactNode) => (
    <span role="group" aria-label={t('answerActions.useful')} className="uib-answer-actions-thumbs">
      {thumb('up')}
      {thumb('down')}
      {thanks}
    </span>
  );

  if (inDialog)
    return {
      // Always drawn, and quiet while the dialog is open, which says it there; a failure keeps its danger colour.
      thumbs: group(
        <span role="status" className="uib-answer-actions-thanks">
          {open ? null : message?.color === 'danger' ? said(message, true) : message?.text}
        </span>,
      ),
      panel: (
        <Dialog
          open={Boolean(rating) && open}
          onClose={() => close()}
          closeButton={t('answerActions.close')}
          aria-labelledby={headingId}
          data-size="md"
          data-color="accent"
        >
          <Dialog.Block>
            <Heading level={2} data-size="xs" id={headingId}>
              {t('answerActions.feedbackTitle')}
            </Heading>
          </Dialog.Block>
          <Dialog.Block className="uib-answer-actions-dialog" ref={form}>
            {rating === 'down'
              ? reasonChips(
                  <>
                    {t('answerActions.whatWrongLegend')}{' '}
                    <Tag data-size="sm" data-color="info">
                      {t('answerActions.optional')}
                    </Tag>
                  </>,
                )
              : null}
            <Field>
              <Label htmlFor={commentId}>
                {t('answerActions.tellMore')}{' '}
                <Tag data-size="sm" data-color="info">
                  {t('answerActions.optional')}
                </Tag>
              </Label>
              <Textarea
                ref={field}
                id={commentId}
                rows={3}
                placeholder={
                  rating === 'down' ? t('answerActions.rateDown') : t('answerActions.rateUp')
                }
                maxLength={FEEDBACK_MAX_LENGTH}
                value={comment}
                aria-describedby={counterId}
                onChange={(event) => setComment(event.target.value)}
              />
              <span id={counterId} className="uib-answer-actions-counter">
                {t('answerActions.counter', { length: comment.length, max: FEEDBACK_MAX_LENGTH })}
              </span>
            </Field>
            <div className="uib-answer-actions-form-actions">
              <Button loading={busy} onClick={submit}>
                <PaperplaneIcon aria-hidden />
                {t('answerActions.send')}
              </Button>
              <Button variant="secondary" onClick={() => close()}>
                <XMarkIcon aria-hidden />
                {t('answerActions.cancel')}
              </Button>
              <div role="status">{result === 'failed' ? said(message) : null}</div>
            </div>
          </Dialog.Block>
        </Dialog>
      ),
    };

  return {
    thumbs: group(),
    panel: (
      <>
        {rating && open ? (
          <div
            role="group"
            aria-label={t('answerActions.feedback')}
            className="uib-answer-actions-form"
            ref={form}
          >
            {rating === 'down' ? reasonChips(t('answerActions.whatWrong'), 'sm') : null}
            <Field data-size="sm">
              <Label htmlFor={commentId}>{t('answerActions.comment')}</Label>
              <Textarea
                id={commentId}
                className="uib-answer-actions-comment"
                rows={2}
                maxLength={FEEDBACK_MAX_LENGTH}
                value={comment}
                aria-describedby={counterId}
                onChange={(event) => setComment(event.target.value)}
              />
              <span id={counterId} className="uib-answer-actions-counter">
                {t('answerActions.counter', { length: comment.length, max: FEEDBACK_MAX_LENGTH })}
              </span>
            </Field>
            <div className="uib-answer-actions-form-actions">
              <Button data-size="sm" loading={busy && withDetails} onClick={submit}>
                {t('answerActions.send')}
              </Button>
              <Button variant="tertiary" data-size="sm" onClick={close}>
                {t('answerActions.skip')}
              </Button>
            </div>
          </div>
        ) : null}
        {/* Always drawn, so what it says is announced when it changes. */}
        <div role="status" className="uib-answer-actions-status">
          {said(message)}
        </div>
      </>
    ),
  };
};
