import { Button } from '@digdir/designsystemet-react';
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockDetail, BlockState } from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import {
  ArrowUndoIcon,
  ArrowRedoIcon,
  ChevronLeftIcon,
  ChevronDownIcon,
} from '@navikt/aksel-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import { lookOf } from '../../api/design';
import { navigate, useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { useFocusMode, useRights } from '../../Shell';
import { ErrorState, Loading } from '../../states';
import { AdjustPanel } from './AdjustPanel';
import { ClaudeMenu, sendToClaude, useClaudeAnswer } from './ClaudeHandoff';
import { CodePane } from './CodePane';
import { useConnection } from './ConnectorStatus';
import { axesOf, type LookManifest } from './look';
import { titleOf } from './naming';
import { Palette, type Command } from './Palette';
import { Crumbs } from './parts';
import { Problems } from './Problems';
import { Stage } from './Stage';
import {
  Studio,
  type Claude,
  type CodeTab,
  type Kind,
  type Pop,
  type Problem,
  type Selection,
  type StageView,
  type StudioContext,
  type StudioUi,
  type Toast,
} from './studio-context';
import {
  applyToHistory,
  getIn,
  redoHistory,
  replaceInHistory,
  setIn,
  startHistory,
  undoHistory,
  type Doc,
  type History,
  type Op,
  type Origin,
} from './studio-model';
import { IssueDialog, SaveCaseDialog, StudioToast } from './StudioDialogs';
import { EditionsMenu, UseMenu } from './Versions';
import { nameOf, stateKey } from './labels';

const lookStates: BlockState[] = ['filled', 'empty', 'loading', 'error'];
const stateOrder: BlockState[] = ['filled', 'empty', 'loading', 'error', 'partial', 'disabled'];

export const stagesOf = (kind: Kind, declared: readonly BlockState[]) =>
  kind === 'look' ? lookStates : stateOrder.filter((s) => s === 'filled' || declared.includes(s));

export const kindOf = (detail: Pick<BlockDetail, 'tier'>): Kind =>
  detail.tier === 'built-in' ? 'look' : detail.tier === 'declarative' ? 'block' : 'code';

const builtInOf = (detail: BlockDetail) =>
  ((detail.edition.definition.spec as { builtIn?: string } | undefined)?.builtIn ??
    detail.id) as string;

const manifestOf = (detail: BlockDetail) =>
  (detail as BlockDetail & { lookManifest?: LookManifest }).lookManifest;

const freshLook = (tenant: string, detail: BlockDetail, builtIn: string): Doc => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant, id: builtIn, name: detail.title.nb ?? builtIn },
  spec: {
    tier: 'built-in',
    builtIn,
    title: detail.title,
    zones: detail.zones,
    sharing: 'organisation',
    look: {},
    texts: {},
  },
});

interface Loaded {
  detail: BlockDetail;
  own: BlockDetail | undefined;
}

const loadElement = async (
  api: ApiClient,
  tenant: string,
  publisher: string,
  id: string,
  signal: AbortSignal,
): Promise<Loaded> => {
  const detail = await api.design.detail(tenant, publisher, id, undefined, signal);
  if (detail.tier !== 'built-in' || publisher === tenant) return { detail, own: undefined };
  const builtIn = builtInOf(detail);
  const found = (await api.design.list(tenant, signal)).find(
    (b) => b.publisher === tenant && b.tier === 'built-in' && lookOf(b) === builtIn,
  );
  const own = found
    ? await api.design.detail(tenant, tenant, found.id, undefined, signal).catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 404) return undefined;
        throw e;
      })
    : undefined;
  return { detail, own };
};

export const BlockStudio = ({
  api,
  tenant,
  tenantName,
  publisher,
  id,
}: ScreenProps & { publisher: string; id: string }) => {
  const t = useT();
  useFocusMode();
  const [state, retry] = useAsync(
    (signal) => loadElement(api, tenant, publisher, id, signal),
    [api, tenant, publisher, id],
    { keepPreviousFor: `${tenant}/${publisher}/${id}` },
  );
  const last = useRef<{ key: string; data: Loaded } | null>(null);
  const key = `${tenant}/${publisher}/${id}`;
  if (state.status === 'ready') last.current = { key, data: state.data };
  const kept = last.current?.key === key ? last.current.data : undefined;
  if (state.status === 'error' && kept)
    return (
      <Editor
        api={api}
        tenant={tenant}
        tenantName={tenantName}
        loaded={kept}
        refresh={retry}
        loadError={state.error}
      />
    );
  if (state.status !== 'ready')
    return (
      <div className="design-page">
        <Crumbs items={[{ label: t('design.title'), href: '#/design' }]} />
        {state.status === 'loading' ? (
          <Loading label={t('design.loading')} shape="detail" onRetry={retry} />
        ) : (
          <ErrorState error={state.error} onRetry={retry} />
        )}
      </div>
    );
  return (
    <Editor api={api} tenant={tenant} tenantName={tenantName} loaded={state.data} refresh={retry} />
  );
};

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

const Editor = ({
  api,
  tenant,
  tenantName,
  loaded,
  refresh,
  loadError,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  loaded: Loaded;
  refresh: () => void;
  loadError?: unknown;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const manage = useRights().has('manage-services');
  const base = loaded.detail;
  const kind = kindOf(base);
  const builtIn = kind === 'look' ? builtInOf(base) : '';
  const shown = loaded.own ?? base;
  const manifest = manifestOf(base) ?? manifestOf(shown);
  const name = titleOf(base.title, locale);
  const editable = manage && kind !== 'code' && (kind === 'look' || base.origin === 'own');
  const startDoc = useMemo(
    () =>
      kind === 'look' && !loaded.own && base.publisher !== tenant
        ? freshLook(tenant, base, builtIn)
        : shown.edition.definition,
    [kind, loaded.own, base, tenant, builtIn, shown],
  );
  const [saved, setSaved] = useState<{ definition: Doc; version: number }>(() => ({
    definition: startDoc,
    version: kind === 'look' && !loaded.own && base.publisher !== tenant ? 0 : shown.latest.version,
  }));
  const [history, setHistory] = useState<History>(() => startHistory(startDoc));
  const [selection, setSelection] = useState<Selection | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [claude, setClaude] = useState<Claude | null>(null);
  const {
    connection,
    refresh: refreshConnection,
    ended: connectionEnded,
  } = useConnection(api, tenant);
  const [compare, setCompare] = useState<StudioContext['compare']>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [madeNow, setMadeNow] = useState(false);
  const [savedAt, setSavedAt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const [ui, setUi] = useState<StudioUi>({
    view: 'filled',
    dark: false,
    width: 'w1280',
    app: base.usedIn[0]?.service ?? '',
    real: false,
    dataCase: null,
    saveCase: false,
    pop: null,
    code: false,
    codeTab: 'source',
    palette: false,
    editing: null,
    issue: false,
    prompt: '',
  });
  const set = useCallback((patch: Partial<StudioUi>) => setUi((u) => ({ ...u, ...patch })), []);
  const definition = history.draft.definition;
  const ownLatest =
    kind === 'look' && !loaded.own && base.publisher !== tenant ? 0 : shown.latest.version;
  const nextVersion = Math.max(saved.version, ownLatest) + 1;
  const dirty = JSON.stringify(definition) !== JSON.stringify(saved.definition);
  const states = stagesOf(
    kind,
    ((definition.spec as { states?: BlockState[] } | undefined)?.states ?? []) as BlockState[],
  );

  const [real] = useAsync(
    async (signal): Promise<BlockData | undefined> =>
      ui.real && ui.app
        ? (await api.design.realAnswers(tenant, ui.app, 1, signal)).data[0]?.data
        : undefined,
    [api, tenant, ui.real, ui.app],
  );
  const ownElement = kind !== 'look' && base.publisher === tenant && manage;
  const [caseList, reloadCases] = useAsync(
    (signal) => (ownElement ? api.design.cases(tenant, base.id, signal) : Promise.resolve([])),
    [api, tenant, base.id, ownElement],
  );
  const cases = caseList.status === 'ready' ? caseList.data : [];
  const picked = cases.find((c) => c.case === ui.dataCase);
  const realData = ui.real && real.status === 'ready' ? real.data : undefined;
  const data = picked ? picked.data : realData;

  const apply = useCallback((ops: Op[], label: string, origin: Origin) => {
    setHistory((h) => applyToHistory(h, ops, label, origin));
    setMadeNow(false);
  }, []);
  const undo = () => setHistory(undoHistory);
  const redo = () => setHistory(redoHistory);
  const say = (next: Toast) => setToast(next);

  const changeLabels = history.past
    .slice(savedAt)
    .map((e) => e.label)
    .filter((l, i, all) => all.indexOf(l) === i);

  const save = async () => {
    if (!dirty || !editable || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      const own = loaded.own ?? (base.publisher === tenant ? base : undefined);
      const files =
        own && saved.version > 0 ? await api.design.files(tenant, own.id, saved.version) : {};
      const latest = (loaded.own ?? base).sharing;
      const keepsSharing =
        kind !== 'look' &&
        getIn(definition, ['spec', 'sharing']) === getIn(saved.definition, ['spec', 'sharing']);
      const result = await api.design.save(
        keepsSharing ? (setIn(definition, ['spec', 'sharing'], latest) as Doc) : definition,
        files,
        t('studio.saveReason', { version: nextVersion, changes: changeLabels.join(', ') || name }),
      );
      setSaved({ definition, version: result.version });
      setSavedAt(history.past.length);
      setMadeNow(true);
      say({ text: t('studio.madeEdition', { version: result.version }) });
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  };

  const codeSaved = (version: number) => {
    setSaved({ definition, version });
    say({ text: t('studio.madeEdition', { version }) });
    setMadeNow(true);
    refresh();
  };

  const setSource = (text: string, next: Doc | undefined) => {
    setHistory((h) =>
      next
        ? replaceInHistory(h, { definition: next, source: text }, t('studio.logCode'), 'code')
        : h,
    );
  };

  const answered = useCallback(
    (next: Claude) => {
      setClaude(next);
      refresh();
    },
    [refresh],
  );
  useClaudeAnswer(api, tenant, claude, answered, setError, setClaude);

  const ctx: StudioContext = {
    api,
    tenant,
    tenantName,
    detail: loaded.own ?? base,
    kind,
    builtIn,
    manifest,
    name,
    editable,
    definition,
    source: history.draft.source,
    saved: saved.definition,
    version: saved.version,
    dirty,
    view: ui.view,
    states,
    dark: ui.dark,
    width: ui.width,
    app: ui.app,
    data,
    selection,
    editing: ui.editing,
    problems,
    claude,
    connection,
    connectionEnded,
    compare,
    set,
    apply,
    select: (next) => {
      setSelection(next);
      set({ editing: null });
    },
    toast: say,
    refresh,
    cases,
    dataCase: picked ? picked.case : null,
    canSaveCase: ownElement && realData !== undefined,
  };

  const askClaude = () => {
    set({ pop: null });
    document.getElementById('studio-ask')?.focus();
  };

  const send = async () => {
    const text = ui.prompt.trim();
    if (!text) return;
    try {
      const sent = await sendToClaude(ctx, text, t);
      setClaude(sent);
      set({ prompt: '' });
    } catch (e) {
      setError(e);
    }
  };

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyRef.current = (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'k') {
      e.preventDefault();
      set({ palette: !ui.palette });
      return;
    }
    if (ui.palette) return;
    if (mod && key === 's') {
      e.preventDefault();
      void save();
      return;
    }
    if (mod && key === 'e' && kind !== 'code') {
      e.preventDefault();
      set({ code: !ui.code });
      return;
    }
    if (mod && key === 'j') {
      e.preventDefault();
      askClaude();
      return;
    }
    if (typing(e.target)) return;
    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod) return;
    if (key === 'escape') {
      setSelection(null);
      setCompare(null);
      set({ pop: null, editing: null });
      return;
    }
    const n = Number.parseInt(key, 10);
    if (n >= 1 && n <= states.length) set({ view: states[n - 1] as StageView });
    else if (n === states.length + 1) set({ view: 'all' });
    else if (key === 'd') set({ dark: !ui.dark });
    else if (key === 'm') set({ width: ui.width === 'mobile' ? 'w1280' : 'mobile' });
  };
  useEffect(() => {
    const listen = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  const commands: Command[] = [
    ...axisCommands(ctx),
    ...states.map((s, i) => ({
      label: t('studio.cmdState', { state: t(stateKey[s]) }),
      hint: String(i + 1),
      run: () => set({ view: s }),
    })),
    { label: t('studio.cmdAll'), hint: String(states.length + 1), run: () => set({ view: 'all' }) },
    { label: t('studio.cmdDark'), hint: 'D', run: () => set({ dark: true }) },
    { label: t('studio.cmdLight'), hint: 'D', run: () => set({ dark: false }) },
    { label: t('studio.cmdMobile'), hint: 'M', run: () => set({ width: 'mobile' }) },
    { label: t('studio.cmdWide'), hint: 'M', run: () => set({ width: 'w1280' }) },
    ...base.usedIn.map((u) => ({
      label: t('studio.cmdShowIn', { name: u.name }),
      run: () => set({ app: u.service }),
    })),
    ...(kind !== 'code'
      ? [
          {
            label: ui.code ? t('studio.cmdHideCode') : t('studio.cmdShowCode'),
            hint: '⌘E',
            run: () => set({ code: !ui.code }),
          },
        ]
      : []),
    ...(editable
      ? [
          { label: t('studio.sendToClaude'), hint: '⌘J', run: askClaude },
          {
            label: t('studio.makeEdition', { version: nextVersion }),
            hint: '⌘S',
            run: () => void save(),
          },
        ]
      : []),
    { label: t('studio.useInService'), run: () => set({ pop: 'use' }) },
    { label: t('studio.undo'), hint: '⌘Z', run: undo },
    { label: t('studio.redo'), hint: '⇧⌘Z', run: redo },
    { label: t('studio.needsCode'), run: () => set({ issue: true }) },
    { label: t('studio.theme'), run: () => navigate('/design/theme') },
  ];

  const showSave = editable && dirty;
  const showUse = !dirty && madeNow;
  const togglePop = (pop: Pop) => set({ pop: ui.pop === pop ? null : pop });

  return (
    <Studio.Provider value={ctx}>
      <div className="studio" data-code={ui.code && kind !== 'code' ? 'on' : 'off'}>
        <header className="studio-top">
          <a className="ds-button" data-variant="tertiary" data-size="sm" href="#/design">
            <ChevronLeftIcon aria-hidden />
            <span className="studio-wide-only">{t('design.title')}</span>
          </a>
          <h1 className="studio-name">{name}</h1>
          <span className="studio-pop-anchor">
            <Button
              variant="secondary"
              data-size="sm"
              aria-expanded={ui.pop === 'history'}
              onClick={() => togglePop('history')}
            >
              {saved.version
                ? t('studio.editionsLabel', { version: saved.version })
                : t('studio.editionsNone')}
              <ChevronDownIcon aria-hidden />
            </Button>
            {ui.pop === 'history' ? (
              <EditionsMenu
                onCompare={(version, def) => {
                  setCompare({ version, definition: def, picture: true });
                  set({ pop: null, view: ui.view === 'all' ? 'filled' : ui.view });
                }}
                onStartFrom={(version, def) => {
                  apply(
                    [
                      {
                        op: 'setField',
                        path: ['spec'],
                        value: {
                          ...(def.spec as Doc),
                          sharing: getIn(definition, ['spec', 'sharing']),
                        },
                      },
                    ],
                    t('studio.logStartFrom', { version }),
                    'panel',
                  );
                  set({ pop: null });
                  say({ text: t('studio.startedFrom', { version }), undo: true });
                }}
              />
            ) : null}
          </span>
          <span className="studio-origin studio-wide-only">{originText(ctx, t)}</span>
          <span className="studio-grow" />
          {showSave ? (
            <span className="studio-dirty studio-wide-only" role="status">
              {t('studio.draftChanges', { count: changeLabels.length || 1 })}
            </span>
          ) : null}
          <Button
            variant="tertiary"
            data-size="sm"
            icon
            className="studio-wide-only"
            aria-label={t('studio.undoKey')}
            title={t('studio.undoKey')}
            aria-disabled={history.past.length === 0 || undefined}
            onClick={undo}
          >
            <ArrowUndoIcon aria-hidden />
          </Button>
          <Button
            variant="tertiary"
            data-size="sm"
            icon
            className="studio-wide-only"
            aria-label={t('studio.redoKey')}
            title={t('studio.redoKey')}
            aria-disabled={history.future.length === 0 || undefined}
            onClick={redo}
          >
            <ArrowRedoIcon aria-hidden />
          </Button>
          <Button
            variant="tertiary"
            data-size="sm"
            className="studio-wide-only"
            onClick={() => set({ palette: true })}
          >
            <span className="studio-cmdlabel">{t('studio.commands')}</span>{' '}
            <kbd className="studio-kbd">⌘K</kbd>
          </Button>
          {kind !== 'code' ? (
            <Button
              variant="secondary"
              data-size="sm"
              className="studio-wide-only"
              aria-pressed={ui.code}
              title={t('studio.codeKey')}
              onClick={() => set({ code: !ui.code })}
            >
              {t('studio.code')}
            </Button>
          ) : null}
          {editable ? (
            <span className="studio-pop-anchor studio-wide-only">
              <Button
                variant="secondary"
                data-size="sm"
                aria-expanded={ui.pop === 'claude'}
                onClick={() => {
                  if (ui.pop !== 'claude') refreshConnection();
                  togglePop('claude');
                }}
              >
                <span
                  aria-hidden
                  className="studio-claude-dot"
                  data-on={connection?.authorized ?? false}
                />
                {connection === undefined
                  ? 'Claude'
                  : connection.authorized
                    ? t('studio.claudeOn')
                    : t('studio.claudeOff')}
              </Button>
              {ui.pop === 'claude' ? (
                <ClaudeMenu
                  connection={connection}
                  onAsk={askClaude}
                  onWeb={() => {
                    setClaude({ phase: 'web' });
                    set({ pop: null });
                  }}
                  onConnect={() => {
                    setClaude({ phase: 'connect' });
                    set({ pop: null });
                  }}
                />
              ) : null}
            </span>
          ) : null}
          {showSave ? (
            <Button
              data-size="sm"
              className="studio-wide-only"
              title="⌘S"
              aria-disabled={saving || undefined}
              onClick={() => void save()}
            >
              {saving ? t('design.saving') : t('studio.makeEdition', { version: nextVersion })}
            </Button>
          ) : null}
          {saved.version > 0 ? (
            <span className="studio-pop-anchor">
              <Button
                variant={showUse ? 'primary' : 'secondary'}
                data-size="sm"
                aria-expanded={ui.pop === 'use'}
                onClick={() => togglePop('use')}
              >
                {showUse ? t('studio.useInService') : t('studio.inUse')}
                {!showUse ? (
                  <span className="studio-sub studio-wide-only">{liveLine(ctx, t)}</span>
                ) : null}
              </Button>
              {ui.pop === 'use' ? <UseMenu version={saved.version} onChanged={refresh} /> : null}
            </span>
          ) : null}
        </header>
        {(error ?? loadError) ? (
          <div className="studio-error">
            <Problems error={error ?? loadError} />
          </div>
        ) : null}
        <div className="studio-body">
          <Stage
            prompt={ui.prompt}
            onPrompt={(prompt) => set({ prompt })}
            onSend={() => void send()}
            onProblems={setProblems}
            pop={ui.pop}
            onPop={togglePop}
            real={ui.real}
            onCompareDone={() => setCompare(null)}
            onComparePicture={(picture) => compare && setCompare({ ...compare, picture })}
            onClaudeView={(before) =>
              claude?.phase === 'review' && setClaude({ ...claude, before })
            }
          />
          {ui.code && kind !== 'code' ? (
            <CodePane
              tab={ui.codeTab}
              onTab={(codeTab: CodeTab) => set({ codeTab })}
              onSource={setSource}
            />
          ) : null}
          <AdjustPanel
            log={history.past.slice(-5).reverse()}
            onClaude={setClaude}
            onNeedCode={() => set({ issue: true })}
            onAsk={askClaude}
            {...(manage ? { onCodeSaved: codeSaved } : {})}
          />
        </div>
        {ui.palette ? (
          <Palette commands={commands} onClose={() => set({ palette: false })} />
        ) : null}
        {ui.issue ? <IssueDialog onClose={() => set({ issue: false })} /> : null}
        {ui.saveCase && realData ? (
          <SaveCaseDialog
            from={realData}
            onClose={() => set({ saveCase: false })}
            onSaved={(saved) => {
              set({ saveCase: false, real: false, dataCase: saved.case, view: 'filled' });
              say({ text: t('studio.caseSaved', { name: saved.name }) });
              reloadCases();
            }}
          />
        ) : null}
        {toast ? (
          <StudioToast
            toast={toast}
            onUndo={() => {
              undo();
              setToast(null);
            }}
            onClose={() => setToast(null)}
          />
        ) : null}
      </div>
    </Studio.Provider>
  );
};

const axisCommands = (ctx: StudioContext): Command[] =>
  ctx.kind === 'block' && ctx.editable
    ? axesOf(ctx.definition).flatMap((axis) =>
        axis.values.map((value) => ({
          label: `${nameOf(axis.name)}: ${nameOf(value)}`,
          run: () =>
            ctx.apply(
              [
                {
                  op: 'setField',
                  path: ['spec', 'template', 'variants', axis.name, 'default'],
                  value,
                },
              ],
              nameOf(axis.name),
              'keyboard',
            ),
        })),
      )
    : [];

const originText = (ctx: StudioContext, t: ReturnType<typeof useT>) =>
  ctx.kind === 'look'
    ? t('studio.originLook')
    : ctx.detail.origin === 'own'
      ? ctx.kind === 'block'
        ? t('studio.originOwn')
        : t('studio.originCode')
      : t('design.sharedFrom', { org: ctx.detail.publisherName });

const liveLine = (ctx: StudioContext, t: ReturnType<typeof useT>) =>
  ctx.detail.usedIn
    .map((u) =>
      u.inUse === undefined
        ? t('studio.usedNotLive', { name: u.name })
        : t('studio.usedLive', { name: u.name, version: u.inUse }),
    )
    .join(' · ');
