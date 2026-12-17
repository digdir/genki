import { Button, Dialog, Heading, Paragraph } from '@digdir/designsystemet-react';
import { useEffect, useId, useRef, useState, type MouseEvent } from 'react';
import { useT } from './i18n.js';

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** «Du forlater tjenesten» before a link opens a page outside the service in a new tab. */
export const useLeaveWarning = () => {
  const t = useT();
  const headingId = useId();
  const stay = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState<string>();

  // Not autoFocus, which Designsystemet honours only after the opening animation.
  useEffect(() => {
    if (leaving) stay.current?.focus();
  }, [leaving]);

  /** A link's onClick: the dialog in place of the new tab. */
  const ask = (url: string) => (event: MouseEvent) => {
    event.preventDefault();
    setLeaving(url);
  };

  const dialog = (
    <Dialog
      open={leaving !== undefined}
      onClose={() => setLeaving(undefined)}
      closedby="closerequest"
      closeButton={t('sources.leaveClose')}
      aria-labelledby={headingId}
      data-size="sm"
    >
      <Dialog.Block>
        <Heading level={2} data-size="xs" id={headingId}>
          {t('sources.leaveHeading')}
        </Heading>
        <Paragraph>{t('sources.leaveText', { host: leaving ? hostOf(leaving) : '' })}</Paragraph>
      </Dialog.Block>
      <Dialog.Block className="uib-sources-leave-actions">
        <Button
          onClick={() => {
            if (leaving) window.open(leaving, '_blank', 'noopener,noreferrer');
            setLeaving(undefined);
          }}
        >
          {t('sources.leaveOpen')}
        </Button>
        <Button ref={stay} variant="secondary" onClick={() => setLeaving(undefined)}>
          {t('sources.leaveCancel')}
        </Button>
      </Dialog.Block>
    </Dialog>
  );

  return { ask, dialog };
};
