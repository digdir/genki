import { Button, Card, Details, Paragraph } from '@digdir/designsystemet-react';
import { ChatIcon, ChevronRightIcon } from '@navikt/aksel-icons';
import { createContext, useContext, useId, type ReactNode } from 'react';
import { Icon, type IconComponent } from '../../components/Icon';
import type { ServiceDefinition, SpecPatch } from '../../data/service-definition';
import { useFlag } from '../../flags';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import { V3Section } from './layout';
import { undoPatch } from '../catalogue/test-edition';

export interface SetupNotice {
  section: string;
  text: string;
  undo: SpecPatch;
  after: SpecPatch;
}

export const stillApplies = (notice: SetupNotice, definition: ServiceDefinition) =>
  Object.entries(notice.after).every(
    ([key, value]) =>
      JSON.stringify(definition.spec[key as keyof SpecPatch]) === JSON.stringify(value),
  );

interface Notices {
  notice: SetupNotice | undefined;
  notify: (notice: SetupNotice | undefined) => void;
}

export const NoticeContext = createContext<Notices>({
  notice: undefined,
  notify: () => undefined,
});

export const useNotice = () => useContext(NoticeContext);

export const ComparedEdition = createContext<'inUse' | 'test'>('inUse');

export const useOtherEdition = () => {
  const t = useT();
  const { readOnly } = useServiceV3();
  const other = useContext(ComparedEdition);
  return {
    shown: other === 'test' || !readOnly,
    text: (value: string) =>
      t(other === 'test' ? 'v3Setup.testValue' : 'v3Setup.inUseValue', { value }),
  };
};

export const undoOf = (definition: ServiceDefinition, change: SpecPatch): SpecPatch =>
  undoPatch(definition.spec, change);

export const focusSection = (id: string) =>
  document.getElementById(id)?.querySelector<HTMLElement>('h2')?.focus();

const Notice = ({ notice }: { notice: SetupNotice }) => {
  const t = useT();
  const { patch } = useServiceV3();
  const { notify } = useNotice();
  return (
    <p className="v3-setup-notice">
      <span>{notice.text}</span>
      <Button
        variant="tertiary"
        data-size="sm"
        onClick={() => {
          patch(notice.undo);
          notify(undefined);
          focusSection(notice.section);
        }}
      >
        {t('v3Setup.undo')}
      </Button>
    </p>
  );
};

export const AdvancedLink = ({ href, label }: { href: string; label: string }) => (
  <Button asChild variant="tertiary" data-size="sm" className="v3-setup-advanced">
    <a href={href}>
      {label}
      <Icon icon={ChevronRightIcon} size={16} />
    </a>
  </Button>
);

interface OpenRow {
  open: string | undefined;
  setOpen: (key: string | undefined) => void;
}

export const OpenRowContext = createContext<OpenRow>({ open: undefined, setOpen: () => undefined });

export const useOpenRow = (key: string) => {
  const { open, setOpen } = useContext(OpenRowContext);
  return {
    isOpen: open === key,
    toggle: () => setOpen(open === key ? undefined : key),
    close: () => setOpen(undefined),
    openIt: () => setOpen(key),
  };
};

export interface SectionMarker {
  matches: boolean;
  onReset?: (() => void) | undefined;
  target: string;
  same?: string;
  changed?: string;
}

const Marker = ({ marker, section }: { marker: SectionMarker; section: string }) => {
  const t = useT();
  const { readOnly } = useServiceV3();
  return (
    <span className="v3-setup-marker" data-changed={marker.matches ? undefined : true}>
      {marker.matches ? (
        (marker.same ?? t('v3Setup.markRecommended'))
      ) : (
        <>
          {marker.changed ?? t('v3Setup.markChanged')}
          {readOnly || !marker.onReset ? null : (
            <>
              <span aria-hidden="true">·</span>
              <Button
                variant="tertiary"
                data-size="sm"
                className="v3-setup-reset"
                aria-label={t('v3Setup.resetLabel', { section, value: marker.target })}
                onClick={marker.onReset}
              >
                {t('v3Setup.reset', { value: marker.target })}
              </Button>
            </>
          )}
        </>
      )}
    </span>
  );
};

export const SetupSection = ({
  id,
  title,
  lead,
  question,
  improve = false,
  marker,
  inUseNote,
  children,
}: {
  id: string;
  title: string;
  lead?: string;
  question?: string;
  improve?: boolean;
  marker?: SectionMarker | undefined;
  inUseNote?: string | undefined;
  children: ReactNode;
}) => {
  const t = useT();
  const { rail, readOnly } = useServiceV3();
  const { notice } = useNotice();
  const other = useOtherEdition();
  return (
    <V3Section
      id={id}
      className="v3-setup-section"
      title={title}
      meta={
        marker ? (
          <Marker
            marker={notice?.section === id ? { ...marker, onReset: undefined } : marker}
            section={title}
          />
        ) : undefined
      }
      lead={lead}
    >
      {notice?.section === id && !readOnly ? <Notice notice={notice} /> : null}
      {inUseNote && other.shown ? (
        <Paragraph data-size="sm" className="v3-setup-in-use">
          {other.text(inUseNote)}
        </Paragraph>
      ) : null}
      {children}
      {question && !readOnly ? (
        <Button
          variant="tertiary"
          data-size="sm"
          className="v3-setup-ask"
          aria-label={t('v3Setup.ask', { section: title })}
          onClick={() => rail.askAbout(title, question, improve)}
        >
          <Icon icon={ChatIcon} size={18} />
          {t('v3Setup.askShort')}
        </Button>
      ) : null}
    </V3Section>
  );
};

export const TypeTile = ({ icon }: { icon: IconComponent }) => (
  <span className="v3-setup-tile">
    <Icon icon={icon} size={18} />
  </span>
);

export const SetupRow = ({
  rowKey,
  id,
  icon,
  label,
  value,
  meta,
  inUseValue,
  locked,
  action,
  editor,
}: {
  rowKey: string;
  id?: string;
  icon?: IconComponent;
  label: string;
  value?: ReactNode;
  meta?: ReactNode;
  inUseValue?: string | undefined;
  locked?: boolean;
  action?: ReactNode;
  editor?: ReactNode;
}) => {
  const t = useT();
  const { readOnly } = useServiceV3();
  const { isOpen, toggle } = useOpenRow(rowKey);
  const editable = !!editor && !readOnly && !locked;
  const editorId = useId();
  const other = useOtherEdition();
  const inUseShown =
    other.shown && inUseValue !== undefined && typeof value === 'string' && inUseValue !== value;
  return (
    <div
      className="v3-setup-row"
      id={id}
      data-open={isOpen || undefined}
      data-plain={icon ? undefined : true}
    >
      {icon ? (
        <span className="v3-setup-row-icon">
          <TypeTile icon={icon} />
        </span>
      ) : null}
      <span className="v3-setup-row-label">{label}</span>
      <span className="v3-setup-row-value">
        {value ? <span className="v3-setup-row-main">{value}</span> : null}
        {meta ? <span className="v3-setup-row-meta">{meta}</span> : null}
        {inUseShown ? <span className="v3-setup-row-meta">{other.text(inUseValue)}</span> : null}
      </span>
      <span className="v3-setup-row-action">
        {locked ? (
          <span className="v3-setup-locked">{t('v3Setup.lockedByOrg')}</span>
        ) : editable ? (
          <Button
            variant="tertiary"
            data-size="sm"
            aria-expanded={isOpen}
            aria-controls={editorId}
            aria-label={t(isOpen ? 'v3Setup.hideLabel' : 'v3Setup.editLabel', { name: label })}
            onClick={toggle}
          >
            {isOpen ? t('v3Setup.hide') : t('v3Setup.edit')}
          </Button>
        ) : readOnly ? null : (
          action
        )}
      </span>
      {editable && isOpen ? (
        <div className="v3-setup-row-editor" id={editorId}>
          {editor}
        </div>
      ) : null}
    </div>
  );
};

export interface SettingDetail {
  label: string;
  value: ReactNode;
}

export const SettingCard = ({
  icon,
  title,
  tag,
  explain,
  facts = [],
  summary,
  details = [],
  detailsLink,
  action,
  editor,
}: {
  icon: IconComponent;
  title: ReactNode;
  tag?: ReactNode;
  explain: ReactNode;
  facts?: string[];
  summary?: { title: string; rows: SettingDetail[] } | undefined;
  details?: SettingDetail[];
  detailsLink?: ReactNode;
  action?: ReactNode;
  editor?: ReactNode;
}) => {
  const t = useT();
  const { readOnly } = useServiceV3();
  const actionBelow = useFlag('serviceV4');
  return (
    <Card data-color="neutral" className="v3-setup-card">
      <div className="v3-setting">
        <div className="v3-setting-head">
          <TypeTile icon={icon} />
          <div className="v3-setting-text">
            <span className="v3-setting-title">
              <span className="v3-setup-model-title">{title}</span>
              {tag}
            </span>
            <span className="v3-setting-explain">{explain}</span>
            {facts.length ? (
              <span className="v3-setup-model-facts">
                {facts.map((fact) => (
                  <span key={fact}>{fact}</span>
                ))}
              </span>
            ) : null}
          </div>
          {action && !readOnly && !actionBelow ? (
            <span className="v3-setting-action">{action}</span>
          ) : null}
        </div>
        {editor && !readOnly ? <div className="v3-setting-editor">{editor}</div> : null}
        {action && !readOnly && actionBelow ? (
          <div className="v3-setting-foot">{action}</div>
        ) : null}
        {summary?.rows.length || details.length ? (
          <Details data-size="sm" className="v3-setting-details">
            <Details.Summary>
              {summary?.rows.length ? summary.title : t('v3Setup.details')}
            </Details.Summary>
            <Details.Content>
              {summary?.rows.length ? (
                <dl className="v3-setting-dl">
                  {summary.rows.map((d) => (
                    <div key={d.label}>
                      <dt>{d.label}</dt>
                      <dd>{d.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {summary?.rows.length && details.length ? (
                <span className="v3-setting-tech-title">{t('v3Setup.details')}</span>
              ) : null}
              {details.length ? (
                <dl className="v3-setting-dl v3-setting-dl-tech">
                  {details.map((d) => (
                    <div key={d.label}>
                      <dt>{d.label}</dt>
                      <dd>{d.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {detailsLink}
            </Details.Content>
          </Details>
        ) : null}
      </div>
    </Card>
  );
};

export const SettingButton = ({
  label,
  open,
  onClick,
  controls,
}: {
  label: string;
  open?: boolean;
  onClick: () => void;
  controls?: string;
}) => {
  const t = useT();
  return (
    <Button
      variant="secondary"
      data-size="sm"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onClick}
    >
      {open ? t('v3Setup.close') : label}
    </Button>
  );
};
