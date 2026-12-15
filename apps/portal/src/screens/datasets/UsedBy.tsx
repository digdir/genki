import {
  Alert,
  Button,
  Field,
  Heading,
  Label,
  Select,
  Paragraph,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import type { ApiClient } from '../../api';
import type { DatasetReader } from '../../api/datasets';
import { navigate, useAsync } from '../../hooks';
import { runLogRights, useRights } from '../../Shell';
import { useState } from 'react';
import { ErrorState } from '../../states';
import { serviceSourcesPath } from './model';
import { useT, type Format, type PlainKey, type T } from '../../i18n';
import type { ServiceSummaryView, TaskRow } from '../../types';

interface ServiceFacts {
  summary?: ServiceSummaryView;
  last?: TaskRow;
}

const lifecycleText: Record<ServiceSummaryView['lifecycle'], PlainKey> = {
  active: 'serviceList.statusLive',
  paused: 'serviceList.statusPaused',
  archived: 'serviceList.statusArchived',
};

const lifecycleColor = { active: 'success', paused: 'warning', archived: 'neutral' } as const;

const addedText = (t: T, f: Format, reader: DatasetReader) => {
  if (!reader.addedAt) return t('datasets.notAvailable');
  const who = reader.addedByName ?? reader.addedBy;
  return who
    ? t('datasets.addedOnBy', { when: f.date(reader.addedAt), who })
    : f.date(reader.addedAt);
};

const logHref = (service: string) => `#/log?service=${encodeURIComponent(service)}`;

const UseInService = ({
  api,
  tenant,
  dataset,
  label,
  using,
}: {
  api: ApiClient;
  tenant: string;
  dataset: string;
  label: PlainKey;
  using: string[];
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState('');
  const [list] = useAsync(
    async (signal) =>
      open
        ? (await api.services(tenant, signal)).data.filter(
            (s) => s.lifecycle !== 'archived' && !using.includes(s.id),
          )
        : [],
    [api, tenant, open, using.join(',')],
  );
  if (!open)
    return (
      <Button
        variant="secondary"
        data-size="sm"
        className="align-start"
        onClick={() => setOpen(true)}
      >
        {t(label)}
      </Button>
    );
  if (list.status === 'loading') return <p className="meta">{t('datasets.loadingServices')}</p>;
  if (list.status === 'error') return <ErrorState error={list.error} headingLevel={3} />;
  if (list.data.length === 0)
    return (
      <p className="meta">
        {t('datasets.noServicesYet')} <a href="#/services/new">{t('datasets.newService')}</a>
      </p>
    );
  const chosen = picked || list.data[0]?.id || '';
  return (
    <Field>
      <Label htmlFor="use-in-service">{t('datasets.pickService')}</Label>
      <div className="row-wrap">
        <Select id="use-in-service" value={chosen} onChange={(e) => setPicked(e.target.value)}>
          {list.data.map((s) => (
            <Select.Option key={s.id} value={s.id}>
              {s.name}
            </Select.Option>
          ))}
        </Select>
        <Button
          variant="primary"
          data-size="sm"
          onClick={() => chosen && navigate(serviceSourcesPath(chosen, dataset))}
        >
          {t('datasets.addToService')}
        </Button>
      </div>
    </Field>
  );
};

export const UsedBy = ({
  api,
  tenant,
  dataset,
  readers,
  documents,
}: {
  api: ApiClient;
  tenant: string;
  dataset: string;
  readers: DatasetReader[];
  documents: string;
}) => {
  const t = useT();
  const f = useFormat();
  const rights = useRights();
  const canUse = rights.has('manage-services');
  const readsRunLog = rights.hasAny(runLogRights);
  const services = readers.filter((r) => r.kind === 'service' && r.tenant === tenant);
  const others = readers.filter((r) => !(r.kind === 'service' && r.tenant === tenant));
  const ids = services.map((s) => s.id);
  const [facts, retry] = useAsync(
    async (signal): Promise<Map<string, ServiceFacts>> => {
      if (ids.length === 0) return new Map();
      const [listed, lasts] = await Promise.all([
        api.services(tenant, signal),
        readsRunLog
          ? Promise.all(ids.map((id) => api.tasks(tenant, { service: id, limit: 1 }, signal)))
          : [],
      ]);
      return new Map(
        ids.map((id, i): [string, ServiceFacts] => {
          const summary = listed.data.find((s) => s.id === id);
          const last = lasts[i]?.data[0];
          return [id, { ...(summary ? { summary } : {}), ...(last ? { last } : {}) }];
        }),
      );
    },
    [api, tenant, ids.join(','), readsRunLog],
  );

  if (readers.length === 0)
    return (
      <section className="stack-sm" aria-labelledby="used-by-h">
        <Heading level={2} data-size="xs" id="used-by-h">
          {t('datasets.usedByNoneTitle')}
        </Heading>
        <Paragraph data-size="sm">{t('datasets.usedByNoneText', { documents })}</Paragraph>
        {canUse ? (
          <UseInService
            api={api}
            tenant={tenant}
            dataset={dataset}
            label="datasets.useInService"
            using={[]}
          />
        ) : null}
      </section>
    );

  const known = facts.status === 'ready' ? facts.data : undefined;
  return (
    <section className="stack-sm" aria-labelledby="used-by-h">
      <div className="row-wrap used-by-head">
        <Heading level={2} data-size="xs" id="used-by-h">
          {t('datasets.usedByCount', { count: readers.length })}
        </Heading>
      </div>
      {canUse ? (
        <UseInService
          api={api}
          tenant={tenant}
          dataset={dataset}
          label="datasets.useInAnotherService"
          using={ids}
        />
      ) : null}
      <Paragraph data-size="sm">{t('datasets.usedByIntro')}</Paragraph>
      {facts.status === 'error' ? (
        <Alert data-color="warning" data-size="sm" role="alert">
          <Heading level={3} data-size="2xs">
            {t('datasets.usedByFactsFailed')}
          </Heading>
          <Paragraph data-size="sm">{t('datasets.usedByFactsFailedText')}</Paragraph>
          <Button variant="secondary" data-size="sm" onClick={retry}>
            {t('common.tryAgain')}
          </Button>
        </Alert>
      ) : null}
      <div className="table-scroll" role="region" aria-label={t('datasets.tabUsedBy')} tabIndex={0}>
        <Table aria-label={t('datasets.tabUsedBy')}>
          <TableHead>
            <TableRow>
              <TableHeaderCell scope="col">{t('datasets.columnService')}</TableHeaderCell>
              <TableHeaderCell scope="col">{t('datasets.columnStatus')}</TableHeaderCell>
              <TableHeaderCell scope="col">{t('datasets.columnLastRun')}</TableHeaderCell>
              <TableHeaderCell scope="col" className="numeric right">
                {t('datasets.columnRunsWeek')}
              </TableHeaderCell>
              <TableHeaderCell scope="col">{t('datasets.columnAdded')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {services.map((s) => {
              const fact = known?.get(s.id);
              const empty = facts.status === 'loading' ? '…' : t('datasets.notAvailable');
              return (
                <TableRow key={s.id}>
                  <TableCell>
                    <a href={`#/services/${encodeURIComponent(s.id)}`}>{s.name}</a>
                  </TableCell>
                  <TableCell>
                    {fact?.summary ? (
                      <Tag data-size="sm" data-color={lifecycleColor[fact.summary.lifecycle]}>
                        {t(lifecycleText[fact.summary.lifecycle])}
                      </Tag>
                    ) : (
                      empty
                    )}
                  </TableCell>
                  <TableCell>
                    {fact?.last
                      ? f.dateTime(fact.last.createdAt)
                      : known
                        ? t('datasets.noRunsYet')
                        : empty}
                  </TableCell>
                  <TableCell className="numeric right">
                    {fact?.summary ? f.number(fact.summary.runsThisWeek) : empty}
                  </TableCell>
                  <TableCell>{addedText(t, f, s)}</TableCell>
                </TableRow>
              );
            })}
            {others.map((r) => (
              <TableRow key={`${r.kind}:${r.tenant}/${r.id}`}>
                <TableCell>
                  {r.kind === 'service'
                    ? r.name
                    : t('datasets.readerAdoption', { tenant: r.tenant })}
                </TableCell>
                <TableCell>{t('datasets.notAvailable')}</TableCell>
                <TableCell>{t('datasets.notAvailable')}</TableCell>
                <TableCell className="numeric right">{t('datasets.notAvailable')}</TableCell>
                <TableCell>{addedText(t, f, r)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {services.length > 0 ? (
        <Paragraph data-size="sm">
          {t('datasets.seeRunsAsk')}{' '}
          {services.length === 1 ? (
            <a href={logHref(services[0]?.id ?? '')}>{t('datasets.seeRunsInLog')}</a>
          ) : (
            services.map((s, i) => (
              <span key={s.id}>
                {i > 0 ? ', ' : ''}
                <a href={logHref(s.id)}>{t('datasets.seeRunsFor', { name: s.name })}</a>
              </span>
            ))
          )}
        </Paragraph>
      ) : null}
    </section>
  );
};
