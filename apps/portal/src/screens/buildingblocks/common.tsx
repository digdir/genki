import { CodeIcon } from '@navikt/aksel-icons';
import { Alert, Button, Paragraph } from '@digdir/designsystemet-react';
import { intlLocale } from '@genai/i18n';
import { useState } from 'react';
import type {
  BlockKind,
  BlockUser,
  CatalogItem,
  LoggedChange,
  Permission,
  SinkJudgeInfo,
} from '../../api/building-blocks';
import { ApiCallPanel, type ApiCallPreview } from '../../components/ApiCall';
import { httpStatusOf } from '../../format';
import { ChangeLogged } from '../../components/ChangeLogged';
import { Icon } from '../../components/Icon';
import { permissionLabels } from '../../data/building-blocks';
import { useT, type Format, type T } from '../../i18n';
import { rightLabel, useRights } from '../../Shell';
import type { PortalRight } from '../../types';

/** Why a Langfuse judge cannot be taken in use, in the reader's language. */
export const judgeRefusalText = (t: T, refused: NonNullable<SinkJudgeInfo['refused']>) => {
  switch (refused.reason) {
    case 'unreadable':
      return t('blocks.judgesUnreadable', {
        connection: refused.connection ?? '',
        status: httpStatusOf(refused.message),
      });
    case 'several-evaluators':
      return t('blocks.judgeRefusedSeveral');
    case 'paused':
      return t('blocks.judgeRefusedPaused');
    case 'same-name':
      return t('blocks.judgeRefusedSameName');
    case 'not-a-model':
      return t('blocks.judgeRefusedNotAModel');
    case 'default-model':
      return t('blocks.judgeRefusedDefaultModel');
    case 'sampled':
      return t('blocks.judgeRefusedSampled');
    case 'filtered':
      return t('blocks.judgeRefusedFiltered', { field: refused.field ?? '' });
    case 'unread-path':
      return t('blocks.judgeRefusedPath', { field: refused.field ?? '' });
    case 'no-content':
      return t('blocks.judgeRefusedNoContent', { connection: refused.connection ?? '' });
    default:
      return t('blocks.judgeRefusedField', { field: refused.field ?? '' });
  }
};

/** A judge's facts: what it runs on, which version, what it answers and what it reads. */
export const judgeFacts = (t: T, judge: SinkJudgeInfo) =>
  // A connection whose judges could not be read is no judge: it has no facts to show.
  judge.refused?.reason === 'unreadable' ? [] : judgeFactsOf(t, judge);

const judgeFactsOf = (t: T, judge: SinkJudgeInfo) => [
  { label: t('blocks.judgeModel'), value: judge.model ?? t('blocks.judgeDefaultModel') },
  { label: t('blocks.judgeVersion'), value: judge.version },
  {
    label: t('blocks.judgeDataType'),
    value:
      judge.dataType === 'BOOLEAN'
        ? t('blocks.judgeBoolean')
        : judge.dataType === 'NUMERIC'
          ? t('blocks.judgeNumeric')
          : t('blocks.judgeCategorical'),
  },
  {
    label: t('blocks.judgeFields'),
    value: judge.fields
      .map(
        (f) =>
          `${f.variable} ← ${f.source}${f.jsonPath && f.jsonPath !== '$' ? ` ${f.jsonPath}` : ''}`,
      )
      .join(', '),
  },
];

export type Settled<T> = { ok: true; data: T } | { ok: false; error: unknown };

export const settled = <T,>(promise: Promise<T>): Promise<Settled<T>> =>
  promise.then(
    (data) => ({ ok: true, data }),
    (error: unknown) => ({ ok: false, error }),
  );

type FlashLink = { link?: { href: string; label: string } };

export type Flash =
  | ({ kind: 'logged'; text: string; change: LoggedChange } & FlashLink)
  | ({ kind: 'plain'; text: string } & FlashLink);

const FlashText = ({ flash }: { flash: Flash }) => (
  <>
    {flash.text}
    {flash.link ? (
      <>
        {' '}
        <a href={flash.link.href}>{flash.link.label}</a>
      </>
    ) : null}
  </>
);

export const FlashMessage = ({ flash }: { flash: Flash | null }) => (
  <div aria-live="polite">
    {flash?.kind === 'logged' ? (
      <ChangeLogged by={flash.change.by} at={flash.change.at} reason={flash.change.reason}>
        <FlashText flash={flash} />
      </ChangeLogged>
    ) : flash ? (
      <Alert data-color="success" data-size="sm">
        <Paragraph data-size="sm">
          <FlashText flash={flash} />
        </Paragraph>
      </Alert>
    ) : null}
  </div>
);

export const rightFor = (kind: BlockKind): PortalRight =>
  kind === 'dataset' || kind === 'search_engine' ? 'manage-datasets' : 'manage-services';

export const useBlockRights = () => {
  const { has } = useRights();
  return {
    canChange: (kind: BlockKind) => has(rightFor(kind)),
    canRegister: has('register-building-blocks'),
    readOnly: !has('manage-services') && !has('manage-datasets'),
  };
};

export const rightLabelFor = (t: T, kind: BlockKind) => rightLabel(t, rightFor(kind));

export const ReadOnlyAlert = ({ right }: { right?: string }) => {
  const t = useT();
  return (
    <Alert data-color="info">
      <Paragraph>
        {right
          ? t('blocks.readOnlyOne', { right })
          : t('blocks.readOnlyMany', {
              services: rightLabel(t, 'manage-services'),
              datasets: rightLabel(t, 'manage-datasets'),
            })}
      </Paragraph>
    </Alert>
  );
};

export const ApiCallButton = ({ call }: { call: () => ApiCallPreview }) => {
  const t = useT();
  const [open, setOpen] = useState<ApiCallPreview | null>(null);
  return (
    <>
      <Button variant="tertiary" data-size="sm" onClick={() => setOpen(call())}>
        <Icon icon={CodeIcon} size={18} />
        {t('common.apiCall')}
      </Button>
      {open ? <ApiCallPanel call={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
};

export const PermissionList = ({ permissions }: { permissions: Permission[] }) => {
  const t = useT();
  return (
    <dl className="kv bb-kv">
      {permissions.map((p) => (
        <div key={p.type} className="bb-kv-row">
          <dt>{t(permissionLabels[p.type])}</dt>
          <dd>
            {p.value}
            {p.note ? <span className="bb-note">{p.note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
};

export const shortDate = (f: Format, iso?: string) => {
  if (!iso) return '';
  const date = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(intlLocale(f.locale), {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  })
    .format(date)
    .replace(/\.$/, '');
};

export const serviceName = (services: BlockUser[], id: string) =>
  services.find((s) => s.id === id)?.name ?? id;

export const usedText = (t: T, item: CatalogItem) =>
  item.usedBy.length ? t('blocks.usedBy', { count: item.usedBy.length }) : t('blocks.usedByNone');

export const versionText = (t: T, item: CatalogItem) =>
  item.kind !== 'dataset' || /^\d+$/.test(item.version)
    ? item.version === '0'
      ? t('blocks.notVersioned')
      : t('blocks.versionLower', { version: item.version })
    : item.version.charAt(0).toLowerCase() + item.version.slice(1);

export const approverName = (t: T, approver?: string) =>
  !approver || approver === 'digdir' ? t('common.approverDigdir') : approver;
