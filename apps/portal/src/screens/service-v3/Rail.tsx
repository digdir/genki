import { Button, Tabs, TabsList, TabsPanel, TabsTab } from '@digdir/designsystemet-react';
import { ExpandIcon, ShrinkIcon, XMarkIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { useFlag } from '../../flags';
import { useT } from '../../i18n';
import type { RailPane } from './context';

export const railMin = 320;
export const railMax = 520;
export const railDefault = 360;
export const sheetBelow = 1280;
const widthKey = 'genki:v3-rail-width';
const closedKey = 'genki:v3-rail-closed';

export const clampRail = (width: number) => Math.round(Math.min(railMax, Math.max(railMin, width)));

export const storedRailWidth = (): number => {
  try {
    const raw = Number(window.localStorage.getItem(widthKey));
    return Number.isFinite(raw) && raw > 0 ? clampRail(raw) : railDefault;
  } catch {
    return railDefault;
  }
};

const hasStoredWidth = () => {
  try {
    return window.localStorage.getItem(widthKey) !== null;
  } catch {
    return false;
  }
};

export const railClosedByUser = () => {
  try {
    return window.localStorage.getItem(closedKey) === '1';
  } catch {
    return false;
  }
};

export const rememberRailClosed = (closed: boolean) => {
  try {
    if (closed) window.localStorage.setItem(closedKey, '1');
    else window.localStorage.removeItem(closedKey);
  } catch {
    return;
  }
};

const storeRailWidth = (width: number) => {
  try {
    window.localStorage.setItem(widthKey, String(width));
  } catch {
    return;
  }
};

const isSheet = () =>
  typeof window !== 'undefined' && typeof window.innerWidth === 'number'
    ? window.innerWidth < sheetBelow
    : false;

export const useSheet = () => {
  const [sheet, setSheet] = useState(isSheet);
  useEffect(() => {
    const update = () => setSheet(isSheet());
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return sheet;
};

export const Rail = ({
  id,
  open,
  pane,
  onPane,
  onClose,
  tryPane,
  askPane,
  drawer,
}: {
  id: string;
  open: boolean;
  pane: RailPane;
  onPane: (pane: RailPane) => void;
  onClose: () => void;
  tryPane?: ReactNode;
  askPane: ReactNode;
  drawer: ReactNode;
}) => {
  const t = useT();
  const v4 = useFlag('serviceV4');
  const sheet = useSheet();
  const [width, setWidth] = useState(storedRailWidth);
  const [sized, setSized] = useState(hasStoredWidth);
  const drag = useRef<{ x: number; width: number } | undefined>(undefined);
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? Math.max(width, railMax) : width;
  const resize = (next: number) => {
    const clamped = clampRail(next);
    setWidth(clamped);
    setSized(true);
    storeRailWidth(clamped);
  };
  useEffect(() => {
    if (!open || !sheet) return;
    const escape = (event: globalThis.KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [open, sheet, onClose]);
  if (!open) return null;
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 40 : 10;
    if (event.key === 'ArrowLeft') resize(width + step);
    else if (event.key === 'ArrowRight') resize(width - step);
    else if (event.key === 'Home') resize(railMax);
    else if (event.key === 'End') resize(railMin);
    else return;
    event.preventDefault();
  };
  const body = (
    <aside
      id={`v3-rail-${id}`}
      className="v3-rail"
      data-sheet={sheet || undefined}
      data-fill={sheet || sized || expanded ? undefined : true}
      aria-label={t(v4 ? 'v3Frame.launcherLabel' : 'v3Frame.railLabel')}
      style={
        sheet
          ? undefined
          : sized || expanded
            ? { inlineSize: `${shown}px` }
            : { flexBasis: `${width}px` }
      }
    >
      {sheet ? null : (
        <div
          className="v3-rail-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('v3Frame.railResize')}
          aria-valuemin={railMin}
          aria-valuemax={railMax}
          aria-valuenow={width}
          tabIndex={0}
          onKeyDown={onKey}
          onPointerDown={(event) => {
            const rail = event.currentTarget.parentElement;
            drag.current = {
              x: event.clientX,
              width: rail ? rail.getBoundingClientRect().width : width,
            };
            event.currentTarget.setPointerCapture?.(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current) resize(drag.current.width + drag.current.x - event.clientX);
          }}
          onPointerUp={() => {
            drag.current = undefined;
          }}
        />
      )}
      {drawer ?? (
        <Tabs
          data-size="sm"
          value={pane}
          onChange={(v) => onPane(v as RailPane)}
          className="v3-rail-tabs"
        >
          <div className="v3-rail-top">
            <TabsList>
              {tryPane === undefined ? null : <TabsTab value="try">{t('v3Frame.paneTry')}</TabsTab>}
              <TabsTab value="ask">{t(v4 ? 'v3Frame.paneHelp' : 'v3Frame.paneAsk')}</TabsTab>
            </TabsList>
            {sheet ? null : (
              <Button
                variant="tertiary"
                data-size="sm"
                icon
                className="v3-rail-expand"
                aria-pressed={expanded}
                aria-label={t('v3Try.railExpand')}
                onClick={() => setExpanded((on) => !on)}
              >
                <Icon icon={expanded ? ShrinkIcon : ExpandIcon} />
              </Button>
            )}
            <Button
              variant="tertiary"
              data-size="sm"
              icon
              aria-label={t('v3Frame.railClose')}
              onClick={onClose}
            >
              <Icon icon={XMarkIcon} />
            </Button>
          </div>
          <TabsPanel value="try" className="v3-rail-panel">
            {pane === 'try' ? tryPane : null}
          </TabsPanel>
          <TabsPanel value="ask" className="v3-rail-panel">
            {pane === 'ask' ? askPane : null}
          </TabsPanel>
        </Tabs>
      )}
    </aside>
  );
  if (!sheet) return body;
  return (
    <div className="v3-sheet">
      <div className="v3-sheet-dim" aria-hidden="true" onClick={onClose} />
      {body}
    </div>
  );
};
