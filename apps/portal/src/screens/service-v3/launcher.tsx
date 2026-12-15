import { Button } from '@digdir/designsystemet-react';
import { XMarkIcon } from '@navikt/aksel-icons';
import { forwardRef, useState } from 'react';
import { useT } from '../../i18n';
import './launcher.css';

/** Placeholder face from the genki mascot's head, until the designer draws the small version. */
export const MascotFace = () => (
  <svg viewBox="0 0 48 48" width="32" height="32" aria-hidden="true" className="v3-mascot">
    <g stroke="#1c2a40" strokeWidth="2" strokeLinecap="round" fill="none">
      <line x1="31" y1="12" x2="35" y2="5.5" />
      <circle cx="35.5" cy="5" r="3" fill="#f0585b" stroke="none" />
      <rect x="5" y="12" width="38" height="27" rx="13" fill="#3d8ef0" stroke="none" />
      <rect x="10" y="17.5" width="28" height="16.5" rx="7.5" fill="#f5f8fc" stroke="none" />
      <path d="M15 26.5 q3 -4 6 0 M27 26.5 q3 -4 6 0" />
      <rect x="22" y="29" width="4" height="1.8" rx="0.9" fill="#1c2a40" stroke="none" />
    </g>
  </svg>
);

const introKey = 'genki:v3-launcher-intro-seen';

const introSeen = () => {
  try {
    return window.localStorage.getItem(introKey) === '1';
  } catch {
    return true;
  }
};

export const markLauncherIntroSeen = () => {
  try {
    window.localStorage.setItem(introKey, '1');
  } catch {
    return;
  }
};

export const AssistantLauncher = forwardRef<HTMLButtonElement, { onOpen: () => void }>(
  ({ onOpen }, ref) => {
    const t = useT();
    const [intro, setIntro] = useState(() => !introSeen());
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const dismiss = () => {
      markLauncherIntroSeen();
      setIntro(false);
    };
    return (
      <div className="v3-launcher-dock">
        {intro ? (
          <div className="v3-launcher-intro" role="note">
            <p>{t('v3Frame.launcherIntro')}</p>
            <Button
              variant="tertiary"
              data-size="sm"
              icon
              aria-label={t('v3Frame.launcherIntroClose')}
              onClick={dismiss}
            >
              <XMarkIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        {hovered || focused ? (
          <span className="v3-launcher-label" aria-hidden="true">
            {t('v3Frame.launcher')}
          </span>
        ) : null}
        <Button
          ref={ref}
          variant="secondary"
          icon
          className="v3-launcher"
          aria-label={t('v3Frame.launcher')}
          onClick={onOpen}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        >
          <MascotFace />
        </Button>
      </div>
    );
  },
);
AssistantLauncher.displayName = 'AssistantLauncher';
