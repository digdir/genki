import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Details,
  Dialog,
  Fieldset,
  Heading,
  Link,
  Paragraph,
  Radio,
  Search,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { ArrowLeftIcon } from '@navikt/aksel-icons';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon';
import {
  assign,
  blankTechnique,
  copyTechnique,
  outputs,
  ownerName,
  purposes,
  residencies,
  hasRunNumbers,
  techniqueById,
  triggers,
  usedBy,
  useTechniqueState,
  type Assignment,
  type Output,
  type Owner,
  type Purpose,
  type Technique,
  type TechniqueState,
  type Trigger,
} from './store';
import { totalOf } from './logic';
import { useTx, type Tx } from './text';
import { techniqueHref } from './logic';
import './techniques.css';

const costOf = (s: TechniqueState, t: Technique, preset?: string) =>
  totalOf(t.steps, preset ?? t.presets[0]?.id ?? 'standard', (id) => techniqueById(s, id));

const mainSteps = (t: Technique) => t.steps.filter((x) => !x.locked);

export const TriggerOutput = ({ t: tq, x }: { t: Technique; x: Tx }) => (
  <span className="tq-io">
    <Tag data-size="sm" data-color="info">
      {x.t(`tech.trigger_${tq.trigger}`)}
    </Tag>
    <span aria-hidden="true">→</span>
    <Tag data-size="sm" data-color="accent">
      {x.t(`tech.output_${tq.output}`)}
    </Tag>
  </span>
);

const MiniOutline = ({ t: tq, x }: { t: Technique; x: Tx }) => {
  const steps = mainSteps(tq);
  const shown = steps.slice(0, 4);
  return (
    <ol className="tq-mini" aria-label={x.t('tech.steps')}>
      {shown.map((s) => (
        <li key={s.uid} data-control={s.control ?? undefined}>
          {x.d(s.name)}
        </li>
      ))}
      {steps.length > shown.length ? (
        <li className="tq-mini-more">
          {x.t('tech.moreSteps', { count: steps.length - shown.length })}
        </li>
      ) : null}
    </ol>
  );
};

const narrowQuery = '(max-width: 900px)';
const useNarrow = () =>
  useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(narrowQuery);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(narrowQuery).matches,
  );

const toggleIn = <T,>(list: T[], v: T) =>
  list.includes(v) ? list.filter((y) => y !== v) : [...list, v];

const matches = (tq: Technique, q: string, x: Tx) => {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${tq.name} ${x.d(tq.name)} ${tq.line} ${x.d(tq.line)} ${tq.id}`.toLowerCase();
  return words.every((w) => text.includes(w));
};

export const TechniqueChooser = ({
  mode,
  serviceId,
  tenantName,
  current: currentIn,
  onAssign,
  onClose,
}: {
  mode: 'switch' | 'new';
  serviceId?: string;
  tenantName: string;
  current?: Assignment | undefined;
  onAssign?: (technique: Technique, preset: string) => void | Promise<void>;
  onClose: () => void;
}) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const assigned = currentIn ?? (serviceId ? store.assignments[serviceId] : undefined);
  const current = assigned ? techniqueById(store, assigned.technique) : undefined;
  const currentPreset = assigned?.preset;
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    work().then(
      () => setBusy(false),
      () => {
        setBusy(false);
        setFailed(true);
      },
    );
  };
  const [q, setQ] = useState('');
  const [from, setFrom] = useState<Owner[]>([]);
  const [purpose, setPurpose] = useState<Purpose | 'all'>('all');
  const [trig, setTrig] = useState<Trigger[]>([]);
  const [out, setOut] = useState<Output[]>([]);
  const [pick, setPick] = useState<string | undefined>(mode === 'switch' ? current?.id : undefined);
  const [presetPick, setPresetPick] = useState<string>();
  const [name, setName] = useState('');
  const [showDetail, setShowDetail] = useState(false);
  const narrow = useNarrow();
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (showDetail) detailRef.current?.scrollIntoView({ block: 'start' });
  }, [showDetail, pick]);

  const all = store.techniques.filter((tq) => mode === 'new' || tq.purpose !== 'part');
  const shown = useMemo(
    () =>
      all
        .filter(
          (tq) =>
            (!from.length || from.includes(tq.owner)) &&
            (purpose === 'all' || tq.purpose === purpose) &&
            (!trig.length || trig.includes(tq.trigger)) &&
            (!out.length || out.includes(tq.output)) &&
            matches(tq, q, x),
        )
        .sort((a, b) =>
          a.id === current?.id
            ? -1
            : b.id === current?.id
              ? 1
              : a.owner === b.owner
                ? 0
                : a.owner === 'org'
                  ? -1
                  : 1,
        ),
    [all, from, purpose, trig, out, q, x.en, current?.id],
  );
  const picked = pick ? techniqueById(store, pick) : undefined;
  const preset =
    picked?.presets.find((p) => p.id === presetPick)?.id ??
    (picked?.id === current?.id ? currentPreset : undefined) ??
    picked?.presets[0]?.id ??
    'standard';
  const filtered = !!(from.length || purpose !== 'all' || trig.length || out.length || q.trim());
  const reset = () => {
    setFrom([]);
    setPurpose('all');
    setTrig([]);
    setOut([]);
    setQ('');
  };

  const choose = (id: string) => {
    setPick(id);
    setPresetPick(undefined);
    setShowDetail(true);
  };

  const filterSets = (
    <>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.filterFrom')}</Fieldset.Legend>
        {(['digdir', 'org'] as Owner[]).map((o) => (
          <Checkbox
            key={o}
            data-size="sm"
            label={ownerName(o, tenantName)}
            checked={from.includes(o)}
            onChange={() => setFrom(toggleIn(from, o))}
          />
        ))}
      </Fieldset>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.filterWhat')}</Fieldset.Legend>
        <div className="tq-chips">
          {(['all', ...purposes, ...(mode === 'new' ? (['part'] as const) : [])] as const).map(
            (p) => (
              <Chip.Radio
                key={p}
                data-size="sm"
                name="tq-ch-purpose"
                checked={purpose === p}
                onChange={() => setPurpose(p)}
              >
                {p === 'all' ? t('catalogue.all') : t(`tech.purpose_${p}`)}
              </Chip.Radio>
            ),
          )}
        </div>
      </Fieldset>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.filterTrigger')}</Fieldset.Legend>
        <div className="tq-chips">
          {triggers.map((g) => (
            <Chip.Checkbox
              key={g}
              data-size="sm"
              checked={trig.includes(g)}
              onChange={() => setTrig(toggleIn(trig, g))}
            >
              {t(`tech.trigger_${g}`)}
            </Chip.Checkbox>
          ))}
        </div>
      </Fieldset>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('tech.filterOutput')}</Fieldset.Legend>
        <div className="tq-chips">
          {outputs.map((o) => (
            <Chip.Checkbox
              key={o}
              data-size="sm"
              checked={out.includes(o)}
              onChange={() => setOut(toggleIn(out, o))}
            >
              {t(`tech.output_${o}`)}
            </Chip.Checkbox>
          ))}
        </div>
      </Fieldset>
    </>
  );

  const filters = (
    <div className="tq-ch-filters">
      <Search data-size="sm">
        <Search.Input
          aria-label={t('tech.search')}
          placeholder={t('tech.search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Search.Clear onClick={() => setQ('')} />
      </Search>
      {narrow ? (
        <Details data-size="sm">
          <Details.Summary>{t('tech.filters')}</Details.Summary>
          <Details.Content className="tq-ch-filters">{filterSets}</Details.Content>
        </Details>
      ) : (
        filterSets
      )}
    </div>
  );

  const list = (
    <div className="tq-ch-list">
      <p className="tq-muted" aria-live="polite">
        {t('tech.count', { count: shown.length })}
        {filtered ? (
          <>
            {' '}
            <Button variant="tertiary" data-size="sm" onClick={reset}>
              {t('tech.resetFilters')}
            </Button>
          </>
        ) : null}
      </p>
      {shown.length ? (
        <div role="radiogroup" aria-label={t('tech.title')} className="tq-ch-cards">
          {shown.map((tq) => {
            const cost = costOf(store, tq);
            const users = usedBy(store, tq.id).direct.length;
            return (
              <label key={tq.id} className="tq-ch-card" data-picked={pick === tq.id || undefined}>
                <input
                  type="radio"
                  name="tq-ch-pick"
                  className="visually-hidden"
                  value={tq.id}
                  checked={pick === tq.id}
                  onChange={() => choose(tq.id)}
                  onClick={() => setShowDetail(true)}
                />
                <span className="tq-ch-card-head">
                  <strong>{d(tq.name)}</strong>
                  {tq.id === current?.id ? (
                    <Tag data-size="sm" data-color="success">
                      {t('tech.current')}
                    </Tag>
                  ) : null}
                  <span className="tq-muted">{ownerName(tq.owner, tenantName)}</span>
                </span>
                <span className="tq-ch-card-line">{d(tq.line)}</span>
                <MiniOutline t={tq} x={x} />
                <TriggerOutput t={tq} x={x} />
                <span className="tq-ch-card-foot">
                  {hasRunNumbers(tq) ? (
                    <span>{t('tech.perRun', { time: x.sec(cost.s), kr: x.nok(cost.kr) })}</span>
                  ) : null}
                  <span>
                    {users ? t('tech.usedByCount', { count: users }) : t('tech.usedByNone')}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <Paragraph data-size="sm">{t('tech.noMatch')}</Paragraph>
      )}
    </div>
  );

  const compare = () => {
    if (!picked || mode !== 'switch' || !current) return null;
    if (picked.id === current.id)
      return (
        <Paragraph data-size="sm" className="tq-muted">
          {t('tech.compareSame')}
        </Paragraph>
      );
    const names = (tq: Technique) => new Set(mainSteps(tq).map((s) => d(s.name)));
    const a = names(current);
    const b = names(picked);
    const added = [...b].filter((n) => !a.has(n));
    const removed = [...a].filter((n) => !b.has(n));
    const ca = costOf(store, current, currentPreset);
    const cb = costOf(store, picked, preset);
    const where = (tq: Technique, p?: string) =>
      residencies(store, tq, p ?? tq.presets[0]?.id ?? 'standard')
        .map((r) => t(`tech.residency_${r}`))
        .join(', ') || t('tech.residency_norway');
    return (
      <section
        className="tq-ch-compare"
        aria-label={t('tech.compareTitle', { name: d(current.name) })}
      >
        <Heading level={4} data-size="2xs">
          {t('tech.compareTitle', { name: d(current.name) })}
        </Heading>
        <dl className="tq-facts">
          <div>
            <dt>{t('tech.addedSteps')}</dt>
            <dd>{added.length ? added.join(', ') : t('tech.none')}</dd>
          </div>
          <div>
            <dt>{t('tech.removedSteps')}</dt>
            <dd>{removed.length ? removed.join(', ') : t('tech.none')}</dd>
          </div>
          {hasRunNumbers(current) && hasRunNumbers(picked) ? (
            <>
              <div>
                <dt>{t('tech.time')}</dt>
                <dd>{t('tech.fromTo', { from: x.sec(ca.s), to: x.sec(cb.s) })}</dd>
              </div>
              <div>
                <dt>{t('tech.price')}</dt>
                <dd>
                  {t('tech.fromTo', {
                    from: t('tech.kr', { kr: x.nok(ca.kr) }),
                    to: t('tech.kr', { kr: x.nok(cb.kr) }),
                  })}
                </dd>
              </div>
              <div>
                <dt>{t('tech.dataLocation')}</dt>
                <dd>
                  {t('tech.fromTo', {
                    from: where(current, currentPreset),
                    to: where(picked, preset),
                  })}
                </dd>
              </div>
            </>
          ) : null}
        </dl>
      </section>
    );
  };

  const detail = picked ? (
    <div className="tq-ch-detail" ref={detailRef}>
      <Button
        variant="tertiary"
        data-size="sm"
        className="tq-ch-back"
        onClick={() => setShowDetail(false)}
      >
        <Icon icon={ArrowLeftIcon} size={16} /> {t('tech.backToList')}
      </Button>
      <Heading level={3} data-size="xs">
        {d(picked.name)}
      </Heading>
      <Paragraph data-size="sm">{d(picked.line)}</Paragraph>
      <span className="tq-page-meta">
        <span>{ownerName(picked.owner, tenantName)}</span>
        <span>{t('tech.version', { version: picked.version })}</span>
        <TriggerOutput t={picked} x={x} />
      </span>
      {compare()}
      <ol className="tq-ch-steps">
        {mainSteps(picked).map((s) => (
          <li key={s.uid}>
            <span>{d(s.name)}</span>
            <span className="tq-muted">{t(`tech.kind_${s.kind}` as 'tech.kind_model')}</span>
          </li>
        ))}
      </ol>
      {mode === 'switch' && picked.presets.length ? (
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('tech.presets')}</Fieldset.Legend>
          {picked.presets.map((p) => (
            <Radio
              key={p.id}
              name="tq-ch-preset"
              value={p.id}
              data-size="sm"
              label={d(p.name)}
              description={[d(p.line), p.budget ? t('tech.budget', { budget: d(p.budget) }) : '']
                .filter(Boolean)
                .join(', ')}
              checked={preset === p.id}
              onChange={() => setPresetPick(p.id)}
            />
          ))}
        </Fieldset>
      ) : null}
      {mode === 'new' ? (
        <Textfield
          data-size="sm"
          label={t('tech.name')}
          value={name}
          placeholder={t('tech.copyName', { name: d(picked.name) })}
          onChange={(e) => setName(e.target.value)}
        />
      ) : null}
      <div className="tq-actions">
        {mode === 'switch' && serviceId ? (
          <Button
            data-color="accent"
            data-size="sm"
            disabled={busy}
            onClick={() => {
              if (!onAssign) {
                assign(serviceId, picked.id, preset);
                onClose();
                return;
              }
              act(async () => {
                await onAssign(picked, preset);
                onClose();
              });
            }}
          >
            {t('tech.useThis')}
          </Button>
        ) : (
          <Button
            data-size="sm"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const copy = await copyTechnique(
                  picked.id,
                  name.trim() || t('tech.copyName', { name: d(picked.name) }),
                  t('tech.copyReason', { name: d(picked.name), version: picked.version }),
                );
                onClose();
                if (copy) window.location.hash = techniqueHref(copy.id);
              })
            }
          >
            {t('tech.copy')}
          </Button>
        )}
        <Link href={techniqueHref(picked.id, serviceId)}>{t('tech.openInCatalogue')}</Link>
      </div>
      {mode === 'switch' ? (
        <Paragraph data-size="sm" className="tq-muted">
          {t('tech.switchNote')}
        </Paragraph>
      ) : null}
    </div>
  ) : (
    <div className="tq-ch-detail tq-ch-empty">
      <Paragraph data-size="sm">{t('tech.selectHint')}</Paragraph>
    </div>
  );

  return (
    <Dialog
      open
      modal
      closeButton={t('tech.close')}
      onClose={onClose}
      className="tq-ch-dialog"
      aria-labelledby="tq-ch-h"
    >
      <div className="tq-ch-headrow">
        <Heading level={2} data-size="sm" id="tq-ch-h">
          {mode === 'switch' ? t('tech.chooseTitle') : t('tech.newTechnique')}
        </Heading>
        {mode === 'switch' && serviceId ? (
          <span className="tq-muted">{d(store.serviceNames[serviceId] ?? serviceId)}</span>
        ) : null}
      </div>
      <div className="tq-ch" data-detail={showDetail && picked ? true : undefined}>
        {filters}
        {list}
        {detail}
      </div>
      {failed ? (
        <Alert data-color="danger" data-size="sm">
          {t('tech.saveFailed')}
        </Alert>
      ) : null}
      <div className="tq-ch-foot">
        {mode === 'new' ? (
          <Button
            variant="secondary"
            data-size="sm"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const made = await blankTechnique(
                  name.trim() || t('tech.newTechnique'),
                  t('tech.blankReason'),
                );
                onClose();
                if (made) window.location.hash = techniqueHref(made.id);
              })
            }
          >
            {t('tech.startBlank')}
          </Button>
        ) : (
          <Link href="#/building-blocks?type=technique">{t('tech.allInCatalogue')}</Link>
        )}
        <Button variant="tertiary" data-size="sm" onClick={onClose}>
          {t('tech.cancel')}
        </Button>
      </div>
    </Dialog>
  );
};
