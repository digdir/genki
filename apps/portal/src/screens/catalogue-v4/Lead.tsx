import {
  Button,
  Link,
  Paragraph,
  Search,
  Switch,
  Table,
  Tag,
  Textarea,
} from '@digdir/designsystemet-react';
import { useRef, useState } from 'react';
import { saveEdit, type CatItem } from '../../mock/catalogue-v4';
import {
  docStatusOf,
  opInfo,
  runsOf,
  sampleAnswer,
  type DocStatus,
} from '../../mock/catalogue-v4-fakes';
import type { Tx } from '../techniques/text';
import { MoreMenu } from './actions';
import { applyFields, opsOf, snapshotOf } from './fields';

import { when } from './when';

const statusColor = { read: 'success', waiting: 'info', failed: 'danger' } as const;

export const DocsArea = ({ item, own, x }: { item: CatItem; own: boolean; x: Tx }) => {
  const { t } = x;
  const [q, setQ] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const file = useRef<HTMLInputElement>(null);
  const docs = [...added, ...(item.docs ?? [])];
  const total = Math.max(item.dataset?.documents ?? 0, docs.length);
  const shown = docs.filter((n) => n.toLowerCase().includes(q.trim().toLowerCase()));
  const runs = runsOf(item);
  const lastAt = runs[0]?.at ?? '';
  const remove = (name: string) =>
    saveEdit(
      item,
      { ...snapshotOf(item), docs: (item.docs ?? []).filter((n) => n !== name) },
      t('cat4.docRemoved', { name }),
    );
  return (
    <>
      <section className="c4-card2" aria-labelledby="c4-docs-h">
        <div className="c4-card2-head">
          <h2 id="c4-docs-h">
            {t('cat4.documents')}{' '}
            <span className="c4-count">{total.toLocaleString(x.en ? 'en-GB' : 'nb-NO')}</span>
          </h2>
          {own ? (
            <>
              <input
                ref={file}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const names = [...(e.target.files ?? [])].map((f) => f.name);
                  setAdded((v) => [...names, ...v]);
                  e.target.value = '';
                }}
              />
              <Button data-size="sm" variant="secondary" onClick={() => file.current?.click()}>
                {t('cat4.upload')}
              </Button>
            </>
          ) : null}
        </div>
        <div className="c4-card2-body">
          <Search data-size="sm" className="c4-docsearch">
            <Search.Input
              aria-label={t('cat4.searchDocs')}
              placeholder={t('cat4.searchDocs')}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <Search.Clear onClick={() => setQ('')} />
          </Search>
          <Table data-size="sm" className="c4-table" hover>
            <Table.Head>
              <Table.Row>
                <Table.HeaderCell>{t('cat4.docName')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.docStatus')}</Table.HeaderCell>
                <Table.HeaderCell>{t('cat4.lastRead')}</Table.HeaderCell>
                <Table.HeaderCell>
                  <span className="visually-hidden">{t('cat4.actionsCol')}</span>
                </Table.HeaderCell>
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {shown.map((n) => {
                const isNew = added.includes(n);
                const st: DocStatus =
                  isNew || reading[n] ? 'waiting' : docStatusOf((item.docs ?? []).indexOf(n));
                return (
                  <Table.Row key={n}>
                    <Table.Cell className="c4-docname">{n}</Table.Cell>
                    <Table.Cell>
                      <Tag data-size="sm" data-color={statusColor[st]}>
                        {t(`cat4.doc_${st}`)}
                      </Tag>
                    </Table.Cell>
                    <Table.Cell className="c4-muted">
                      {st === 'read' ? when(lastAt, x) : '–'}
                    </Table.Cell>
                    <Table.Cell className="c4-rowact">
                      {own ? (
                        <MoreMenu
                          label={t('cat4.more', { name: n })}
                          items={[
                            {
                              label: t('cat4.readAgain'),
                              onClick: () => setReading((v) => ({ ...v, [n]: true })),
                            },
                            ...(isNew
                              ? []
                              : [
                                  {
                                    label: t('cat4.removeDoc'),
                                    onClick: () => remove(n),
                                    danger: true,
                                  },
                                ]),
                          ]}
                        />
                      ) : null}
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
          {shown.length ? null : <span className="c4-muted">{t('cat4.noDocsMatch')}</span>}
          {total > docs.length && !q ? (
            <span className="c4-muted">{t('cat4.docsMore', { count: total - docs.length })}</span>
          ) : null}
        </div>
      </section>
    </>
  );
};

export const RunsProto = ({ item, own, x }: { item: CatItem; own: boolean; x: Tx }) => {
  const { t } = x;
  const [running, setRunning] = useState(false);
  const runs = runsOf(item);
  return (
    <section className="c4-card2" aria-labelledby="c4-runs-h">
      <div className="c4-card2-head">
        <h2 id="c4-runs-h">{t('cat4.runs')}</h2>
        {own ? (
          <Button
            data-size="sm"
            variant="tertiary"
            disabled={running}
            onClick={() => {
              setRunning(true);
              window.setTimeout(() => setRunning(false), 1500);
            }}
          >
            {running ? t('cat4.running') : t('cat4.runNow')}
          </Button>
        ) : null}
      </div>
      <div className="c4-card2-body">
        <Table data-size="sm" className="c4-table">
          <Table.Head>
            <Table.Row>
              <Table.HeaderCell>{t('cat4.runAt')}</Table.HeaderCell>
              <Table.HeaderCell>{t('cat4.docStatus')}</Table.HeaderCell>
              <Table.HeaderCell>{t('cat4.runDocs')}</Table.HeaderCell>
              <Table.HeaderCell>{t('cat4.runTime')}</Table.HeaderCell>
            </Table.Row>
          </Table.Head>
          <Table.Body>
            {runs.map((r) => (
              <Table.Row key={r.at}>
                <Table.Cell>{when(r.at, x)}</Table.Cell>
                <Table.Cell>
                  <Tag data-size="sm" data-color={r.ok ? 'success' : 'danger'}>
                    {t(r.ok ? 'cat4.runOk' : 'cat4.runFailed')}
                  </Tag>
                </Table.Cell>
                <Table.Cell>{r.docs}</Table.Cell>
                <Table.Cell>{x.sec(r.secs)}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
        {item.dataset?.nextRunAt ? (
          <span className="c4-muted">
            {t('cat4.nextRun')}: {when(item.dataset.nextRunAt, x)}
          </span>
        ) : null}
      </div>
    </section>
  );
};

export const OpsTable = ({ item, own, x }: { item: CatItem; own: boolean; x: Tx }) => {
  const { t, d } = x;
  const offRaw = item.settings.find((s) => s.key === 'opsOff')?.value ?? '';
  const off = new Set(
    offRaw
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  );
  const toggle = (op: string, on: boolean) => {
    const next = new Set(off);
    if (on) next.delete(op);
    else next.add(op);
    saveEdit(
      item,
      {
        ...snapshotOf(item),
        settings: applyFields(item, [
          { key: 'opsOff', label: 'Slått av', type: 'text', value: [...next].join(', ') },
        ]),
      },
      t(on ? 'cat4.opOnReason' : 'cat4.opOffReason', { op }),
    );
  };
  return (
    <section className="c4-card2" aria-labelledby="c4-ops-h">
      <div className="c4-card2-head">
        <h2 id="c4-ops-h">{t('cat4.operations')}</h2>
      </div>
      <div className="c4-card2-body">
        <Table data-size="sm" className="c4-table">
          <Table.Head>
            <Table.Row>
              <Table.HeaderCell>{t('cat4.operation')}</Table.HeaderCell>
              <Table.HeaderCell>{t('cat4.opDoes')}</Table.HeaderCell>
              <Table.HeaderCell>{t('cat4.opOn')}</Table.HeaderCell>
            </Table.Row>
          </Table.Head>
          <Table.Body>
            {opsOf(item).map((op) => {
              const info = opInfo[op] ?? { method: 'POST', line: '' };
              return (
                <Table.Row key={op}>
                  <Table.Cell>
                    <span className="c4-op">
                      <span className="c4-method">{info.method}</span>
                      <code>{op}</code>
                    </span>
                  </Table.Cell>
                  <Table.Cell className="c4-muted">{d(info.line)}</Table.Cell>
                  <Table.Cell>
                    <Switch
                      data-size="sm"
                      aria-label={t('cat4.opToggle', { op })}
                      checked={!off.has(op)}
                      disabled={!own}
                      onChange={(e) => toggle(op, e.target.checked)}
                    />
                  </Table.Cell>
                </Table.Row>
              );
            })}
          </Table.Body>
        </Table>
      </div>
    </section>
  );
};

export const ModelTry = ({ item, x }: { item: CatItem; x: Tx }) => {
  const { t, d } = x;
  const [q, setQ] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);
  const [ms, setMs] = useState(0);
  const run = () => {
    if (!q.trim() || busy) return;
    const words = d(sampleAnswer).split(' ');
    const start = performance.now();
    setOut('');
    setBusy(true);
    let n = 0;
    const tick = window.setInterval(() => {
      n += 3;
      setOut(words.slice(0, n).join(' '));
      if (n >= words.length) {
        window.clearInterval(tick);
        setBusy(false);
        setMs(performance.now() - start + 380);
      }
    }, 45);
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
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) run();
            }}
          />
          <Button data-size="sm" onClick={run} disabled={!q.trim() || busy}>
            {t('cat4.send')}
          </Button>
        </div>
        {out ? (
          <div className="c4-tryout" aria-live="polite">
            <Paragraph data-size="sm">{out}</Paragraph>
            {busy ? null : <span className="c4-muted">{x.sec(Math.round(ms / 100) / 10)}</span>}
          </div>
        ) : null}
      </div>
    </section>
  );
};
