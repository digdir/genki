import {
  Alert,
  Button,
  Field,
  Heading,
  Label,
  Select,
  Tag,
  Textarea,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { fromTemplate } from '@genai/ui-blocks/builder';
import { ChevronDownIcon, ChevronRightIcon, PlusIcon, XMarkIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import type {
  PlaygroundOptions,
  PlaygroundRunRequest,
  PlaygroundTestSet,
} from '../../api/playground';
import { Icon } from '../../components/Icon';
import { useTechniquesPrototype } from '../../flags';
import { navigate, useAsync } from '../../hooks';
import type { CatItem } from '../../mock/catalogue-v4';
import { techniqueById, useTechniqueState } from '../techniques/store';
import type { ScreenProps } from '../../screen';
import { needsRight, useRights } from '../../Shell';
import { Loading } from '../../states';
import { withExtras } from '../../mock/catalogue-v4-fakes';
import { opsOf } from '../catalogue-v4/fields';
import { useCatalogueItems } from '../catalogue-v4/data';
import { startTemplate } from '../services/blocks/layoutStore';
import { newDraftId } from '../services/draft-id';
import { handOver, serviceFromPlayground } from '../services/handover';
import { useTx, type Tx } from '../techniques/text';
import { defaultModel, entriesOf, entryForItem, runnableModels, type Entry } from './entries';
import {
  AfterRun,
  CodeDialog,
  codeFor,
  EntryIcon,
  Picker,
  SimulatedAfterRun,
  Slider,
  Thread,
} from './Parts';
import {
  loadServiceBase,
  overridesOf,
  requestOf,
  setupFor,
  useRealRun,
  withBase,
  type ServiceBase,
} from './real';
import {
  isSimulated,
  kr,
  realKinds,
  saveTry,
  simulatedKinds,
  toggleSaved,
  useRun,
  useTries,
  type Edition,
  type Kind,
  type Result,
  type ServicePick,
  type Setup,
  type Try,
  type Turn,
} from './run';
import { SaveToTest, ServiceSettings } from './ServicePanel';
import './bench.css';

interface Column {
  id: number;
  key: string;
  temp: number;
  turns: Turn[];
}

const asIsKey = 'svc:as-is';
const overridesKey = 'svc:overrides';

const toolExamples = [
  '{ "saksnummer": "26/04112" }',
  '{ "part": "910 123 456" }',
  '{ "status": "åpen", "fra": "2026-11-01" }',
];

const examplesFor = (kind: Kind, x: Tx, own: string[] = []) => {
  const { t } = x;
  if (own.length) return own.slice(0, 3);
  if (kind === 'tool') return toolExamples;
  const key = kind === 'knowledge' || kind === 'rule' ? kind : 'model';
  return [1, 2, 3].map((n) => t(`bench.ex_${key}_${n}` as 'bench.ex_model_1'));
};

const baseSetup = (kind: Kind, item: string, model: string): Setup => ({
  kind,
  item,
  model,
  datasets: [],
  temp: 0.2,
  maxTokens: 1200,
  topP: 1,
  topK: 4,
  instructions: '',
  op: '',
});

const newId = () => `t${Date.now()}${Math.round(Math.random() * 1000)}`;

const best = (cols: Column[]) => {
  const last = cols
    .map((c) => ({ id: c.id, m: c.turns[c.turns.length - 1]?.r.metrics }))
    .filter((v) => v.m);
  if (last.length < 2) return {};
  const fastest = last.reduce((a, b) => ((b.m?.total ?? 0) < (a.m?.total ?? 0) ? b : a)).id;
  const priced = last.filter((v) => (v.m?.price ?? 0) > 0);
  const cheapest =
    priced.length > 1
      ? priced.reduce((a, b) => ((b.m?.price ?? 0) < (a.m?.price ?? 0) ? b : a)).id
      : undefined;
  return { fastest, cheapest };
};

const editionOf = (value: string | null): Edition =>
  value === 'live' || value === 'in-use' ? 'live' : 'test';

export const Bench = (props: ScreenProps) => {
  const { api, tenant } = props;
  const x = useTx();
  const { t } = x;
  const techniques = useTechniquesPrototype();
  const canManage = useRights().has('manage-services');
  const { items } = useCatalogueItems(props);
  const store = useTechniqueState();
  const tries = useTries();
  const simulate = useRun();
  const realRun = useRealRun(api, tenant);
  const [loaded, retry] = useAsync(
    (signal) => api.playground.options(tenant, signal),
    [api, tenant],
  );
  const lastOptions = useRef<PlaygroundOptions>(undefined);
  if (loaded.status === 'ready') lastOptions.current = loaded.data;
  const options = lastOptions.current;
  const mode = props.route.query.get('mode') === 'compare' ? 'compare' : 'single';
  const fromKey = props.route.query.get('item') ?? '';
  const routeService = props.route.query.get('service') ?? '';
  const routeEdition = editionOf(props.route.query.get('edition'));
  const [setup, setSetup] = useState<Setup>(baseSetup('model', '', ''));
  const [svc, setSvc] = useState<ServicePick>();
  const [base, setBase] = useState<ServiceBase>();
  const [baseRound, setBaseRound] = useState(0);
  const [baseFailed, setBaseFailed] = useState(false);
  const adopt = useRef(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [tryId, setTryId] = useState(newId);
  const [input, setInput] = useState('');
  const [cols, setCols] = useState<Column[]>([]);
  const [listOpen, setListOpen] = useState(true);
  const [showCode, setShowCode] = useState(false);
  const [makeFailed, setMakeFailed] = useState(false);
  const prefilled = useRef('');
  const threadRef = useRef<HTMLDivElement>(null);
  const colRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const syncing = useRef(false);

  const entries = options ? entriesOf(options, items, techniques, x) : [];
  const entry = entries.find((e) => e.key === setup.item);
  const service = svc ? options?.services.find((s) => s.id === svc.id) : undefined;

  const pickService = (id: string, edition: Edition) => {
    adopt.current = true;
    setBase(undefined);
    setBaseFailed(false);
    setTurns([]);
    setTryId(newId());
    setSvc({ id, edition });
    setSetup((s) => ({ ...s, kind: 'service', item: `service:${id}` }));
  };

  useEffect(() => {
    if (!options) return;
    const model = defaultModel(options);
    const key = `${fromKey}|${routeService}|${routeEdition}`;
    if (prefilled.current === key) return;
    if (routeService && options.services.some((s) => s.id === routeService)) {
      prefilled.current = key;
      pickService(routeService, routeEdition);
      return;
    }
    const from = fromKey ? items?.find((i) => i.key === fromKey) : undefined;
    if (fromKey && !items) return;
    prefilled.current = key;
    const first = baseSetup('model', `model:${model}`, model);
    if (from?.kind === 'instruction')
      setSetup({
        ...first,
        instructions: x.d(from.settings.find((s) => s.key === 'text')?.value ?? from.line),
      });
    else if (from?.kind === 'testset') {
      setSetup(first);
      setInput(x.d(withExtras(from).cases?.[0]?.question ?? ''));
    } else {
      const found = from ? entryForItem(entries, from) : undefined;
      if (found?.kind === 'service') pickService(found.id, 'test');
      else if (found)
        setSetup({
          ...first,
          kind: found.kind,
          item: found.key,
          model: found.kind === 'model' ? found.id : model,
          op: found.kind === 'tool' && found.item ? (opsOf(found.item)[0] ?? '') : '',
        });
      else if (!setup.item) setSetup(first);
    }
  }, [options, items, fromKey, routeService, routeEdition]);

  useEffect(() => {
    if (!svc || !service) return;
    const controller = new AbortController();
    loadServiceBase(api, tenant, service, svc.edition, controller.signal).then(
      (b) => {
        if (controller.signal.aborted) return;
        setBase(b);
        if (b && adopt.current) {
          adopt.current = false;
          setSetup((s) => withBase(s, b));
        }
      },
      () => !controller.signal.aborted && setBaseFailed(true),
    );
    return () => controller.abort();
  }, [api, tenant, svc, service, baseRound]);

  useEffect(() => {
    if (!options) return;
    if (base && setup.kind === 'service') {
      setCols([
        { id: 0, key: asIsKey, temp: 0.2, turns: [] },
        { id: 1, key: overridesKey, temp: 0.2, turns: [] },
      ]);
      return;
    }
    setCols((v) => {
      if (v.length && !v.some((c) => c.key.startsWith('svc:'))) return v;
      const ms = runnableModels(options);
      return [0, 1].map((n) => ({
        id: n,
        key: `model:${ms[n]?.id ?? ms[0]?.id ?? ''}`,
        temp: 0.2,
        turns: [],
      }));
    });
  }, [options, base?.id, setup.kind === 'service']);

  useEffect(() => {
    const last = turns[turns.length - 1];
    if (last?.r.done) saveTry(tryId, setup, entry?.name ?? '', turns, svc);
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  if (!options)
    return (
      <div className="wb">
        <Heading level={1} data-size="md">
          {t('bench.title')}
        </Heading>
        <Loading label={t('bench.title')} shape="detail" onRetry={retry} />
      </div>
    );

  const isService = setup.kind === 'service';
  const overrides = overridesOf(setup, base);
  const pickKinds: Kind[] = techniques ? [...realKinds, ...simulatedKinds] : realKinds;
  const stepsOf = (it: CatItem | undefined) =>
    (it && it.kind === 'technique' ? techniqueById(store, it.id)?.steps : undefined)?.map(
      (s) => s.name,
    ) ?? [];
  const editionName = (e: Edition) => t(e === 'test' ? 'bench.editionTest' : 'bench.editionLive');
  const serviceEntries: Entry[] =
    isService && base
      ? [
          {
            key: asIsKey,
            kind: 'service',
            id: base.id,
            name: t('bench.asIs', { name: base.name }),
            meta: [editionName(base.edition)],
          },
          {
            key: overridesKey,
            kind: 'service',
            id: base.id,
            name: t('bench.withChanges', { name: base.name }),
            meta: [t('bench.changeCount', { count: overrides.length })],
          },
        ]
      : [];
  const compareEntries = [
    ...serviceEntries,
    ...entries.filter((e) => e.kind === 'model' || (techniques && e.kind === 'technique')),
  ];
  const compareKinds: Kind[] = ['service', 'model', ...(techniques ? ['technique' as const] : [])];
  const colEntry = (c: Column) => compareEntries.find((e) => e.key === c.key);

  const singleSetup = () =>
    entry && !isSimulated(setup.kind) && (!isService || base)
      ? setupFor(setup, entry.id, options, base)
      : undefined;
  const colSetup = (c: Column) => {
    if (c.key === asIsKey || c.key === overridesKey)
      return base ? setupFor(setup, base.id, options, base, c.key === asIsKey) : undefined;
    const e = colEntry(c);
    if (!e || isSimulated(e.kind)) return undefined;
    return setupFor({ ...setup, kind: 'model', model: e.id }, e.id, options, undefined);
  };

  const busy =
    mode === 'single'
      ? turns.some((tn) => !tn.r.done)
      : cols.some((c) => c.turns.some((tn) => !tn.r.done));
  const queryOf = (m: string) => {
    const q = new URLSearchParams();
    if (m === 'compare') q.set('mode', 'compare');
    if (svc) {
      q.set('service', svc.id);
      q.set('edition', svc.edition);
    } else if (fromKey) q.set('item', fromKey);
    const s = q.toString();
    return s ? `?${s}` : '';
  };
  const setMode = (m: string) => window.location.replace(`#/playground${queryOf(m)}`);
  const updateTurn = (id: string, r: Result) =>
    setTurns((v) => v.map((tn) => (tn.id === id ? { ...tn, r } : tn)));
  const updateColTurn = (col: number, id: string, r: Result) =>
    setCols((v) =>
      v.map((c) =>
        c.id === col ? { ...c, turns: c.turns.map((tn) => (tn.id === id ? { ...tn, r } : tn)) } : c,
      ),
    );
  const failed = t('bench.failed');

  const send = (text = input) => {
    const q = text.trim();
    if (!q || busy) return;
    if (mode === 'single') {
      const id = newId();
      const real = singleSetup();
      if (!isSimulated(setup.kind) && !real) return;
      setInput('');
      setTurns((v) => [...v, { id, q, r: { text: '', done: false } }]);
      if (real) void realRun(requestOf(real, q, turns), (r) => updateTurn(id, r), failed);
      else
        simulate(setup, entry?.item, q, turns.length, x, stepsOf(entry?.item), (r) =>
          updateTurn(id, r),
        );
      return;
    }
    setInput('');
    for (const c of cols) {
      const id = newId();
      const e = colEntry(c);
      const real = colSetup(c);
      if (!e) continue;
      setCols((v) =>
        v.map((o) =>
          o.id === c.id
            ? { ...o, turns: [...o.turns, { id, q, r: { text: '', done: false } }] }
            : o,
        ),
      );
      const onUpdate = (r: Result) => updateColTurn(c.id, id, r);
      if (real) void realRun(requestOf(real, q, c.turns), onUpdate, failed);
      else
        simulate(
          { ...setup, kind: e.kind, item: e.key, temp: c.temp },
          e.item,
          q,
          c.turns.length,
          x,
          stepsOf(e.item),
          onUpdate,
        );
    }
  };

  const reset = () => {
    setTurns([]);
    setTryId(newId());
    setCols((v) => v.map((c) => ({ ...c, turns: [] })));
  };

  const pick = (e: Entry) => {
    if (e.kind === 'service') {
      pickService(e.id, svc?.id === e.id ? svc.edition : 'test');
      return;
    }
    setTurns([]);
    setTryId(newId());
    setSvc(undefined);
    setBase(undefined);
    const keepModel = runnableModels(options).some((m) => m.id === setup.model);
    setSetup({
      ...setup,
      kind: e.kind,
      item: e.key,
      model: e.kind === 'model' ? e.id : keepModel ? setup.model : defaultModel(options),
      datasets: [],
      instructions: isService ? '' : setup.instructions,
      op: e.kind === 'tool' && e.item ? (opsOf(e.item)[0] ?? '') : '',
    });
  };

  const restore = (tr: Try) => {
    if (mode === 'compare') setMode('single');
    adopt.current = false;
    if (tr.service) {
      if (tr.service.id !== svc?.id || tr.service.edition !== svc.edition) setBase(undefined);
      setSvc(tr.service);
    } else {
      setSvc(undefined);
      setBase(undefined);
    }
    setSetup(tr.setup);
    setTurns(tr.turns);
    setTryId(tr.id);
  };

  const onSaved = () => {
    adopt.current = true;
    if (svc) setSvc({ ...svc, edition: 'test' });
    setBaseRound((n) => n + 1);
    retry();
  };

  const makeService = async () => {
    if (!entry || !canManage) return;
    setMakeFailed(false);
    try {
      const template = await api.definitionTemplate(tenant, 'Service');
      const id = newDraftId();
      const made = serviceFromPlayground({
        template,
        tenant,
        draft: id,
        name: t('bench.newServiceName'),
        layout: fromTemplate(startTemplate).layout,
        tried: {
          setup: setupFor(setup, entry.id, options, undefined),
          instructions: setup.instructions,
          residency: undefined,
          addedBlocks: false,
          answerLanguage: false,
          compare: false,
          conversation: turns.length > 1,
        },
      });
      await api.quality.saveDraft(
        tenant,
        id,
        { definition: made.definition, files: made.files, revision: 0 },
        t('bench.newServiceReason'),
      );
      handOver(id, made.handover);
      navigate(`/services/${encodeURIComponent(id)}/setup`);
    } catch {
      setMakeFailed(true);
    }
  };

  const testSetsFor: PlaygroundTestSet[] = svc
    ? options.testSets.filter((s) => s.service === svc.id)
    : options.testSets;
  const propose = (turn: Turn) =>
    turn.r.runId
      ? async (set: PlaygroundTestSet) => {
          await api.playground.proposeTestCase(tenant, {
            task: turn.r.runId ?? '',
            question: turn.q,
            answer: turn.r.text,
            testSet: set.id,
            ...(svc ? { service: svc.id } : {}),
            origin: 'playground',
          });
        }
      : undefined;

  const onColScroll = (id: number) => {
    if (syncing.current) return;
    const src = colRefs.current[id];
    if (!src) return;
    syncing.current = true;
    for (const [k, el] of Object.entries(colRefs.current))
      if (el && Number(k) !== id) el.scrollTop = src.scrollTop;
    window.requestAnimationFrame(() => (syncing.current = false));
  };

  const llm = setup.kind === 'model' || setup.kind === 'technique';
  const withModel = setup.kind === 'knowledge' || setup.kind === 'skill';
  const marks = best(cols);
  const current = tries.find((tr) => tr.id === tryId);
  const lastTurn = turns[turns.length - 1];
  const sent = input || lastTurn?.q || '…';
  const bodies: PlaygroundRunRequest[] =
    mode === 'single'
      ? [singleSetup()].flatMap((s) => (s ? [requestOf(s, sent, turns)] : []))
      : cols.flatMap((c) => {
          const s = colSetup(c);
          return s ? [requestOf(s, sent, c.turns)] : [];
        });
  const simulatedOnly =
    mode === 'single' ? isSimulated(setup.kind) : cols.every((c) => !colSetup(c));

  const placeholder = t(
    setup.kind === 'knowledge'
      ? 'bench.ph_knowledge'
      : setup.kind === 'tool'
        ? 'bench.ph_tool'
        : setup.kind === 'rule'
          ? 'bench.ph_rule'
          : turns.length
            ? 'bench.ph_follow'
            : 'bench.ph_model',
  );

  const saveButton =
    isService && base && service ? (
      <SaveToTest
        api={api}
        tenant={tenant}
        base={base}
        setup={setup}
        options={options}
        canSave={canManage}
        needsRight={needsRight('manage-services', t)}
        onSaved={onSaved}
        x={x}
      />
    ) : null;

  const triesList = (
    <section className="wb-tries" aria-label={t('bench.history')}>
      <Button
        variant="tertiary"
        data-size="sm"
        aria-expanded={listOpen}
        className="wb-tries-toggle"
        onClick={() => setListOpen(!listOpen)}
      >
        <Icon icon={listOpen ? ChevronDownIcon : ChevronRightIcon} size={16} />
        {t('bench.history')}
        <span className="wb-muted">{tries.length}</span>
      </Button>
      {listOpen ? (
        tries.length ? (
          <ul>
            {[...tries.filter((tr) => tr.saved), ...tries.filter((tr) => !tr.saved)]
              .slice(0, 8)
              .map((tr) => (
                <li key={tr.id}>
                  <button
                    type="button"
                    aria-current={tr.id === tryId || undefined}
                    onClick={() => restore(tr)}
                  >
                    <span>{tr.turns[0]?.q}</span>
                    <span className="wb-muted">
                      {tr.saved ? `${t('bench.saved')} · ` : ''}
                      {tr.name}
                    </span>
                  </button>
                </li>
              ))}
          </ul>
        ) : (
          <p className="wb-muted wb-tries-empty">{t('bench.noTries')}</p>
        )
      ) : null}
    </section>
  );

  const modelSelect = (
    <Field data-size="sm">
      <Label htmlFor="wb-model">{t('bench.model')}</Label>
      <Select
        id="wb-model"
        value={setup.model}
        onChange={(e) => setSetup({ ...setup, model: e.target.value })}
      >
        {runnableModels(options).map((m) => (
          <Select.Option key={m.id} value={m.id}>
            {m.name}
          </Select.Option>
        ))}
      </Select>
    </Field>
  );

  const prototypeSliders = (compare: boolean) =>
    techniques ? (
      <>
        {llm && !compare ? (
          <Slider
            id="wb-temp"
            label={t('bench.temperature')}
            value={setup.temp}
            min={0}
            max={1}
            step={0.1}
            format={(v) => v.toFixed(1)}
            onChange={(v) => setSetup({ ...setup, temp: v })}
          />
        ) : null}
        {llm || withModel || compare ? (
          <>
            <Slider
              id="wb-max"
              label={t('bench.maxTokens')}
              value={setup.maxTokens}
              min={100}
              max={4000}
              step={100}
              onChange={(v) => setSetup({ ...setup, maxTokens: v })}
            />
            <Slider
              id="wb-topp"
              label={t('bench.topP')}
              value={setup.topP}
              min={0}
              max={1}
              step={0.05}
              format={(v) => v.toFixed(2)}
              onChange={(v) => setSetup({ ...setup, topP: v })}
            />
          </>
        ) : null}
      </>
    ) : null;

  const settingsFor = (compare: boolean) =>
    isService && service && svc ? (
      <>
        <ServiceSettings
          service={service}
          base={base}
          setup={setup}
          options={options}
          edition={svc.edition}
          onEdition={(edition) => {
            adopt.current = true;
            setBase(undefined);
            setSvc({ ...svc, edition });
          }}
          onChange={setSetup}
          techniques={techniques}
          x={x}
        />
        {baseFailed ? (
          <Alert data-color="danger" data-size="sm">
            {t('bench.serviceFailed')}
          </Alert>
        ) : base ? null : (
          <Loading label={t('bench.loadingService')} shape="detail" />
        )}
      </>
    ) : (
      <>
        {withModel && !compare ? modelSelect : null}
        {llm || withModel || compare ? (
          <Field data-size="sm">
            <Label htmlFor="wb-instr">{t('bench.instructions')}</Label>
            <Textarea
              id="wb-instr"
              rows={4}
              placeholder={t('bench.instructionsHint')}
              value={setup.instructions}
              onChange={(e) => setSetup({ ...setup, instructions: e.target.value })}
            />
          </Field>
        ) : null}
        {prototypeSliders(compare)}
        {setup.kind === 'tool' && entry?.item && !compare ? (
          <Field data-size="sm">
            <Label htmlFor="wb-op">{t('bench.operation')}</Label>
            <Select
              id="wb-op"
              value={setup.op}
              onChange={(e) => setSetup({ ...setup, op: e.target.value })}
            >
              {opsOf(entry.item).map((o) => (
                <Select.Option key={o} value={o}>
                  {o}
                </Select.Option>
              ))}
            </Select>
          </Field>
        ) : null}
      </>
    );

  const empty = (
    <div className="wb-empty">
      {entry ? <EntryIcon entry={entry} size={28} /> : null}
      <Heading level={2} data-size="xs">
        {t('bench.emptyTitle', { name: entry?.name ?? '' })}
      </Heading>
      {entry ? <p className="wb-muted">{entry.meta.join(' · ')}</p> : null}
      <ul className="wb-examples" aria-label={t('bench.examples')}>
        {examplesFor(setup.kind, x, service?.exampleQuestions).map((ex) => (
          <li key={ex}>
            <button type="button" onClick={() => send(ex)}>
              {ex}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  const after = lastTurn ? (
    isSimulated(setup.kind) ? (
      <SimulatedAfterRun
        items={items ?? []}
        turn={lastTurn}
        saved={!!current?.saved}
        onSave={() => toggleSaved(tryId)}
        x={x}
      />
    ) : (
      <AfterRun
        saved={!!current?.saved}
        onSave={() => toggleSaved(tryId)}
        testSets={testSetsFor}
        onPropose={lastTurn.r.error ? undefined : propose(lastTurn)}
        onMakeService={
          !isService && canManage && !lastTurn.r.error ? () => void makeService() : undefined
        }
        x={x}
      >
        {saveButton}
      </AfterRun>
    )
  ) : null;

  const canSend = !busy && !!input.trim() && (!isService || !!base);

  return (
    <div className="wb">
      <header className="wb-head">
        <Heading level={1} data-size="sm">
          {t('bench.title')}
        </Heading>
        <ToggleGroup data-size="sm" value={mode} onChange={setMode} aria-label={t('bench.mode')}>
          <ToggleGroup.Item value="single">{t('bench.single')}</ToggleGroup.Item>
          <ToggleGroup.Item value="compare">{t('bench.compare')}</ToggleGroup.Item>
        </ToggleGroup>
        <span className="wb-spacer" />
        <Button asChild variant="tertiary" data-size="sm">
          <a href="#/playground/frontend">{t('playground.tabFrontend')}</a>
        </Button>
        <Button variant="tertiary" data-size="sm" onClick={reset} disabled={busy}>
          {t('bench.newChat')}
        </Button>
        <Button variant="secondary" data-size="sm" onClick={() => setShowCode(true)}>
          {t('bench.showCode')}
        </Button>
      </header>

      <div className="wb-body">
        <aside className="wb-panel" aria-label={t('bench.settings')}>
          {mode === 'single' ? (
            <div className="wb-panel-group">
              <span className="wb-label">{t('bench.what')}</span>
              <Picker
                entries={entries}
                kinds={pickKinds}
                value={entry}
                onPick={pick}
                x={x}
                label={t('bench.what')}
              />
            </div>
          ) : null}
          {settingsFor(mode === 'compare')}
          {triesList}
        </aside>

        <section className="wb-main" aria-label={t('bench.conversation')}>
          {makeFailed ? (
            <Alert data-color="danger" data-size="sm">
              {t('bench.makeServiceFailed')}
            </Alert>
          ) : null}
          {mode === 'single' ? (
            <div className="wb-thread" ref={threadRef}>
              {turns.length ? (
                <Thread turns={turns} kind={setup.kind} x={x} after={after} />
              ) : (
                empty
              )}
            </div>
          ) : (
            <div className="wb-cols" style={{ ['--wb-cols' as string]: cols.length }}>
              {cols.map((c, n) => {
                const e = colEntry(c);
                const setCol = (next: Partial<Column>) =>
                  setCols(cols.map((o) => (o.id === c.id ? { ...o, ...next, turns: [] } : o)));
                return (
                  <section
                    key={c.id}
                    className="wb-col"
                    aria-label={t('bench.column', { n: n + 1 })}
                  >
                    <div className="wb-col-head">
                      <Picker
                        entries={compareEntries}
                        value={e}
                        kinds={compareKinds}
                        compact
                        onPick={(p) => setCol({ key: p.key })}
                        x={x}
                        label={t('bench.column', { n: n + 1 })}
                      />
                      {techniques && e && isSimulated(e.kind) ? (
                        <Slider
                          id={`wb-c${c.id}-temp`}
                          label={t('bench.tempShort')}
                          value={c.temp}
                          min={0}
                          max={1}
                          step={0.1}
                          format={(v) => v.toFixed(1)}
                          onChange={(v) =>
                            setCols(cols.map((o) => (o.id === c.id ? { ...o, temp: v } : o)))
                          }
                        />
                      ) : null}
                      {cols.length > 2 ? (
                        <Button
                          variant="tertiary"
                          data-size="sm"
                          icon
                          aria-label={t('bench.removeColumn', { n: n + 1 })}
                          onClick={() => setCols(cols.filter((o) => o.id !== c.id))}
                        >
                          <Icon icon={XMarkIcon} size={18} />
                        </Button>
                      ) : null}
                    </div>
                    <div
                      className="wb-col-body"
                      ref={(el) => {
                        colRefs.current[c.id] = el;
                      }}
                      onScroll={() => onColScroll(c.id)}
                    >
                      {c.turns.length ? (
                        <Thread
                          turns={c.turns}
                          kind={e?.kind ?? 'model'}
                          x={x}
                          marks={{
                            fastest: marks.fastest === c.id,
                            cheapest: marks.cheapest === c.id,
                          }}
                        />
                      ) : (
                        <p className="wb-muted wb-col-empty">{e ? e.meta.join(' · ') : ''}</p>
                      )}
                    </div>
                  </section>
                );
              })}
              {cols.length < 4 ? (
                <Button
                  variant="tertiary"
                  data-size="sm"
                  className="wb-addcol"
                  aria-label={t('bench.addColumn')}
                  onClick={() =>
                    setCols([
                      ...cols,
                      {
                        id: Math.max(0, ...cols.map((c) => c.id)) + 1,
                        key: cols[0]?.key ?? '',
                        temp: 0.8,
                        turns: [],
                      },
                    ])
                  }
                >
                  <Icon icon={PlusIcon} size={18} />
                </Button>
              ) : null}
            </div>
          )}

          {mode === 'compare' && (marks.fastest !== undefined || saveButton) ? (
            <div className="wb-summary" role="status">
              {cols.map((c) => {
                const e = colEntry(c);
                const m = c.turns[c.turns.length - 1]?.r.metrics;
                if (!m) return null;
                return (
                  <span key={c.id}>
                    <strong>{e?.name ?? ''}</strong> {x.sec(m.total)}
                    {m.price === undefined ? '' : ` · ${kr(m.price, x.en)} kr`}
                    {marks.fastest === c.id ? (
                      <Tag data-size="sm" data-color="success">
                        {t('bench.fastest')}
                      </Tag>
                    ) : null}
                    {marks.cheapest === c.id ? (
                      <Tag data-size="sm" data-color="success">
                        {t('bench.cheapest')}
                      </Tag>
                    ) : null}
                  </span>
                );
              })}
              {cols.some((c) => c.turns.length) ? saveButton : null}
            </div>
          ) : null}

          <form
            className="wb-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSend) send();
            }}
          >
            <Textarea
              rows={setup.kind === 'tool' || setup.kind === 'rule' ? 3 : 2}
              aria-label={t('bench.message')}
              placeholder={placeholder}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <div className="wb-composer-bar">
              <span className="wb-muted">{t('bench.sendHint')}</span>
              <Button type="submit" data-size="sm" aria-disabled={canSend ? undefined : true}>
                {t(setup.kind === 'tool' && mode === 'single' ? 'bench.call' : 'bench.send')}
              </Button>
            </div>
          </form>
        </section>
      </div>

      {showCode ? (
        <CodeDialog
          x={x}
          onClose={() => setShowCode(false)}
          note={
            simulatedOnly ? t('bench.codeSimulated') : techniques ? t('bench.codeNote') : undefined
          }
          code={(lang) => codeFor(bodies, tenant, lang)}
        />
      ) : null}
    </div>
  );
};
