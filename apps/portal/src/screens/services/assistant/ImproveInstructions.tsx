import { Button, Tag } from '@digdir/designsystemet-react';
import { SparklesIcon } from '@navikt/aksel-icons';
import { BusyButton } from '../../../components/BusyButton';
import { Icon } from '../../../components/Icon';
import { useT } from '../../../i18n';
import type { ImproveState } from './useAssistant';

export const ImproveInstructions = ({
  state,
  off,
  onToggle,
  onApply,
  onUndo,
  onClose,
  look = 'button',
}: {
  look?: 'button' | 'chip';
  state: ImproveState;
  off: boolean;
  onToggle: () => void;
  onApply: () => void;
  onUndo: () => void;
  onClose: () => void;
}) => {
  const t = useT();
  const open = state.status === 'open' || state.status === 'applied';
  return (
    <div className="stack-xs">
      <BusyButton
        variant={look === 'chip' ? 'tertiary' : 'secondary'}
        data-size="sm"
        className={look === 'chip' ? 'ask-chip align-start' : 'align-start'}
        aria-expanded={open}
        busy={state.status === 'busy'}
        busyLabel={t('assistant.improveBusy')}
        aria-disabled={off || undefined}
        onClick={() => !off && onToggle()}
      >
        {look === 'chip' ? <Icon icon={SparklesIcon} size={18} /> : null}
        {t('assistant.improve')}
      </BusyButton>
      {open ? (
        <div className="ax-suggestion-panel">
          <Tag data-size="sm" data-color="info">
            {t('assistant.fromAssistant')}
          </Tag>
          <ul className="ax-changes">
            {state.data.changes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="ax-before-after">
            <div>
              <span className="ax-label">{t('assistant.before')}</span>
              <div className="ax-text-box">{state.previous}</div>
            </div>
            <div>
              <span className="ax-label">{t('assistant.after')}</span>
              <div className="ax-text-box" data-after="true">
                {state.data.after}
              </div>
            </div>
          </div>
          {state.status === 'open' ? (
            <div className="ax-row">
              <Button variant="primary" data-size="sm" onClick={onApply}>
                {t('assistant.useSuggestion')}
              </Button>
              <Button variant="secondary" data-size="sm" onClick={onClose}>
                {t('assistant.discard')}
              </Button>
            </div>
          ) : (
            <div className="ax-row" role="status">
              <span>{t('assistant.appliedNote')}</span>
              <Button variant="tertiary" data-size="sm" onClick={onUndo}>
                {t('assistant.undo')}
              </Button>
              <Button variant="tertiary" data-size="sm" onClick={onClose}>
                {t('assistant.close')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
