import {
  Button,
  Details,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Radio,
  Select,
  Switch,
  Table,
  Tag,
  Textfield,
  ToggleGroup,
  Alert,
} from '@digdir/designsystemet-react';
import {
  ArrowDownIcon,
  ArrowsCirclepathIcon,
  ArrowUpIcon,
  BranchingIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PadlockLockedIcon,
  PlusIcon,
  TrashIcon,
} from '@navikt/aksel-icons';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../../components/Icon';
import {
  hasRunNumbers,
  roleModelOf,
  saveVersion,
  stepFromDef,
  stepGroups,
  techniqueById,
  useTechniqueState,
  type Step,
  type StepDef,
  type StepRun,
  type Technique,
} from './store';
import {
  changesBetween,
  evaluate,
  isOff,
  priceEstimate,
  runOf,
  slotFill,
  totalOf,
  yamlOf,
  type PresetResult,
} from './logic';
import { StepDialog } from './StepForm';
import { useTx, type Tx } from './text';
import './techniques.css';

interface RowOpts {
  parent?: Step;
  depth: number;
  fills?: Record<string, string>;
  index?: number | undefined;
}

interface Selected {
  uid: string;
  parent?: string;
}

const mapSteps = (steps: Step[], uid: string, fn: (s: Step) => Step | undefined): Step[] =>
  steps.flatMap((s) => {
    if (s.uid === uid) {
      const next = fn(s);
      return next ? [next] : [];
    }
    return s.steps ? [{ ...s, steps: mapSteps(s.steps, uid, fn) }] : [s];
  });

const findStep = (steps: Step[], uid: string): Step | undefined => {
  for (const s of steps) {
    if (s.uid === uid) return s;
    const inner = s.steps ? findStep(s.steps, uid) : undefined;
    if (inner) return inner;
  }
  return undefined;
};

const moveStep = (steps: Step[], uid: string, by: -1 | 1): Step[] => {
  const i = steps.findIndex((s) => s.uid === uid);
  if (i >= 0) {
    const j = i + by;
    if (j < 0 || j >= steps.length || steps[j]?.locked) return steps;
    const next = [...steps];
    [next[i], next[j]] = [next[j] as Step, next[i] as Step];
    return next;
  }
  return steps.map((s) => (s.steps ? { ...s, steps: moveStep(s.steps, uid, by) } : s));
};

const RunLine = ({ run, x }: { run: StepRun | undefined; x: Tx }) =>
  run ? (
    <span className="tq-run">
      <span>{x.sec(run.s)}</span>
      <span>{x.t('tech.kr', { kr: x.nok(run.kr) })}</span>
      {run.sources ? <span>{x.t('tech.sources', { count: run.sources })}</span> : null}
      {run.claims ? <span>{x.t('tech.claims', { count: run.claims })}</span> : null}
    </span>
  ) : null;

const Meta = ({ parts }: { parts: ReactNode[] }) =>
  parts.length ? (
    <span className="tq-meta">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i ? <span aria-hidden="true"> · </span> : null}
          {p}
        </Fragment>
      ))}
    </span>
  ) : null;

export type EditorMode = 'edit' | 'view' | 'run';

export const TechniqueEditor = ({
  technique,
  mode,
  preset: presetIn,
  onPreset,
  header,
  title,
  framed,
}: {
  technique: Technique;
  mode: EditorMode;
  preset?: string;
  onPreset?: (preset: string) => void;
  header?: ReactNode;
  title?: string;
  framed?: boolean;
}) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const proto = store.prototype;
  const numbers = hasRunNumbers(technique);
  const sub = (id: string) => techniqueById(store, id);
  const [draft, setDraft] = useState<Technique>(() => structuredClone(technique));
  const [history, setHistory] = useState<Technique[]>([]);
  const [ownPreset, setOwnPreset] = useState(presetIn ?? technique.presets[0]?.id ?? 'standard');
  const preset = presetIn ?? ownPreset;
  const setPreset = (p: string) => (onPreset ? onPreset(p) : setOwnPreset(p));
  const [showRunPicked, setShowRun] = useState(mode === 'run');
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(technique.steps.filter((s) => s.technique === 'agent').map((s) => s.uid)),
  );
  const [selected, setSelected] = useState<Selected | undefined>();
  const [guarantee, setGuarantee] = useState<string>();
  const [libraryAt, setLibraryAt] = useState<number>();
  const [creatingStep, setCreatingStep] = useState(false);
  const [trial, setTrial] = useState<'confirm' | 'running' | 'done'>();
  const [reason, setReason] = useState('');
  const [savedNote, setSavedNote] = useState<string>();
  const opener = useRef<HTMLElement | null>(null);
  const panelHead = useRef<HTMLHeadingElement | null>(null);
  const headId = useId();

  useEffect(() => {
    setDraft(structuredClone(technique));
    setHistory([]);
    setTrial(undefined);
  }, [technique]);

  const panelKey = selected?.uid ?? guarantee ?? (libraryAt !== undefined ? `@${libraryAt}` : '');
  useEffect(() => {
    if (panelKey) panelHead.current?.focus();
  }, [panelKey]);

  const editable = mode === 'edit';
  const showRun = showRunPicked && numbers;
  const changes = useMemo(() => changesBetween(technique, draft, x), [technique, draft, x.en]);
  const results = useMemo(() => evaluate(technique, changes, x), [technique, changes, x.en]);

  const change = (fn: (tq: Technique) => Technique) => {
    setHistory((h) => [...h, draft]);
    setDraft(fn(draft));
    setTrial(undefined);
    setSavedNote(undefined);
  };
  const updateStep = (uid: string, fn: (s: Step) => Step | undefined) =>
    change((tq) => ({ ...tq, steps: mapSteps(tq.steps, uid, fn) }));

  const toggle = (uid: string) =>
    setExpanded((e) => {
      const n = new Set(e);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });

  const remember = () => {
    if (!panelKey && document.activeElement instanceof HTMLElement)
      opener.current = document.activeElement;
  };
  const select = (s: Selected) => {
    remember();
    setSelected(s);
    setGuarantee(undefined);
    setLibraryAt(undefined);
  };
  const openGuarantee = (id: string) => {
    remember();
    setGuarantee(id);
    setSelected(undefined);
    setLibraryAt(undefined);
  };
  const openLibrary = (at: number) => {
    remember();
    setLibraryAt(at);
    setSelected(undefined);
    setGuarantee(undefined);
  };
  const closePanel = () => {
    setSelected(undefined);
    setGuarantee(undefined);
    setLibraryAt(undefined);
    const back = opener.current;
    opener.current = null;
    window.requestAnimationFrame(() => {
      if (back?.isConnected) back.focus();
    });
  };

  const presetName = (id: string) => d(draft.presets.find((p) => p.id === id)?.name ?? id);
  const budget = draft.presets.find((p) => p.id === preset)?.budget;
  const lastLocked = draft.steps.at(-1)?.locked;
  const endIndex = lastLocked ? draft.steps.length - 1 : draft.steps.length;

  const insertDef = (def: StepDef, at: number) => {
    const made = stepFromDef(def);
    change((tq) => {
      const steps = [...tq.steps];
      steps.splice(at, 0, made);
      return { ...tq, steps };
    });
    setLibraryAt(undefined);
    setSelected({ uid: made.uid });
  };

  const modelPart = (role: string | undefined) => {
    const model = roleModelOf(store, role, preset);
    if (!model) return undefined;
    return (
      <span className={model[1] === 'global' ? 'tq-warn' : undefined}>
        {model[0]}, {t(`tech.residency_${model[1]}`)}
      </span>
    );
  };

  const selectRow = (s: Step, parent: Step | undefined) =>
    select({ uid: s.uid, ...(parent ? { parent: parent.uid } : {}) });

  const plus = (i: number, name: string) => (
    <div className="tq-gap">
      <button
        type="button"
        className="tq-plus"
        aria-label={t('tech.addStepBefore', { name })}
        title={t('tech.addStepBefore', { name })}
        onClick={() => openLibrary(i)}
      >
        <span className="tq-plus-dot">
          <Icon icon={PlusIcon} size={14} />
        </span>
      </button>
    </div>
  );

  const gapFor = (s: Step, opts: RowOpts) =>
    editable &&
    proto &&
    opts.depth === 0 &&
    opts.index !== undefined &&
    opts.index > 0 &&
    opts.index !== endIndex
      ? plus(opts.index, d(s.name))
      : null;

  const addRow = (
    <li className="tq-item" key="add">
      <div className="tq-line">
        <button
          type="button"
          className="tq-row tq-add"
          data-compact
          onClick={() => openLibrary(endIndex)}
        >
          <span className="tq-lead">
            <Icon icon={PlusIcon} size={16} />
          </span>
          <span className="tq-text">
            <span className="tq-title">{t('tech.libraryTitle')}</span>
          </span>
        </button>
      </div>
    </li>
  );

  const row = (s: Step, opts: RowOpts) => {
    const off = isOff(s, preset);
    const isSel = selected?.uid === s.uid;
    const open = expanded.has(s.uid);
    const subT = s.technique ? sub(s.technique) : undefined;
    const run = showRun
      ? s.technique && !s.run
        ? totalOf(subT?.steps ?? [], preset, sub, s.fills)
        : s.steps
          ? undefined
          : runOf(s, preset, opts.fills ?? s.fills)
      : undefined;
    const slot = s.slot ? store.slots[s.slot] : undefined;
    const fillKey = s.slot ? slotFill(opts.fills ?? s.fills, s.slot, preset) : undefined;
    const fill = slot?.options.find((o) => o.key === fillKey);
    const presetNote = s.offIn?.includes(preset)
      ? t('tech.offIn', { preset: presetName(preset) })
      : s.onlyIn && !s.onlyIn.includes(preset)
        ? t('tech.onlyIn', { presets: s.onlyIn.map(presetName).join(', ') })
        : undefined;
    const parts: ReactNode[] = [];
    if (slot) {
      parts.push(t('tech.slotMeta', { label: d(slot.label) }));
      parts.push(fill?.key ? d(fill.line) : t('tech.empty'));
    } else if (mode !== 'run') {
      parts.push(t(`tech.kind_${s.kind}` as 'tech.kind_model'));
    }
    if (subT && mode !== 'run')
      parts.push(t('tech.subMeta', { name: d(subT.name), version: subT.version }));
    if (mode !== 'run') {
      const m = modelPart(s.role);
      if (m) parts.push(m);
    }
    if (s.tier !== undefined && s.tier < 3) parts.push(t('tech.tierTag', { tier: s.tier }));
    if (presetNote && mode !== 'run') parts.push(presetNote);
    if (run?.note && s.enabled !== false) parts.push(d(run.note));
    const canOpen = !!subT;
    return (
      <li className="tq-item" key={s.uid}>
        {gapFor(s, opts)}
        <div className="tq-line">
          {canOpen ? (
            <button
              type="button"
              className="tq-twist"
              aria-expanded={open}
              aria-label={t(open ? 'tech.collapse' : 'tech.expand', { name: d(s.name) })}
              onClick={() => toggle(s.uid)}
            >
              <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} size={18} />
            </button>
          ) : null}
          <button
            type="button"
            className="tq-row"
            aria-pressed={mode === 'run' ? undefined : isSel}
            data-selected={isSel || undefined}
            data-off={off || undefined}
            onClick={() =>
              mode === 'run' ? s.technique && toggle(s.uid) : selectRow(s, opts.parent)
            }
          >
            <span className="tq-lead">
              {canOpen ? null : s.locked ? (
                <Icon icon={PadlockLockedIcon} size={16} />
              ) : (
                <span
                  className="tq-node"
                  data-slot={slot ? true : undefined}
                  data-added={s.added ? true : undefined}
                />
              )}
            </span>
            <span className="tq-text">
              <span className="tq-title">{d(s.name)}</span>
              <Meta parts={parts} />
            </span>
            <span className="tq-end">
              {s.added ? (
                <Tag data-size="sm" data-color="success">
                  {t('tech.newTag')}
                </Tag>
              ) : null}
              {s.enabled === false ? (
                <Tag data-size="sm" data-color="warning">
                  {t('tech.switchedOff')}
                </Tag>
              ) : null}
              {s.tier !== undefined && s.tier >= 3 ? (
                <Tag data-size="sm" data-color="warning">
                  {t('tech.tierTag', { tier: s.tier })}
                </Tag>
              ) : null}
              {run ? <RunLine run={run} x={x} /> : null}
            </span>
          </button>
        </div>
        {canOpen && open ? (
          <ol className="tq-steps tq-nested">
            {subT.steps.map((y) => (
              <Fragment key={y.uid}>
                {node(y, { parent: s, depth: opts.depth + 1, fills: s.fills ?? {} })}
              </Fragment>
            ))}
          </ol>
        ) : null}
      </li>
    );
  };

  const controlRow = (
    s: Step,
    opts: RowOpts,
    icon: typeof BranchingIcon,
    label: string,
    parts: ReactNode[],
    off: boolean,
    children: ReactNode,
  ) => {
    const isSel = selected?.uid === s.uid;
    return (
      <li className="tq-item" key={s.uid}>
        {gapFor(s, opts)}
        <div className="tq-line">
          <button
            type="button"
            className="tq-row"
            aria-pressed={mode === 'run' ? undefined : isSel}
            data-selected={isSel || undefined}
            data-off={off || undefined}
            onClick={() => mode !== 'run' && selectRow(s, opts.parent)}
          >
            <span className="tq-lead">
              <Icon icon={icon} size={16} />
            </span>
            <span className="tq-text">
              <span className="tq-title">{label}</span>
              <Meta parts={parts} />
            </span>
          </button>
        </div>
        {children}
      </li>
    );
  };

  const node = (s: Step, opts: RowOpts): ReactNode => {
    if (s.control === 'branch') {
      const ending = s.cases?.filter((c) => !c.waits).length ?? 0;
      return controlRow(
        s,
        opts,
        BranchingIcon,
        d(s.name),
        [t('tech.kind_branch'), ...(ending ? [t('tech.branchEnds', { count: ending })] : [])],
        false,
        <ul className="tq-steps tq-nested">
          {s.cases?.map((c) => (
            <li key={c.when} className="tq-case">
              <span className="tq-lead">
                <span className="tq-node" data-end={c.waits ? undefined : true} />
              </span>
              <span className="tq-text">
                <span className="tq-title">{d(c.when)}</span>
                <span className="tq-meta">{d(c.does)}</span>
              </span>
              <span className={c.waits ? 'tq-end tq-warn' : 'tq-end tq-muted'}>
                {t(c.waits ? 'tech.waits' : 'tech.ends')}
              </span>
            </li>
          ))}
          {s.elseLine ? (
            <li className="tq-case" data-compact>
              <span className="tq-lead">
                <span className="tq-node" />
              </span>
              <span className="tq-text">
                <span className="tq-meta">{d(s.elseLine)}</span>
              </span>
            </li>
          ) : null}
        </ul>,
      );
    }
    if (s.control && s.steps) {
      const max = s.settings?.find((y) => y.key === 'maxRounds')?.value;
      const off = isOff(s, preset);
      const label =
        s.control === 'repeat' && max !== undefined
          ? t('tech.repeatMax', {
              name: d(s.name),
              count: preset === 'fast' ? Math.min(4, max) : max,
            })
          : d(s.name);
      return controlRow(
        s,
        opts,
        ArrowsCirclepathIcon,
        label,
        [
          t(`tech.kind_${s.control}` as 'tech.kind_repeat'),
          ...(off ? [t('tech.offIn', { preset: presetName(preset) })] : []),
        ],
        off,
        <ol className="tq-steps tq-nested">
          {s.steps.map((y) => (
            <Fragment key={y.uid}>
              {node(y, { ...opts, index: undefined, depth: opts.depth + 1 })}
            </Fragment>
          ))}
        </ol>,
      );
    }
    return row(s, opts);
  };

  const sel = selected
    ? (findStep(draft.steps, selected.uid) ??
      (selected.parent
        ? findStep(
            sub(findStep(draft.steps, selected.parent)?.technique ?? '')?.steps ?? [],
            selected.uid,
          )
        : undefined))
    : undefined;
  const selParent = selected?.parent ? findStep(draft.steps, selected.parent) : undefined;
  const inSub = !!selParent;
  const topIndex = sel ? draft.steps.findIndex((s) => s.uid === sel.uid) : -1;
  const shownGuarantee = guarantee ? store.guarantees.find((g) => g.id === guarantee) : undefined;
  const panelOpen = libraryAt !== undefined || !!sel || !!shownGuarantee;

  const panelHeading = (text: string) => (
    <Heading level={2} data-size="xs" id={headId} ref={panelHead} tabIndex={-1}>
      {text}
    </Heading>
  );

  const sidePanel = () => {
    if (libraryAt !== undefined) {
      const before = draft.steps[libraryAt];
      return (
        <div className="tq-panel">
          {panelHeading(t('tech.libraryTitle'))}
          <Paragraph data-size="sm" className="tq-muted">
            {before ? t('tech.insertBefore', { name: d(before.name) }) : t('tech.insertLast')}
          </Paragraph>
          <Button
            variant="secondary"
            data-size="sm"
            className="tq-panel-start"
            onClick={() => setCreatingStep(true)}
          >
            <Icon icon={PlusIcon} size={16} /> {t('tech.newStep')}
          </Button>
          {stepGroups.map((g) => {
            const items = store.stepDefs.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="tq-lib-group">
                <span className="tq-section-label">{t(`tech.group_${g}`)}</span>
                {items.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className="tq-lib-item"
                    onClick={() => insertDef(l, libraryAt)}
                  >
                    <span className="tq-lib-name">
                      {d(l.name)}
                      {l.owner === 'org' ? (
                        <Tag data-size="sm" data-color="accent">
                          {t('tech.ownStep', { version: l.version })}
                        </Tag>
                      ) : null}
                    </span>
                    <span className="tq-lib-meta">
                      {l.uses}
                      {l.tierNote ? `. ${d(l.tierNote)}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      );
    }
    if (shownGuarantee)
      return (
        <div className="tq-panel">
          {panelHeading(d(shownGuarantee.name))}
          <Paragraph data-size="sm">{t('tech.guaranteeLine')}</Paragraph>
          <dl className="tq-facts">
            <div>
              <dt>{t('tech.factId')}</dt>
              <dd>
                <code>{shownGuarantee.id}</code>
              </dd>
            </div>
          </dl>
        </div>
      );
    if (!sel) return null;
    const slot = sel.slot ? store.slots[sel.slot] : undefined;
    const fills = selParent?.fills ?? sel.fills;
    const fillKey = sel.slot ? slotFill(fills, sel.slot, preset) : undefined;
    const canFill = editable && !!slot && (inSub ? !!selParent?.fills : true);
    const model = roleModelOf(store, sel.role, preset);
    const selSub = sel.technique ? sub(sel.technique) : undefined;
    const setFill = (key: string) => {
      if (!sel.slot) return;
      const target = selParent ?? sel;
      updateStep(target.uid, (s) => ({
        ...s,
        fills: { ...(s.fills ?? {}), [sel.slot as string]: key },
      }));
    };
    return (
      <div className="tq-panel">
        {panelHeading(d(sel.name))}
        {sel.line || slot ? (
          <Paragraph data-size="sm">{sel.line ? d(sel.line) : t('tech.slotLine')}</Paragraph>
        ) : null}
        {selSub ? (
          <Paragraph data-size="sm" className="tq-muted">
            {t(selSub.owner === 'digdir' ? 'tech.subHeadDigdir' : 'tech.subHeadOwn', {
              name: d(selSub.name),
              version: selSub.version,
            })}
          </Paragraph>
        ) : null}
        <dl className="tq-facts">
          <div>
            <dt>{t('tech.factId')}</dt>
            <dd>
              <code>{sel.id}</code>
            </dd>
          </div>
          {sel.uses ? (
            <div>
              <dt>{t('tech.factUses')}</dt>
              <dd>
                <code>{sel.uses}</code>
              </dd>
            </div>
          ) : null}
          {slot ? (
            <div>
              <dt>{t('tech.factInterface')}</dt>
              <dd>
                <code>{slot.iface}</code>
              </dd>
            </div>
          ) : null}
          {model ? (
            <div>
              <dt>{t('tech.factModel')}</dt>
              <dd>
                {model[0]}, {t(`tech.residency_${model[1]}`)}
              </dd>
            </div>
          ) : null}
          {sel.tierNote ? (
            <div>
              <dt>{t('tech.factCode')}</dt>
              <dd>{d(sel.tierNote)}</dd>
            </div>
          ) : null}
        </dl>
        {sel.stepRef ? (
          <Link href={`#/building-blocks/stepdef/${encodeURIComponent(sel.stepRef)}`}>
            {t('tech.openStep')}
          </Link>
        ) : null}
        {sel.warn ? (
          <Alert data-color="warning" data-size="sm">
            {d(sel.warn)}
          </Alert>
        ) : null}
        {slot && preset === 'fast' && sel.slot === 'stopRule' ? (
          <Paragraph data-size="sm">{t('tech.fastStop')}</Paragraph>
        ) : null}
        {slot ? (
          <fieldset className="tq-options">
            <legend>{t('tech.filledBy')}</legend>
            {slot.options.map((o) => {
              const line = o.evalNote
                ? t('tech.lastMeasure', { line: d(o.line), value: d(o.evalNote) })
                : d(o.line);
              return (
                <Radio
                  key={o.key || 'empty'}
                  name={`fill-${sel.uid}`}
                  value={o.key}
                  data-size="sm"
                  checked={fillKey === o.key}
                  disabled={!canFill || !!o.unavailable}
                  onChange={() => setFill(o.key)}
                  label={
                    o.unavailable
                      ? t('tech.comingOption', { name: d(o.name) })
                      : o.key === slot.recommended
                        ? t('tech.recommended', { name: d(o.name) })
                        : d(o.name)
                  }
                  description={
                    o.unavailable
                      ? t('tech.comingLine')
                      : o.kr
                        ? t('tech.perCall', { line, kr: x.nok(o.kr) })
                        : line
                  }
                />
              );
            })}
          </fieldset>
        ) : null}
        {inSub && !slot && editable ? (
          <Paragraph data-size="sm" className="tq-muted">
            {t('tech.subStepNote', { name: d(sub(selParent?.technique ?? '')?.name) })}
          </Paragraph>
        ) : null}
        {(sel.settings ?? []).map((y) => (
          <Textfield
            key={y.key}
            data-size="sm"
            type="number"
            label={d(y.label)}
            description={t('tech.settingHint', { hint: d(y.hint), value: y.recommended })}
            value={String(y.value)}
            readOnly={!editable || inSub}
            min={y.min}
            max={y.max}
            onChange={(e) => {
              const val = Math.max(y.min, Math.min(y.max, Number(e.target.value) || y.recommended));
              updateStep(sel.uid, (s) => ({
                ...s,
                settings: (s.settings ?? []).map((z) =>
                  z.key === y.key ? { ...z, value: val } : z,
                ),
              }));
            }}
          />
        ))}
        {editable && proto && !inSub && !sel.locked && sel.control !== 'branch' ? (
          <Switch
            data-size="sm"
            label={t('tech.inTechnique')}
            checked={sel.enabled !== false}
            onChange={() => updateStep(sel.uid, (s) => ({ ...s, enabled: s.enabled === false }))}
          />
        ) : null}
        {editable && !inSub && !sel.locked ? (
          <div className="tq-actions">
            <Button
              variant="tertiary"
              data-size="sm"
              disabled={topIndex === 0}
              onClick={() => change((tq) => ({ ...tq, steps: moveStep(tq.steps, sel.uid, -1) }))}
            >
              <Icon icon={ArrowUpIcon} size={16} /> {t('tech.moveUp')}
            </Button>
            <Button
              variant="tertiary"
              data-size="sm"
              onClick={() => change((tq) => ({ ...tq, steps: moveStep(tq.steps, sel.uid, 1) }))}
            >
              <Icon icon={ArrowDownIcon} size={16} /> {t('tech.moveDown')}
            </Button>
            <Button
              variant="tertiary"
              data-size="sm"
              data-color="danger"
              onClick={() => {
                updateStep(sel.uid, () => undefined);
                closePanel();
              }}
            >
              <Icon icon={TrashIcon} size={16} /> {t('tech.remove')}
            </Button>
          </div>
        ) : null}
        {sel.locked ? (
          <Paragraph data-size="sm" className="tq-muted">
            {t('tech.lockedNote')}
          </Paragraph>
        ) : null}
        <Details data-size="sm">
          <Details.Summary>{t('tech.yaml')}</Details.Summary>
          <Details.Content>
            <pre className="tq-yaml">
              {yamlOf(
                selParent && sel.slot ? { ...sel, fills: { [sel.slot]: fillKey ?? '' } } : sel,
              )}
            </pre>
          </Details.Content>
        </Details>
      </div>
    );
  };

  const price = priceEstimate(technique);
  const triedPresets = Object.keys(technique.baseline).slice(0, 2).map(presetName);

  const saveDraft = (why: string, baseline?: Parameters<typeof saveVersion>[2]) => {
    setSaving(true);
    setSaveFailed(false);
    saveVersion(draft, why, baseline).then(
      (saved) => {
        setSaving(false);
        setSavedNote(t('tech.savedAs', { version: saved.version }));
        setReason('');
        setTrial(undefined);
      },
      () => {
        setSaving(false);
        setSaveFailed(true);
      },
    );
  };

  const failedNote = saveFailed ? (
    <Alert data-color="danger" data-size="sm">
      {t('tech.saveFailed')}
    </Alert>
  ) : null;

  const trialBody = () => {
    if (!proto)
      return (
        <div className="tq-save">
          <Paragraph data-size="sm">{t('tech.saveRealLine')}</Paragraph>
          <Textfield
            data-size="sm"
            label={t('tech.reasonLabel')}
            description={t('tech.reasonMin', { count: 10 })}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {failedNote}
          <Button
            data-size="sm"
            disabled={saving || reason.trim().length < 10}
            onClick={() => saveDraft(reason.trim())}
          >
            {t('tech.saveVersion')}
          </Button>
        </div>
      );
    if (trial === 'confirm')
      return (
        <>
          <Paragraph data-size="sm">
            {t('tech.tryLine', {
              cases: price.cases,
              presets:
                triedPresets.length === 2
                  ? t('tech.and', { a: triedPresets[0] ?? '', b: triedPresets[1] ?? '' })
                  : (triedPresets[0] ?? ''),
              version: technique.version,
              low: price.low,
              high: price.high,
            })}
          </Paragraph>
          <div className="tq-actions">
            <Button
              data-size="sm"
              onClick={() => {
                setTrial('running');
                window.setTimeout(() => setTrial('done'), 1400);
              }}
            >
              {t('tech.runFor', { kr: price.mid })}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setTrial(undefined)}>
              {t('tech.cancel')}
            </Button>
          </div>
        </>
      );
    if (trial === 'running')
      return (
        <div className="tq-trial" role="status">
          <Paragraph data-size="sm">{t('tech.running', { set: technique.testSet })}</Paragraph>
          <div className="tq-progress">
            <span />
          </div>
        </div>
      );
    const pass = results.every((r) => !r.blocked);
    return (
      <div className="tq-trial">
        <div className="tq-results">
          {results.map((r) => (
            <ResultCard
              key={r.preset}
              r={r}
              name={presetName(r.preset)}
              version={technique.version}
              x={x}
            />
          ))}
        </div>
        <Paragraph data-size="sm" className="tq-muted">
          {t('tech.labelNote')}
        </Paragraph>
        {pass ? (
          <div className="tq-save">
            <Textfield
              data-size="sm"
              label={t('tech.reasonLabel')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            {failedNote}
            <Button
              data-size="sm"
              disabled={saving}
              onClick={() =>
                saveDraft(
                  reason.trim() || changes.map((c) => c.text).join(', '),
                  Object.fromEntries(results.map((r) => [r.preset, r.after])),
                )
              }
            >
              {t('tech.saveVersion')}
            </Button>
          </div>
        ) : (
          <Alert data-color="danger" data-size="sm">
            {t('tech.blocked')}
          </Alert>
        )}
      </div>
    );
  };

  const guaranteeList =
    mode === 'run' ? null : (
      <section className="tq-guarantees" aria-labelledby={`${headId}-g`}>
        <h3 className="tq-section-label" id={`${headId}-g`}>
          {t('tech.guaranteesTitle')}
        </h3>
        <ul className="tq-steps">
          {store.guarantees.map((g) => (
            <li key={g.id} className="tq-item">
              <div className="tq-line">
                <button
                  type="button"
                  className="tq-row"
                  data-compact
                  aria-pressed={guarantee === g.id}
                  data-selected={guarantee === g.id || undefined}
                  onClick={() => openGuarantee(g.id)}
                >
                  <span className="tq-lead">
                    <Icon icon={PadlockLockedIcon} size={16} />
                  </span>
                  <span className="tq-text">
                    <span className="tq-title">{d(g.name)}</span>
                  </span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );

  const steps = (
    <ol className="tq-steps" aria-label={title ?? d(technique.name)}>
      {draft.steps.map((s, i) => (
        <Fragment key={s.uid}>
          {editable && proto && i === endIndex ? addRow : null}
          {node(s, { depth: 0, index: i })}
        </Fragment>
      ))}
      {editable && proto && endIndex === draft.steps.length ? addRow : null}
    </ol>
  );

  if (mode === 'run') {
    const total = totalOf(draft.steps, preset, sub);
    return (
      <div className="tq tq-run-view">
        {numbers ? (
          <p className="tq-run-total">
            {t('tech.runTotal', {
              name: d(technique.name),
              preset: presetName(preset),
              time: x.sec(total.s),
              kr: x.nok(total.kr),
            })}
            {total.sources ? `, ${t('tech.sources', { count: total.sources })}` : ''}
            {total.claims ? `, ${t('tech.claims', { count: total.claims })}` : ''}
          </p>
        ) : null}
        <div className="tq-outline">{steps}</div>
      </div>
    );
  }

  const joined = changes.map((c) => c.text).join(', ');

  return (
    <div className="tq">
      {header}
      <div className="tq-surface" data-framed={framed || undefined}>
        <div className="tq-head">
          {title ? (
            <Heading level={2} data-size="2xs" className="tq-head-title">
              {title}
            </Heading>
          ) : null}
          {draft.presets.length > 1 ? (
            <div className="tq-presets">
              <ToggleGroup
                data-size="sm"
                value={preset}
                onChange={setPreset}
                aria-label={t('tech.presets')}
                className="tq-preset-toggle"
              >
                {draft.presets.map((p) => (
                  <ToggleGroup.Item key={p.id} value={p.id}>
                    {d(p.name)}
                  </ToggleGroup.Item>
                ))}
              </ToggleGroup>
              <Select
                data-size="sm"
                className="tq-preset-select"
                aria-label={t('tech.presets')}
                value={preset}
                onChange={(e) => setPreset(e.target.value)}
              >
                {draft.presets.map((p) => (
                  <Select.Option key={p.id} value={p.id}>
                    {d(p.name)}
                  </Select.Option>
                ))}
              </Select>
              {budget ? (
                <span className="tq-muted">{t('tech.budget', { budget: d(budget) })}</span>
              ) : null}
            </div>
          ) : null}
          {numbers ? (
            <div className="tq-head-end">
              <Switch
                data-size="sm"
                label={t('tech.showRun')}
                checked={showRun}
                onChange={() => setShowRun(!showRun)}
              />
            </div>
          ) : null}
        </div>
        {savedNote && !changes.length ? (
          <Alert data-color="success" data-size="sm" role="status" className="tq-saved">
            {savedNote}
          </Alert>
        ) : null}
        <div className="tq-outline">
          {steps}
          {guaranteeList}
        </div>
        {editable && changes.length ? (
          <div className="tq-changebar" role="region" aria-label={t('tech.changesRegion')}>
            <div className="tq-changebar-text">
              <strong>{t('tech.changes', { count: changes.length })}</strong>
              <span className="tq-muted" title={joined}>
                {joined}
              </span>
            </div>
            <div className="tq-actions">
              <Button
                variant="tertiary"
                data-size="sm"
                disabled={!history.length}
                onClick={() => {
                  const prev = history.at(-1);
                  if (!prev) return;
                  setDraft(prev);
                  setHistory(history.slice(0, -1));
                  setTrial(undefined);
                }}
              >
                {t('tech.undo')}
              </Button>
              <Button
                variant="tertiary"
                data-size="sm"
                onClick={() => change(() => structuredClone(technique))}
              >
                {t('tech.discard')}
              </Button>
              <Button data-size="sm" onClick={() => setTrial('confirm')}>
                {proto ? t('tech.tryChange') : t('tech.saveVersion')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {panelOpen
        ? createPortal(
            <Dialog
              open
              modal={false}
              placement="right"
              closeButton={t('tech.close')}
              onClose={closePanel}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  closePanel();
                }
              }}
              aria-labelledby={headId}
              className="tq-drawer"
              data-size="sm"
            >
              {sidePanel()}
            </Dialog>,
            document.body,
          )
        : null}
      {trial ? (
        <Dialog
          open
          modal
          closeButton={t('tech.close')}
          onClose={() => setTrial(undefined)}
          aria-labelledby={`${headId}-trial`}
          className="tq-trial-dialog"
        >
          <div className="tq-trial">
            <Heading level={2} data-size="xs" id={`${headId}-trial`}>
              {proto ? t('tech.tryTitle', { set: technique.testSet }) : t('tech.saveTitle')}
            </Heading>
            {trialBody()}
          </div>
        </Dialog>
      ) : null}
      {creatingStep ? (
        <StepDialog
          from={technique}
          onClose={() => setCreatingStep(false)}
          onSaved={(def) => {
            setCreatingStep(false);
            if (libraryAt !== undefined) insertDef(def, libraryAt);
          }}
        />
      ) : null}
    </div>
  );
};

const pct = (v: number) => `${Math.round(v * 100)} %`;

const ResultCard = ({
  r,
  name,
  version,
  x,
}: {
  r: PresetResult;
  name: string;
  version: number;
  x: Tx;
}) => {
  const { t } = x;
  return (
    <div className="tq-result">
      <div className="tq-result-head">
        <strong>{name}</strong>
        <Tag data-size="sm" data-color={r.verdict.color}>
          {t(`tech.${r.verdict.key}`)}
        </Tag>
      </div>
      <Table data-size="sm" className="tq-result-table">
        <Table.Head>
          <Table.Row>
            <Table.HeaderCell />
            <Table.HeaderCell>{t('tech.colBefore', { version })}</Table.HeaderCell>
            <Table.HeaderCell>{t('tech.colAfter')}</Table.HeaderCell>
          </Table.Row>
        </Table.Head>
        <Table.Body>
          <Table.Row>
            <Table.Cell>{t('tech.mSup')}</Table.Cell>
            <Table.Cell>{pct(r.before.sup)}</Table.Cell>
            <Table.Cell>{pct(r.after.sup)}</Table.Cell>
          </Table.Row>
          <Table.Row>
            <Table.Cell>{t('tech.mPrec')}</Table.Cell>
            <Table.Cell>{pct(r.before.prec)}</Table.Cell>
            <Table.Cell>{pct(r.after.prec)}</Table.Cell>
          </Table.Row>
          <Table.Row>
            <Table.Cell>{t('tech.mTime')}</Table.Cell>
            <Table.Cell>{x.sec(r.before.t)}</Table.Cell>
            <Table.Cell>{x.sec(r.after.t)}</Table.Cell>
          </Table.Row>
          <Table.Row>
            <Table.Cell>{t('tech.mCost')}</Table.Cell>
            <Table.Cell>{t('tech.kr', { kr: x.nok(r.before.kr) })}</Table.Cell>
            <Table.Cell>{t('tech.kr', { kr: x.nok(r.after.kr) })}</Table.Cell>
          </Table.Row>
        </Table.Body>
      </Table>
      <ul className="tq-gates">
        {r.gates.map((g) => (
          <li key={g.key}>
            <Tag data-size="sm" data-color={g.ok ? 'success' : g.blocks ? 'danger' : 'warning'}>
              {t(g.ok ? 'tech.gatePassed' : g.blocks ? 'tech.gateBlocks' : 'tech.gateNote')}
            </Tag>
            {t('tech.gateLine', { name: t(`tech.${g.key}`), value: g.value })}
          </li>
        ))}
      </ul>
    </div>
  );
};
