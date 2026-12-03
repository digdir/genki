import { Heading, Link, Skeleton, Table, Tag } from '@digdir/designsystemet-react';
import type { ReactNode } from 'react';
import type { ApiClient } from '../../api';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import { rightLabel } from '../../Shell';
import type { TaskRow, VersionSummary } from '../../types';
import { runShare } from './overview-model';
import './overview.css';

export type Tone = 'danger' | 'warning' | 'success' | 'neutral';

export const barDays = 14;

const settled = <T,>(r: PromiseSettledResult<T>) =>
  r.status === 'fulfilled' ? r.value : undefined;

export const Bars = ({ values, tone }: { values: number[] | undefined; tone: Tone | 'accent' }) => {
  if (!values)
    return (
      <span className="ov-bars ov-bars-flat" aria-hidden="true">
        {Array.from({ length: barDays }, (_, i) => (
          <span key={i} />
        ))}
      </span>
    );
  const max = Math.max(...values, 0) || 1;
  return (
    <span className={`ov-bars ov-bars-${tone}`} aria-hidden="true">
      {values.map((v, i) => (
        <span key={i} style={{ height: `${Math.max(4, Math.round((v / max) * 100))}%` }} />
      ))}
    </span>
  );
};

export const SideCard = ({
  id,
  title,
  action,
  loading,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  loading: boolean;
  children: ReactNode;
}) => (
  <section aria-labelledby={id} aria-busy={loading || undefined} className="ov-card">
    <div className="ov-card-head">
      <Heading level={2} data-size="2xs" id={id}>
        {title}
      </Heading>
      {action}
    </div>
    {loading ? (
      <div className="stack-sm">
        <Skeleton variant="text" width="80%" />
        <Skeleton variant="text" width="65%" />
        <Skeleton variant="text" width="72%" />
      </div>
    ) : (
      children
    )}
  </section>
);

export const useWhoUses = (api: ApiClient, tenant: string, id: string, from: string | undefined) =>
  useAsync(
    async (signal) => {
      const [shared, access, listed] = await Promise.allSettled([
        api.serviceTabs.sharedWith(tenant, id, signal),
        api.accessPeople.services(tenant, signal),
        api.listServiceKeys(tenant, id, signal),
      ]);
      const sharedWith = settled(shared);
      const keys = settled(listed)?.filter((k) => !k.revokedAt);
      const count = async (by: { actor?: string; frontend?: string } = {}) =>
        (
          await api.serviceTabs.taskPage(
            tenant,
            { service: id, from, ...by, limit: 1, offset: 0 },
            signal,
          )
        ).total;
      const keyIds = keys?.map((k) => k.id) ?? [];
      const browserIds =
        sharedWith?.frontends.filter((fe) => fe.kind !== 'server').map((fe) => fe.id) ?? [];
      const counted = await Promise.allSettled([
        count(),
        ...keyIds.map((k) => count({ actor: `api-key:${k}` })),
        ...browserIds.map((fe) => count({ frontend: fe })),
      ]);
      const total = settled(counted[0] as PromiseSettledResult<number>);
      const byKey = new Map(
        keyIds.map((k, i) => [k, settled(counted[i + 1] as PromiseSettledResult<number>)]),
      );
      const byFrontend = new Map(
        browserIds.map((fe, i) => [
          fe,
          settled(counted[i + 1 + keyIds.length] as PromiseSettledResult<number>),
        ]),
      );
      return {
        shared: sharedWith,
        keys,
        total,
        byKey,
        byFrontend,
        selected: settled(access)?.find((s) => s.id === id && s.mode === 'selected'),
      };
    },
    [api, tenant, id, from],
  )[0];

export type WhoUses = ReturnType<typeof useWhoUses>;

export const WhoUsesList = ({
  who,
  org,
  channelsHref,
  accessHref,
  shareOfKey = 'serviceHealth.frontendShareOfRuns',
  shareRequest,
}: {
  who: WhoUses;
  org: string;
  channelsHref: string;
  accessHref: string;
  shareOfKey?: 'serviceHealth.frontendShareOfRuns' | 'v3Overview.frontendShareOfAnswers';
  shareRequest?: ReactNode;
}) => {
  const { t, f } = usePortalFormat();
  const data = who.status === 'ready' ? who.data : undefined;
  const shared = data?.shared;
  const serviceKeys = data?.keys;
  const total = data?.total;
  const ownKeys = serviceKeys?.filter((k) => !k.client) ?? [];
  const keyRuns = (keyId: string) => data?.byKey.get(keyId);
  const frontendShare = (frontendId: string, kind: string) => {
    if (kind !== 'server') {
      const runs = data?.byFrontend.get(frontendId);
      return runs === undefined ? undefined : runShare(runs, total);
    }
    const bound = serviceKeys?.filter((k) => k.client === frontendId) ?? [];
    if (!bound.length) return undefined;
    const counts = bound.map((k) => keyRuns(k.id));
    if (counts.some((c) => c === undefined)) return undefined;
    return runShare(
      counts.reduce((sum: number, c) => sum + (c ?? 0), 0),
      total,
    );
  };
  const keyLine = (k: { id: string; name: string }) => {
    const runs = keyRuns(k.id);
    if (runs === 0) return t('serviceHealth.keyUnused', { name: k.name });
    const share = runShare(runs, total);
    return share === undefined
      ? k.name
      : t('serviceHealth.keyShare', { name: k.name, share: f.percent(share, 0) });
  };
  const sharedText =
    !shared || (Array.isArray(shared.tenants) && shared.tenants.length === 0)
      ? t('serviceHealth.notShared')
      : shared.tenants === '*'
        ? t('serviceHealth.sharedAll')
        : t('serviceHealth.sharedWith', { count: shared.tenants.length });
  return (
    <ul className="plain-list ov-who">
      {shared?.frontends.length ? (
        shared.frontends.map((fe, i) => {
          const share = frontendShare(fe.id, fe.kind);
          return (
            <li key={fe.id}>
              <span className="stack-xs">
                <strong>{fe.name ?? fe.id}</strong>
                <span className="meta">
                  {share === undefined
                    ? t('serviceHealth.frontend')
                    : t(i === 0 ? shareOfKey : 'serviceHealth.frontendShare', {
                        share: f.percent(share, 0),
                      })}
                </span>
              </span>
              <Link href={channelsHref}>{t('serviceHealth.open')}</Link>
            </li>
          );
        })
      ) : shared ? (
        <li>
          <span className="stack-xs">
            <strong>{t('serviceHealth.noFrontends')}</strong>
            <span className="meta">{t('serviceHealth.noFrontendsText')}</span>
          </span>
          <Link href={channelsHref}>{t('serviceHealth.add')}</Link>
        </li>
      ) : null}
      {serviceKeys ? (
        <li>
          <span className="stack-xs">
            <strong>
              {ownKeys.length
                ? t('serviceHealth.keys', { count: ownKeys.length })
                : t('serviceHealth.noKeys')}
            </strong>
            <span className="meta">
              {ownKeys.length ? ownKeys.map(keyLine).join(', ') : t('serviceHealth.noKeysText')}
            </span>
          </span>
          <Link href={channelsHref}>
            {ownKeys.length ? t('serviceHealth.keysLink') : t('serviceHealth.makeKey')}
          </Link>
        </li>
      ) : (
        <li className="meta">{t('serviceOverview.notAvailable')}</li>
      )}
      <li>
        <span className="stack-xs">
          <strong>
            {data?.selected
              ? t('serviceOverview.selectedOnly', { count: data.selected.members.length })
              : t('serviceHealth.everyone', { org })}
          </strong>
          <span className="meta">
            {t('serviceHealth.accessText', {
              right: rightLabel(t, 'use-services'),
              shared: sharedText,
            })}
          </span>
          {shareRequest}
        </span>
        <Link href={accessHref}>{t('serviceHealth.access')}</Link>
      </li>
    </ul>
  );
};

export const RecentRunsTable = ({
  runs,
  labelledBy,
  when,
  from,
  question,
}: {
  runs: TaskRow[];
  labelledBy: string;
  when: (iso: string) => string;
  from: (run: TaskRow) => string;
  question: (run: TaskRow) => ReactNode;
}) => {
  const { t, f, status } = usePortalFormat();
  const seconds = (ms: number) =>
    t('common.seconds', { value: f.number(ms / 1000, { maximumFractionDigits: 1 }) });
  return (
    <div tabIndex={0} role="region" aria-labelledby={labelledBy} className="scroll-x">
      <Table data-size="sm" className="ov-run-table">
        <Table.Head>
          <Table.Row>
            <Table.HeaderCell scope="col">{t('serviceOverview.colTime')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('serviceOverview.colQuestion')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('serviceHealth.colChannel')}</Table.HeaderCell>
            <Table.HeaderCell scope="col">{t('serviceOverview.colStatus')}</Table.HeaderCell>
            <Table.HeaderCell scope="col" className="right">
              {t('serviceOverview.colDuration')}
            </Table.HeaderCell>
          </Table.Row>
        </Table.Head>
        <Table.Body>
          {runs.map((r) => {
            const s = status(r.status);
            return (
              <Table.Row key={r.id}>
                <Table.Cell className="numeric">{when(r.createdAt)}</Table.Cell>
                <Table.Cell>{question(r)}</Table.Cell>
                <Table.Cell className="meta">{from(r)}</Table.Cell>
                <Table.Cell>
                  <Tag data-size="sm" data-color={s.color}>
                    {s.text}
                  </Tag>
                </Table.Cell>
                <Table.Cell className="right numeric">
                  {r.endedAt ? seconds(Date.parse(r.endedAt) - Date.parse(r.createdAt)) : '–'}
                </Table.Cell>
              </Table.Row>
            );
          })}
        </Table.Body>
      </Table>
    </div>
  );
};

export const PublishedEntries = ({
  versions,
  when,
  entryKey = 'serviceHealth.versionEntry',
}: {
  versions: VersionSummary[];
  when: (iso: string) => string;
  entryKey?: 'serviceHealth.versionEntry' | 'v3Overview.versionEntry';
}) => {
  const { t, actor } = usePortalFormat();
  return (
    <>
      {versions.map((v, i) => (
        <li key={v.version} data-kind={i === 0 ? 'live' : 'earlier'}>
          <strong>{t(entryKey, { version: v.version })}</strong>
          <span className="meta">
            {v.reason
              ? t('serviceHealth.versionMetaReason', {
                  when: when(v.publishedAt),
                  who: actor(v.publishedBy, v.publishedByName),
                  reason: v.reason,
                })
              : t('serviceHealth.versionMeta', {
                  when: when(v.publishedAt),
                  who: actor(v.publishedBy, v.publishedByName),
                })}
          </span>
        </li>
      ))}
    </>
  );
};
