import {
  Button,
  Dropdown,
  Heading,
  Link,
  Popover,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { ChatElipsisIcon, MenuElipsisHorizontalIcon, SidebarRightIcon } from '@navikt/aksel-icons';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { LinkTabs } from '../../components/LinkTabs';
import { useT } from '../../i18n';
import type { Edition } from '../service/sections';
import { v3Href, v3TabLabels, v3Tabs, type V3Tab } from './tabs';
import './edition.css';

export interface FrameStatus {
  text: ReactNode;
  tone: 'changed' | 'published' | 'read-only' | 'neutral';
  changes?: readonly string[];
  changeLinks?: Readonly<Record<string, string>>;
}

export const ServiceV3Header = ({
  id,
  name,
  edition,
  onEdition,
  editionSpace = false,
  status,
  railOpen,
  onTry,
  publishHref,
  publishBlocked,
  publishPrimary,
  more,
}: {
  id: string;
  name: string;
  edition: Edition;
  onEdition: ((edition: Edition) => void) | undefined;
  editionSpace?: boolean;
  status: FrameStatus;
  railOpen: boolean;
  onTry: () => void;
  publishHref: string | undefined;
  publishBlocked?: string | undefined;
  publishPrimary: boolean;
  more: ReactNode;
}) => {
  const t = useT();
  const [changesOpen, setChangesOpen] = useState(false);
  const [belowTabs, setBelowTabs] = useState(0);
  return (
    <div className="v3-head-row">
      <div className="v3-title">
        <span className="v3-tile" aria-hidden="true">
          <Icon icon={ChatElipsisIcon} />
        </span>
        <Heading level={1} data-size="sm" className="v3-name">
          {name}
        </Heading>
      </div>
      <div className="v3-controls">
        {onEdition ? (
          <ToggleGroup
            data-size="sm"
            aria-label={t('v3Frame.editionLabel')}
            value={edition}
            onChange={(v) => onEdition(v as Edition)}
            className="v3-edition"
          >
            <ToggleGroup.Item value="test">{t('v3Frame.editionTest')}</ToggleGroup.Item>
            <ToggleGroup.Item value="inUse">{t('v3Frame.editionInUse')}</ToggleGroup.Item>
          </ToggleGroup>
        ) : editionSpace ? (
          <div
            className="ds-toggle-group v3-edition"
            data-size="sm"
            data-placeholder
            aria-hidden="true"
          >
            <span className="ds-button" data-size="sm">
              {t('v3Frame.editionTest')}
            </span>
            <span className="ds-button" data-size="sm">
              {t('v3Frame.editionInUse')}
            </span>
          </div>
        ) : null}
        {status.changes?.length ? (
          <Popover.TriggerContext>
            <Popover.Trigger
              variant="tertiary"
              data-size="sm"
              className="v3-status v3-status-button"
              data-tone={status.tone}
              onClick={(event) => {
                const head = event.currentTarget.closest('.v3-head');
                if (head)
                  setBelowTabs(
                    Math.max(
                      0,
                      head.getBoundingClientRect().bottom -
                        event.currentTarget.getBoundingClientRect().bottom,
                    ),
                  );
                setChangesOpen((open) => !open);
              }}
            >
              <span className="v3-status-text" id={`v3-status-${id}`}>
                {status.text}
              </span>
            </Popover.Trigger>
            <Popover
              placement="bottom-end"
              data-size="sm"
              className="v3-status-pop"
              style={{ marginBlockStart: belowTabs }}
              open={changesOpen}
              onClose={() => setChangesOpen(false)}
            >
              <Heading level={2} data-size="2xs">
                {t('v3Frame.changesTitle')}
              </Heading>
              <ul className="v3-status-list">
                {status.changes.map((text) => (
                  <li key={text}>
                    {status.changeLinks?.[text] ? (
                      <Link href={status.changeLinks[text]} onClick={() => setChangesOpen(false)}>
                        {text}
                      </Link>
                    ) : (
                      text
                    )}
                  </li>
                ))}
              </ul>
              {publishHref ? (
                <Link href={publishHref} onClick={() => setChangesOpen(false)}>
                  {t('v3Frame.changesLink')} ›
                </Link>
              ) : null}
            </Popover>
          </Popover.TriggerContext>
        ) : (
          <p className="v3-status" data-tone={status.tone} aria-live="polite">
            <span className="v3-status-text">{status.text}</span>
          </p>
        )}
        <div className="v3-actions">
          <Button
            variant="secondary"
            data-size="sm"
            className="v3-try-toggle"
            aria-expanded={railOpen}
            aria-controls={`v3-rail-${id}`}
            onClick={onTry}
          >
            <Icon icon={SidebarRightIcon} />
            {t('v3Frame.try')}
          </Button>
          {publishHref ? (
            <Button asChild variant={publishPrimary ? 'primary' : 'secondary'} data-size="sm">
              <a
                href={publishHref}
                aria-describedby={status.changes?.length ? `v3-status-${id}` : undefined}
              >
                {t('v3Frame.publish')}
              </a>
            </Button>
          ) : publishBlocked ? (
            <>
              <Button
                variant="secondary"
                data-size="sm"
                aria-disabled="true"
                title={publishBlocked}
                aria-describedby={`v3-publish-why-${id}`}
              >
                {t('v3Frame.publish')}
              </Button>
              <span id={`v3-publish-why-${id}`} hidden>
                {publishBlocked}
              </span>
            </>
          ) : null}
          {more}
        </div>
      </div>
    </div>
  );
};

export const TestEditionMenu = ({ name, onDelete }: { name: string; onDelete: () => void }) => {
  const t = useT();
  return (
    <Dropdown.TriggerContext>
      <Dropdown.Trigger
        variant="tertiary"
        data-size="sm"
        icon
        aria-label={t('serviceLifecycle.moreFor', { name })}
      >
        <Icon icon={MenuElipsisHorizontalIcon} />
      </Dropdown.Trigger>
      <Dropdown
        placement="bottom-end"
        data-size="sm"
        aria-label={t('serviceLifecycle.moreFor', { name })}
      >
        <Dropdown.List>
          <Dropdown.Item>
            <Dropdown.Button onClick={onDelete}>{t('v3Frame.deleteTest')}</Dropdown.Button>
          </Dropdown.Item>
        </Dropdown.List>
      </Dropdown>
    </Dropdown.TriggerContext>
  );
};

export const ServiceV3Tabs = ({
  id,
  name,
  current,
  edition,
}: {
  id: string;
  name: string;
  current: V3Tab | undefined;
  edition: Edition;
}) => {
  const t = useT();
  return (
    <LinkTabs
      label={t('v3Frame.tabsLabel', { name })}
      className="v3-tabs"
      focusFirstWhenNone
      current={current ?? ''}
      tabs={v3Tabs.map((tab) => ({
        key: tab,
        label: t(v3TabLabels[tab]),
        href: v3Href(id, tab, tab === 'log' || tab === 'overview' ? 'test' : edition),
      }))}
    />
  );
};

export const ServiceV3Frame = ({
  header,
  tabs,
  notices,
  main,
  rail,
  wide,
}: {
  header: ReactNode;
  tabs: ReactNode;
  notices: ReactNode;
  main: ReactNode;
  rail: ReactNode;
  wide: boolean;
}) => {
  const page = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const box = head.current;
    const root = document.documentElement;
    if (!box) return;
    const sync = () => {
      const height = `${Math.ceil(box.getBoundingClientRect().height)}px`;
      page.current?.style.setProperty('--v3-head-h', height);
      root.style.scrollPaddingTop = height;
    };
    sync();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sync);
    observer?.observe(box);
    return () => {
      observer?.disconnect();
      root.style.scrollPaddingTop = '';
    };
  }, []);
  return (
    <div className="v3-page" data-wide={wide || undefined} ref={page}>
      <header className="v3-head" ref={head}>
        {header}
        {tabs}
      </header>
      <div className="v3-body">
        <div className="v3-main">
          {notices}
          {main}
        </div>
        {rail}
      </div>
    </div>
  );
};
