import {
  Alert,
  Button,
  Dialog,
  Dropdown,
  Heading,
  Popover,
  Search,
  Tag,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { ChatIcon, ChevronDownIcon, SparklesIcon } from '@navikt/aksel-icons';
import { Fragment, useState, type ReactNode } from 'react';
import { AnswerFigures } from '../../components/AnswerFigures';
import { CopyButton } from '../../components/CopyButton';
import { Icon } from '../../components/Icon';
import { saveEdit, type CatItem } from '../../mock/catalogue-v4';
import { publicApiBase } from '../../public-api';
import { KindIcon } from '../catalogue-v4/actions';
import { withExtras } from '../../mock/catalogue-v4-fakes';
import { snapshotOf } from '../catalogue-v4/fields';
import type { Tx } from '../techniques/text';
import type { PlaygroundRunRequest, PlaygroundTestSet } from '../../api/playground';
import type { Entry } from './entries';
import { kr, type Kind, type Metrics, type Result, type Turn } from './run';

const catKind: Partial<Record<Kind, CatItem['kind']>> = {
  model: 'model',
  knowledge: 'knowledge',
  technique: 'technique',
  tool: 'tool',
  rule: 'rule',
};

export const EntryIcon = ({ entry, size = 20 }: { entry: Entry; size?: number }) => {
  if (entry.item) return <KindIcon item={entry.item} size={size} />;
  const kind = catKind[entry.kind];
  if (kind) return <KindIcon item={{ kind }} size={size} />;
  return (
    <span className="c4-icon" data-kind={entry.kind}>
      <Icon icon={entry.kind === 'service' ? ChatIcon : SparklesIcon} size={size} />
    </span>
  );
};

export const Picker = ({
  entries,
  value,
  onPick,
  x,
  kinds,
  compact = false,
  label,
}: {
  entries: Entry[];
  value: Entry | undefined;
  onPick: (e: Entry) => void;
  x: Tx;
  kinds: Kind[];
  compact?: boolean;
  label: string;
}) => {
  const { t } = x;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const match = (e: Entry) =>
    `${e.name} ${e.meta.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase());
  const groups = kinds
    .map((k) => ({ k, list: entries.filter((e) => e.kind === k && match(e)) }))
    .filter((g) => g.list.length);
  return (
    <Popover.TriggerContext>
      <Popover.Trigger
        variant="secondary"
        data-size="sm"
        className="wb-pick"
        data-compact={compact || undefined}
        aria-label={`${label}: ${value ? value.name : ''}`}
        onClick={() => setOpen(!open)}
      >
        {value && !compact ? <EntryIcon entry={value} size={20} /> : null}
        <span className="wb-pick-text">
          <strong title={value?.name}>{value ? value.name : t('bench.pickOne')}</strong>
          {value && !compact ? <span>{value.meta.join(' · ')}</span> : null}
        </span>
        <Icon icon={ChevronDownIcon} size={16} />
      </Popover.Trigger>
      <Popover
        placement="bottom-start"
        data-size="sm"
        className="wb-pop"
        open={open}
        onClose={() => setOpen(false)}
      >
        <Search data-size="sm">
          <Search.Input
            aria-label={t('bench.searchItems')}
            placeholder={t('bench.searchItems')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Search.Clear onClick={() => setQ('')} />
        </Search>
        <div className="wb-pop-list" role="listbox" aria-label={label}>
          {groups.map((g) => (
            <Fragment key={g.k}>
              <div className="wb-pop-group">{t(`bench.kind_${g.k}`)}</div>
              {g.list.map((e) => (
                <button
                  key={e.key}
                  type="button"
                  role="option"
                  aria-selected={value?.key === e.key}
                  className="wb-pop-item"
                  onClick={() => {
                    onPick(e);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  <EntryIcon entry={e} size={18} />
                  <span>
                    <strong>{e.name}</strong>
                    <span>{e.meta.join(' · ')}</span>
                  </span>
                </button>
              ))}
            </Fragment>
          ))}
          {groups.length ? null : <p className="wb-muted">{t('bench.noMatch')}</p>}
        </div>
      </Popover>
    </Popover.TriggerContext>
  );
};

export const Slider = ({
  id,
  label,
  value,
  min,
  max,
  step,
  onChange,
  format = (v) => String(v),
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
}) => (
  <div className="wb-slider">
    <label htmlFor={id}>{label}</label>
    <output htmlFor={id}>{format(value)}</output>
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </div>
);

export const MetricsBar = ({
  m,
  x,
  marks,
}: {
  m: Metrics;
  x: Tx;
  marks?: { fastest?: boolean; cheapest?: boolean };
}) => {
  const { t } = x;
  const tokens = (m.tokensIn ?? 0) > 0 || (m.tokensOut ?? 0) > 0;
  return (
    <dl className="wb-metrics">
      {m.ttft === undefined ? null : (
        <div>
          <dt>{t('bench.ttft')}</dt>
          <dd>{x.sec(m.ttft)}</dd>
        </div>
      )}
      <div data-best={marks?.fastest || undefined}>
        <dt>{t('bench.total')}</dt>
        <dd>{x.sec(m.total)}</dd>
      </div>
      {tokens ? (
        <div>
          <dt>{t('bench.tokensInOut')}</dt>
          <dd>
            {m.tokensIn ?? 0} / {m.tokensOut ?? 0}
          </dd>
        </div>
      ) : null}
      {tokens && m.price !== undefined ? (
        <div data-best={marks?.cheapest || undefined}>
          <dt>{t('bench.price')}</dt>
          <dd>{kr(m.price, x.en)}</dd>
        </div>
      ) : null}
    </dl>
  );
};

const Highlight = ({ text, q }: { text: string; q: string }) => {
  const terms = q
    .toLowerCase()
    .split(/\W+/u)
    .filter((w) => w.length > 3);
  if (!terms.length) return <>{text}</>;
  const parts = text.split(/(\s+)/);
  return (
    <>
      {parts.map((p, n) =>
        terms.some((w) => p.toLowerCase().startsWith(w.slice(0, Math.max(4, w.length - 2)))) ? (
          <mark key={n}>{p}</mark>
        ) : (
          <Fragment key={n}>{p}</Fragment>
        ),
      )}
    </>
  );
};

export const Answer = ({
  r,
  q,
  kind,
  x,
  marks,
  after,
}: {
  r: Result;
  q: string;
  kind: Kind;
  x: Tx;
  marks?: { fastest?: boolean; cheapest?: boolean };
  after?: ReactNode;
}) => {
  const { t } = x;
  const typing = r.done ? null : <span className="wb-caret" aria-hidden />;
  return (
    <div className="wb-answer" aria-live="polite" aria-busy={!r.done}>
      {kind === 'tool' ? (
        <div className="wb-split">
          <section aria-label={t('bench.request')}>
            <h3>{t('bench.request')}</h3>
            <pre>{r.request}</pre>
          </section>
          <section aria-label={t('bench.response')}>
            <h3>{t('bench.response')}</h3>
            <pre>
              {r.text}
              {typing}
            </pre>
          </section>
        </div>
      ) : kind === 'step' ? (
        <pre className="wb-pre">
          {r.text}
          {typing}
        </pre>
      ) : r.text || !r.done ? (
        <p className="wb-text">
          {r.text}
          {typing}
        </p>
      ) : null}
      <AnswerFigures figures={r.figures} headingLevel={4} />
      {r.error ? (
        <Alert data-color="danger" data-size="sm">
          {r.error}
        </Alert>
      ) : null}
      {r.hits ? (
        <ol className="wb-hits" aria-label={t('bench.sources')}>
          {r.hits.map((h, n) => (
            <li key={`${h.title}-${n}`}>
              <div className="wb-hit-head">
                <strong>{h.title}</strong>
                {h.score === undefined ? null : (
                  <span className="wb-score" title={t('bench.score')}>
                    {h.score.toLocaleString(x.en ? 'en' : 'nb', { minimumFractionDigits: 2 })}
                  </span>
                )}
              </div>
              {h.excerpt ? (
                <p>
                  <Highlight text={h.excerpt} q={q} />
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {r.steps ? (
        <ol className="wb-steps" aria-label={t('bench.steps')}>
          {r.steps.map((s, n) => (
            <li key={n} data-done={r.done || undefined}>
              <span>{x.d(s.name)}</span>
              <span className="wb-muted">{x.sec(Math.round(s.ms / 10) / 100)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {r.metrics ? <MetricsBar m={r.metrics} x={x} {...(marks ? { marks } : {})} /> : null}
      {r.done ? after : null}
    </div>
  );
};

export const Thread = ({
  turns,
  kind,
  x,
  marks,
  after,
}: {
  turns: Turn[];
  kind: Kind;
  x: Tx;
  marks?: { fastest?: boolean; cheapest?: boolean };
  after?: ReactNode;
}) => (
  <>
    {turns.map((tn, n) => {
      const last = n === turns.length - 1;
      return (
        <div key={tn.id} className="wb-turn">
          <div className="wb-q">{tn.q}</div>
          <Answer
            r={tn.r}
            q={tn.q}
            kind={kind}
            x={x}
            {...(last && marks ? { marks } : {})}
            {...(last ? { after } : {})}
          />
        </div>
      );
    })}
  </>
);

export const AfterRun = ({
  saved,
  onSave,
  testSets,
  onPropose,
  onMakeService,
  children,
  x,
}: {
  saved: boolean;
  onSave: () => void;
  testSets: PlaygroundTestSet[];
  onPropose?: ((set: PlaygroundTestSet) => Promise<void>) | undefined;
  onMakeService?: (() => void) | undefined;
  children?: ReactNode;
  x: Tx;
}) => {
  const { t } = x;
  const [status, setStatus] = useState<{ text: string; failed?: boolean }>();
  return (
    <div className="wb-after">
      {children}
      <Button variant="tertiary" data-size="sm" onClick={onSave}>
        {saved ? t('bench.unsave') : t('bench.save')}
      </Button>
      {onPropose && testSets.length ? (
        <Dropdown.TriggerContext>
          <Dropdown.Trigger variant="tertiary" data-size="sm">
            {t('bench.addToTestset')}
            <Icon icon={ChevronDownIcon} size={16} />
          </Dropdown.Trigger>
          <Dropdown placement="bottom-start" data-size="sm">
            <Dropdown.List>
              {testSets.map((s) => (
                <Dropdown.Item key={s.id}>
                  <Dropdown.Button
                    onClick={() =>
                      void onPropose(s).then(
                        () => setStatus({ text: t('bench.proposed', { name: s.name }) }),
                        () => setStatus({ text: t('bench.proposeFailed'), failed: true }),
                      )
                    }
                  >
                    {s.name}
                  </Dropdown.Button>
                </Dropdown.Item>
              ))}
            </Dropdown.List>
          </Dropdown>
        </Dropdown.TriggerContext>
      ) : null}
      {onMakeService ? (
        <Button variant="tertiary" data-size="sm" onClick={onMakeService}>
          {t('bench.makeService')}
        </Button>
      ) : null}
      {status ? (
        <span role="status" className="wb-muted" data-failed={status.failed || undefined}>
          {status.text}
        </span>
      ) : null}
    </div>
  );
};

export const SimulatedAfterRun = ({
  items,
  turn,
  saved,
  onSave,
  x,
}: {
  items: CatItem[];
  turn: Turn;
  saved: boolean;
  onSave: () => void;
  x: Tx;
}) => {
  const { t, d } = x;
  const sets = items.filter((i) => i.kind === 'testset' && i.owner === 'own');
  const [added, setAdded] = useState<string>();
  return (
    <div className="wb-after">
      <Button variant="tertiary" data-size="sm" onClick={onSave}>
        {saved ? t('bench.unsave') : t('bench.save')}
      </Button>
      {sets.length ? (
        <Dropdown.TriggerContext>
          <Dropdown.Trigger variant="tertiary" data-size="sm">
            {t('bench.addToTestset')}
            <Icon icon={ChevronDownIcon} size={16} />
          </Dropdown.Trigger>
          <Dropdown placement="bottom-start" data-size="sm">
            <Dropdown.List>
              {sets.map((s) => (
                <Dropdown.Item key={s.key}>
                  <Dropdown.Button
                    onClick={() => {
                      const full = withExtras(s);
                      saveEdit(
                        s,
                        {
                          ...snapshotOf(full),
                          cases: [
                            ...(full.cases ?? []),
                            { question: turn.q, expected: turn.r.text.slice(0, 160) },
                          ],
                        },
                        t('bench.addedReason'),
                      );
                      setAdded(d(s.name));
                    }}
                  >
                    {d(s.name)}
                  </Dropdown.Button>
                </Dropdown.Item>
              ))}
            </Dropdown.List>
          </Dropdown>
        </Dropdown.TriggerContext>
      ) : null}
      {added ? (
        <span role="status" className="wb-muted">
          {t('bench.added', { name: added })}
        </span>
      ) : null}
    </div>
  );
};

export const codeFor = (bodies: PlaygroundRunRequest[], tenant: string, lang: 'curl' | 'ts') => {
  const url = `${publicApiBase}/v1/tenants/${tenant}/playground/runs`;
  return bodies
    .map((body) => {
      const json = JSON.stringify(body, null, 2);
      if (lang === 'curl')
        return `curl -X POST '${url}' \\\n  -H "Authorization: Bearer $GENKI_TOKEN" \\\n  -H 'Content-Type: application/json' \\\n  -d '${json.replace(/'/g, "'\\''")}'`;
      return `const res = await fetch('${url}', {\n  method: 'POST',\n  headers: {\n    Authorization: \`Bearer \${process.env.GENKI_TOKEN}\`,\n    'Content-Type': 'application/json',\n  },\n  body: JSON.stringify(${json.replace(/\n/g, '\n  ')}),\n});\nconst run = await res.json();`;
    })
    .join('\n\n');
};

export const CodeDialog = ({
  code,
  onClose,
  note,
  x,
}: {
  code: (lang: 'curl' | 'ts') => string;
  onClose: () => void;
  note?: string | undefined;
  x: Tx;
}) => {
  const { t } = x;
  const [lang, setLang] = useState<'curl' | 'ts'>('curl');
  const text = code(lang);
  return (
    <Dialog
      open
      modal
      className="wb-code-dialog"
      closeButton={t('bench.close')}
      onClose={onClose}
      aria-labelledby="wb-code-h"
    >
      <div className="wb-code">
        <Heading level={2} data-size="xs" id="wb-code-h">
          {t('bench.code')}
        </Heading>
        <div className="wb-code-bar">
          <ToggleGroup
            data-size="sm"
            value={lang}
            onChange={(v) => setLang(v as 'curl' | 'ts')}
            aria-label={t('bench.codeLang')}
          >
            <ToggleGroup.Item value="curl">curl</ToggleGroup.Item>
            <ToggleGroup.Item value="ts">TypeScript</ToggleGroup.Item>
          </ToggleGroup>
          <CopyButton text={text} />
        </div>
        {text ? <pre className="wb-pre">{text}</pre> : null}
        {note ? (
          <Tag data-size="sm" data-color="neutral">
            {note}
          </Tag>
        ) : null}
      </div>
    </Dialog>
  );
};
