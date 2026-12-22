import {
  Alert,
  Button,
  Link,
  Paragraph,
  Search,
  Table,
  Tag,
  Textarea,
} from '@digdir/designsystemet-react';
import { Fragment, useRef, useState } from 'react';
import type { DatasetDocument, ExecutionStatus, ExecutionView } from '../../api/datasets';
import { useAsync } from '../../hooks';
import type { CatItem, Version } from '../../mock/catalogue-v4';
import type { Tx } from '../techniques/text';
import { datasetTabPath, toIngestionSwitch } from '../datasets/model';
import { sentence } from '../datasets/live-model';
import { MoreMenu } from './actions';
import { useCatalogueEnv } from './env';
import { when } from './when';

const docColor = { indexed: 'success', pending: 'info', failed: 'danger' } as const;
const runColor: Record<ExecutionStatus, 'success' | 'danger' | 'info' | 'neutral'> = {
  succeeded: 'success',
  failed: 'danger',
  queued: 'info',
  running: 'info',
  waiting: 'info',
  cancelled: 'neutral',
};

/** A failed run gets a row under it; a cancelled one only when it says why, as a person's own cancel does not. */
const why = (r: ExecutionView) => r.status === 'failed' || (r.status === 'cancelled' && !!r.error);

const docName = (d: DatasetDocument) => d.title ?? d.original?.name ?? d.id;

export const DocsReal = ({ item, own, x }: { item: CatItem; own: boolean; x: Tx }) => {
  const { t } = x;
  const env = useCatalogueEnv();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const [page, reload] = useAsync(
    (signal) =>
      env.api.datasets.documents(
        env.tenant,
        item.id,
        { limit: 25, offset: 0, ...(q.trim() ? { query: q.trim() } : {}) },
        signal,
      ),
    [env.api, env.tenant, item.id, q],
  );
  const uploads = own && item.datasetSource === 'upload';
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    try {
      await run();
      reload();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  // Read again through the cache, which passes the new list to open settings.
  const listFiles = () => void env.api.datasets.uploads(env.tenant, item.id).catch(() => undefined);
  const docs = page.status === 'ready' ? page.data.documents : [];
  const total = page.status === 'ready' ? page.data.total : (item.dataset?.documents ?? 0);
  return (
    <section className="c4-card2" aria-labelledby="c4-docs-h">
      <div className="c4-card2-head">
        <h2 id="c4-docs-h">
          {t('cat4.documents')}{' '}
          <span className="c4-count">{total.toLocaleString(x.en ? 'en-GB' : 'nb-NO')}</span>
        </h2>
        {uploads ? (
          <>
            <input
              ref={file}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = '';
                if (files.length)
                  void act(async () => {
                    await env.api.datasets.upload(
                      env.tenant,
                      item.id,
                      files,
                      t('cat4.uploadReason', { count: files.length }),
                    );
                    listFiles();
                  });
              }}
            />
            <Button
              data-size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => file.current?.click()}
            >
              {t('cat4.upload')}
            </Button>
          </>
        ) : null}
      </div>
      <div className="c4-card2-body">
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            {t('cat4.actionFailed')}
          </Alert>
        ) : null}
        <Search data-size="sm" className="c4-docsearch">
          <Search.Input
            aria-label={t('cat4.searchDocs')}
            placeholder={t('cat4.searchDocs')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Search.Clear onClick={() => setQ('')} />
        </Search>
        {page.status === 'error' ? (
          <Paragraph data-size="sm">{t('cat4.docsUnavailable')}</Paragraph>
        ) : (
          <Table data-size="sm" className="c4-table" hover>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>{t('cat4.docName')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.docStatus')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.chunks')}</Table.HeaderCell>
                {uploads ? (
                  <Table.HeaderCell>
                    <span className="visually-hidden">{t('cat4.actionsCol')}</span>
                  </Table.HeaderCell>
                ) : null}
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {docs.map((d) => (
                <Table.Row key={d.id}>
                  <Table.Cell className="c4-docname">{docName(d)}</Table.Cell>
                  <Table.Cell>
                    <Tag data-size="sm" data-color={docColor[d.status]}>
                      {t(`cat4.docState_${d.status}`)}
                    </Tag>
                  </Table.Cell>
                  <Table.Cell className="c4-muted">{d.chunkCount ?? '–'}</Table.Cell>
                  {uploads ? (
                    <Table.Cell className="c4-rowact">
                      {d.original ? (
                        <MoreMenu
                          label={t('cat4.more', { name: docName(d) })}
                          items={[
                            {
                              label: t('cat4.removeDoc'),
                              danger: true,
                              onClick: () => {
                                const name = d.original?.name ?? '';
                                void act(async () => {
                                  await env.api.datasets.removeUpload(
                                    env.tenant,
                                    item.id,
                                    name,
                                    t('cat4.docRemoved', { name }),
                                  );
                                  listFiles();
                                });
                              },
                            },
                          ]}
                        />
                      ) : null}
                    </Table.Cell>
                  ) : null}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
        {page.status === 'ready' && !docs.length ? (
          <span className="c4-muted">{t('cat4.noDocsMatch')}</span>
        ) : null}
        {page.status === 'ready' && total > docs.length && !q ? (
          <span className="c4-muted">{t('cat4.docsMore', { count: total - docs.length })}</span>
        ) : null}
      </div>
    </section>
  );
};

export const RunsReal = ({ item, own, x }: { item: CatItem; own: boolean; x: Tx }) => {
  const { t } = x;
  const env = useCatalogueEnv();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [state, reload] = useAsync(
    async (signal) => {
      const pipelines = await env.api.datasets.pipelines(env.tenant, item.id, signal);
      const pipeline = pipelines[0];
      if (!pipeline) return undefined;
      const runs = await env.api.datasets.executions(env.tenant, item.id, pipeline.id, signal);
      return {
        pipeline: pipeline.id,
        runs: runs.data.slice(0, 3),
        // The API's reason a run would be refused, before a click (issue 1436).
        refusal:
          pipeline.availability?.available === false
            ? (pipeline.availability.reason ?? '')
            : undefined,
      };
    },
    // A pause saved in Katalog's settings changes the item's status, so the runs are read again.
    [env.api, env.tenant, item.id, item.status],
  );
  if (state.status !== 'ready' || !state.data) return null;
  const { pipeline, runs, refusal } = state.data;
  const running = runs.some((r) => r.status === 'queued' || r.status === 'running');
  return (
    <section className="c4-card2" aria-labelledby="c4-runs-h">
      <div className="c4-card2-head">
        <h2 id="c4-runs-h">{t('cat4.runs')}</h2>
        {own ? (
          <Button
            data-size="sm"
            variant="tertiary"
            disabled={busy || running}
            aria-disabled={refusal !== undefined || undefined}
            aria-describedby={refusal !== undefined ? 'c4-run-refusal' : undefined}
            onClick={async () => {
              if (refusal !== undefined) return;
              setBusy(true);
              setFailed(false);
              try {
                await env.api.datasets.execute(env.tenant, item.id, pipeline, t('cat4.runReason'));
                reload();
              } catch {
                setFailed(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {running || busy ? t('cat4.running') : t('cat4.runNow')}
          </Button>
        ) : null}
      </div>
      <div className="c4-card2-body">
        {own && refusal !== undefined ? (
          <Paragraph data-size="sm" id="c4-run-refusal">
            {sentence(refusal)}{' '}
            <Link href={`#${datasetTabPath(item.id, 'source', toIngestionSwitch)}`}>
              {t('cat4.turnOnInSettings')}
            </Link>
          </Paragraph>
        ) : null}
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            {t('cat4.actionFailed')}
          </Alert>
        ) : null}
        {runs.length ? (
          <Table data-size="sm" className="c4-table">
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>{t('cat4.runAt')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.docStatus')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.runTime')}</Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {runs.map((r) => (
                <Fragment key={r.id}>
                  <Table.Row className={why(r) ? 'c4-run-with-why' : undefined}>
                    <Table.Cell>{when(r.startedAt, x)}</Table.Cell>
                    <Table.Cell>
                      <Tag data-size="sm" data-color={runColor[r.status]}>
                        {t(`cat4.runState_${r.status}`)}
                      </Tag>
                    </Table.Cell>
                    <Table.Cell>
                      {r.endedAt
                        ? x.sec(
                            Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 1000),
                          )
                        : '–'}
                    </Table.Cell>
                  </Table.Row>
                  {why(r) ? (
                    <Table.Row>
                      <Table.Cell colSpan={3} className="c4-run-why">
                        {r.error ? <Paragraph data-size="sm">{sentence(r.error)}</Paragraph> : null}
                        <Paragraph data-size="sm">
                          <Link href={`#${datasetTabPath(item.id, 'ingestions')}`}>
                            {t('datasets.seeIngestions')}
                          </Link>
                        </Paragraph>
                      </Table.Cell>
                    </Table.Row>
                  ) : null}
                </Fragment>
              ))}
            </Table.Body>
          </Table>
        ) : (
          <span className="c4-muted">{t('cat4.noRuns')}</span>
        )}
        {item.dataset?.nextRunAt ? (
          <span className="c4-muted">
            {t('cat4.nextRun')}: {when(item.dataset.nextRunAt, x)}
          </span>
        ) : null}
      </div>
    </section>
  );
};

export const ModelTryReal = ({ item, x }: { item: CatItem; x: Tx }) => {
  const { t } = x;
  const env = useCatalogueEnv();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ text: string; ms: number } | 'failed'>();
  const run = async () => {
    if (!q.trim() || busy) return;
    setBusy(true);
    setOut(undefined);
    try {
      const r = await env.api.playground.run(env.tenant, {
        setup: { model: item.id, datasets: [], skills: [], blocks: [], output: 'text' },
        input: { text: q.trim() },
      });
      setOut({ text: r.text ?? '', ms: r.timeMs });
    } catch {
      setOut('failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="c4-card2" aria-labelledby="c4-try-h">
      <div className="c4-card2-head">
        <h2 id="c4-try-h">{t('cat4.tryModel')}</h2>
        <Link href={`#/playground?item=${encodeURIComponent(item.key)}`}>
          {t('cat4.openBench')}
        </Link>
      </div>
      <div className="c4-card2-body">
        <div className="c4-trybox">
          <Textarea
            rows={2}
            aria-label={t('cat4.tryModel')}
            placeholder={t('cat4.tryPlaceholder')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void run();
            }}
          />
          <Button data-size="sm" onClick={() => void run()} disabled={!q.trim() || busy}>
            {t('cat4.send')}
          </Button>
        </div>
        {out === 'failed' ? (
          <Alert data-color="danger" data-size="sm">
            {t('cat4.actionFailed')}
          </Alert>
        ) : out ? (
          <div className="c4-tryout" aria-live="polite">
            <Paragraph data-size="sm">{out.text}</Paragraph>
            <span className="c4-muted">{x.sec(Math.round(out.ms / 100) / 10)}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
};

export const useRealVersions = (item: CatItem): Version[] | undefined => {
  const env = useCatalogueEnv();
  const ref = item.ref;
  const [state] = useAsync(
    async (signal) =>
      ref && !env.proto ? env.api.buildingBlocks.versions(env.tenant, ref, signal) : [],
    [env.api, env.tenant, ref?.kind, ref?.id, env.proto],
  );
  if (env.proto) return item.versions;
  if (state.status !== 'ready') return undefined;
  return [...state.data]
    .filter((v) => v.source === 'tenant' || v.source === 'publisher')
    .map((v, i) => ({
      version: Number.parseInt(v.version, 10) || i + 1,
      at: v.at ?? '',
      by: v.by ?? '',
      reason: v.reason ?? '',
    }));
};
