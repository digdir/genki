import { Button, ToggleGroup } from '@digdir/designsystemet-react';
import { blockFixtures } from '@genai/contracts/block-fixtures';
import type { BlockState, RefBlockPayload } from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import { looksOf } from '../../api/design';
import { ThemedPreview, usePreviewTheme } from '../services/blocks/previewTheme';
import { RefBlock } from '@genai/ui-assembly';
import '@genai/ui-assembly/styles.css';
import '@genai/ui-blocks/styles.css';
import { CheckmarkIcon, ExclamationmarkTriangleIcon, MoonIcon, SunIcon } from '@navikt/aksel-icons';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useT, type T } from '../../i18n';
import { BuiltInPreview } from './BuiltInPreview';
import { selectionLabel } from './ClaudeHandoff';
import { WaitingTag } from './ConnectorStatus';
import { nameOf, partLabel, stateKey } from './labels';
import { backgroundOf, contrast, parseColor } from './contrast';
import {
  axesOf,
  lookStyle,
  lookValue,
  partTexts,
  familiesOf,
  partOfClass,
  partSelector,
  partVariables,
  strongerText,
  textOf,
  type LookManifest,
} from './look';
import {
  useStudio,
  type Pop,
  type Problem,
  type Selection,
  type StageView,
  type StudioContext,
} from './studio-context';
import {
  applyChanges,
  applyOps,
  changedOnly,
  emitSource,
  findNode,
  getIn,
  lineDiff,
  type Doc,
} from './studio-model';

const widthClass = { mobile: 'mobile', w1000: 'w1000', w1280: 'w1280' } as const;

const textKeysOf = (node: unknown): string[] => {
  const found: string[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      const t = (value as { t?: unknown }).t;
      if (typeof t === 'string') found.push(t);
      else for (const [k, v] of Object.entries(value)) if (k === 'text') walk(v);
    }
  };
  walk((node as { text?: unknown } | undefined)?.text);
  return found;
};

export const pickAt = (
  target: Element,
  ctx: Pick<StudioContext, 'kind' | 'builtIn' | 'manifest' | 'definition'>,
): Selection | null => {
  if (ctx.kind === 'look' && ctx.manifest) {
    for (let el: Element | null = target; el; el = el.parentElement) {
      for (const name of el.classList) {
        const part = partOfClass(name, ctx.builtIn);
        if (!part) continue;
        const vars = partVariables(ctx.manifest, ctx.builtIn, part);
        const own = vars.length > 0 || name.startsWith(`uib-${ctx.builtIn}-`);
        const texts = own ? partTexts(ctx.manifest, el.textContent ?? '') : [];
        if (vars.length || texts.length) return { kind: 'part', part, vars, texts };
      }
    }
    return null;
  }
  if (ctx.kind === 'block') {
    const el = target.closest('[data-node]');
    const id = el?.getAttribute('data-node');
    const node = id ? findNode(ctx.definition, id) : undefined;
    if (!node) return null;
    return {
      kind: 'node',
      id: node.id,
      type: node.type,
      texts: textKeysOf(getIn(ctx.definition, node.path)),
    };
  }
  return null;
};

const locate = (frame: HTMLElement, sel: Selection, builtIn: string) =>
  sel.kind === 'part'
    ? frame.querySelector(partSelector(builtIn, sel.part))
    : frame.querySelector(`[data-node="${CSS.escape(sel.id)}"]`);

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const sameBox = (a: Box | null, b: Box | null) => JSON.stringify(a) === JSON.stringify(b);

/** The outermost parts of the sample that belong to the element being edited. */
export const focusRoots = (
  app: Element,
  ctx: Pick<StudioContext, 'kind' | 'builtIn' | 'manifest'>,
): Element[] => {
  if (ctx.kind !== 'look') return [...app.querySelectorAll('.studio-zone')];
  const families = ctx.manifest ? familiesOf(ctx.manifest, ctx.builtIn) : new Set([ctx.builtIn]);
  const ours = (el: Element) =>
    [...el.classList].some((c) =>
      [...families].some((f) => c === `uib-${f}` || c.startsWith(`uib-${f}-`)),
    );
  const found = [...app.querySelectorAll('[class*="uib-"]')].filter(ours);
  return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
};

const focusBox = (app: HTMLElement, roots: Element[]): Box | null => {
  const at = app.getBoundingClientRect();
  const scale = app.offsetWidth ? at.width / app.offsetWidth : 1;
  const rects = roots.map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
  if (!rects.length || !scale) return null;
  const top = Math.min(...rects.map((r) => r.top));
  const left = Math.min(...rects.map((r) => r.left));
  return {
    top: (top - at.top) / scale,
    left: (left - at.left) / scale,
    width: (Math.max(...rects.map((r) => r.right)) - left) / scale,
    height: (Math.max(...rects.map((r) => r.bottom)) - top) / scale,
  };
};

const ElementFocus = () => {
  const ctx = useStudio();
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<Box | null>(null);
  const { kind, builtIn, manifest } = ctx;
  useEffect(() => {
    const app = ref.current?.parentElement;
    if (!app) return undefined;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = focusBox(app, focusRoots(app, { kind, builtIn, manifest }));
        setBox((before) => (sameBox(before, next) ? before : next));
      });
    };
    measure();
    const resized = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    resized?.observe(app);
    const changed = new MutationObserver(measure);
    changed.observe(app, { subtree: true, childList: true, attributes: true });
    return () => {
      cancelAnimationFrame(frame);
      resized?.disconnect();
      changed.disconnect();
    };
  }, [kind, builtIn, manifest]);
  return (
    <span
      ref={ref}
      className="studio-focus"
      aria-hidden="true"
      hidden={!box}
      data-inside={box && box.top < 24 ? 'true' : undefined}
      style={box ? { top: box.top, left: box.left, width: box.width, height: box.height } : {}}
    >
      <span className="studio-focus-name">{ctx.name}</span>
    </span>
  );
};

export const measureProblems = (
  frame: HTMLElement,
  state: BlockState,
  ctx: Pick<StudioContext, 'kind' | 'builtIn' | 'manifest' | 'definition'>,
): Problem[] => {
  if (ctx.kind !== 'look' || !ctx.manifest) return [];
  const manifest: LookManifest = ctx.manifest;
  const found = new Map<string, Problem>();
  const partIn = (el: Element) =>
    [...el.classList]
      .map((c) => partOfClass(c, ctx.builtIn))
      .find(
        (p) =>
          p !== undefined &&
          (el.classList.contains(`uib-${ctx.builtIn}-${p}`) ||
            partVariables(manifest, ctx.builtIn, p).length > 0),
      );
  for (const el of frame.querySelectorAll('[class*="uib-"]')) {
    const part = partIn(el);
    if (!part) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
    if (!own) continue;
    const color = parseColor(getComputedStyle(el).color);
    if (!color) continue;
    const ratio = contrast(color, backgroundOf(el));
    if (ratio >= 4.5) continue;
    const variable = partVariables(manifest, ctx.builtIn, part).find(
      (v) => manifest.variables[v]?.type === 'textColor',
    );
    const from = variable ? lookValue(ctx.definition, manifest, variable) : undefined;
    const id = variable ?? part;
    if (!found.has(id))
      found.set(id, {
        id,
        state,
        where: part.replace(/-/g, ' '),
        ratio,
        variable,
        from,
        to: from ? strongerText(from) : undefined,
        part,
      });
  }
  return [...found.values()];
};

const tabbable =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/** The element Tab reaches next beyond the sample, in the direction focus came from. */
export const stepPast = (sample: Element, from: Element) => {
  const forward = Boolean(from.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING);
  const outside = [...document.querySelectorAll<HTMLElement>(tabbable)].filter(
    (el) => !sample.contains(el) && el.tabIndex >= 0 && el.getClientRects().length > 0,
  );
  const side = outside.filter(
    (el) =>
      Boolean(sample.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) === forward,
  );
  return forward ? side[0] : side.at(-1);
};

const Frame = ({
  definition,
  state,
  dark,
  caption,
  live,
  frameRef,
  onClick,
  onDoubleClick,
}: {
  definition: Doc;
  state: BlockState;
  dark: boolean;
  caption?: ReactNode;
  live?: boolean;
  frameRef?: (el: HTMLDivElement | null) => void;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  onDoubleClick?: (e: MouseEvent<HTMLDivElement>) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const { locale } = useLocale();
  const theme = usePreviewTheme(ctx.api, ctx.tenant, ctx.app || undefined, !!ctx.app);
  const appName =
    ctx.detail.usedIn.find((u) => u.service === ctx.app)?.name ?? t('studio.appDigdir');
  const spec = (definition.spec ?? {}) as Record<string, unknown>;
  const look = ctx.kind === 'look' ? lookStyle(spec.look) : {};
  const render = ctx.detail.edition.render;
  const payload: RefBlockPayload | undefined = render
    ? {
        ...render,
        ...(spec.template ? { template: spec.template } : {}),
        ...(spec.texts ? { texts: spec.texts as RefBlockPayload['texts'] } : {}),
      }
    : undefined;
  const settings = Object.fromEntries(
    Object.entries(
      (getIn(definition, ['spec', 'props', 'properties']) as Record<
        string,
        { default?: unknown }
      >) ?? {},
    ).flatMap(([k, v]) =>
      typeof v.default === 'string' || typeof v.default === 'boolean' ? [[k, v.default]] : [],
    ),
  ) as Record<string, string | boolean>;
  return (
    <figure className="studio-figure" data-live={live ? 'true' : 'false'}>
      {caption ? <figcaption className="studio-cap">{caption}</figcaption> : null}
      <ThemedPreview theme={theme}>
        <div
          ref={frameRef}
          className="studio-app"
          data-width={widthClass[ctx.width]}
          data-color-scheme={dark ? 'dark' : 'light'}
          data-size="sm"
          style={look as CSSProperties}
          onFocusCapture={(e) => {
            if (!(e.target instanceof HTMLElement) || e.target === e.currentTarget) return;
            e.target.blur();
            for (const tip of document.querySelectorAll<HTMLElement>('.ds-tooltip[popover]'))
              tip.hidePopover?.();
            if (e.relatedTarget instanceof HTMLElement)
              stepPast(e.currentTarget, e.relatedTarget)?.focus();
          }}
          {...(onClick ? { onClickCapture: onClick } : {})}
          {...(onDoubleClick ? { onDoubleClickCapture: onDoubleClick } : {})}
        >
          {live ? <ElementFocus /> : null}
          <div className="studio-appbar" aria-hidden="true">
            <span className="studio-logo" />
            <b>{appName}</b>
            <span>{t('studio.testTag')}</span>
          </div>
          {ctx.kind === 'look' ? (
            <BuiltInPreview
              block={ctx.builtIn}
              zone={ctx.detail.zones[0] ?? 'main'}
              settings={{}}
              look="current"
              state={state}
              looks={looksOf(ctx.definition)}
            />
          ) : (
            <div className="studio-appbody">
              <div className="studio-chat" aria-hidden="true">
                <span className="studio-bubble">{t('studio.sampleQuestion')}</span>
                <span className="studio-answer">{t('studio.sampleAnswer')}</span>
                <span className="studio-askfake">{t('studio.sampleAsk')}</span>
              </div>
              <div className="studio-zone">
                {payload ? (
                  <RefBlock
                    payload={payload}
                    data={(state === 'filled' ? ctx.data : undefined) ?? blockFixtures[state] ?? {}}
                    state={state}
                    settings={settings}
                    locale={locale}
                    level={2}
                  />
                ) : (
                  <p>{t('design.noPreview')}</p>
                )}
              </div>
            </div>
          )}
        </div>
      </ThemedPreview>
    </figure>
  );
};

const dataLabel = (ctx: StudioContext, real: boolean, t: T) => {
  const picked = ctx.cases.find((c) => c.case === ctx.dataCase);
  if (picked) return picked.name;
  return real ? t('studio.dataReal', { name: appNameOf(ctx) }) : t('studio.dataExample');
};

export const Stage = ({
  prompt,
  onPrompt,
  onSend,
  onProblems,
  pop,
  onPop,
  real,
  onCompareDone,
  onComparePicture,
  onClaudeView,
}: {
  prompt: string;
  onPrompt: (prompt: string) => void;
  onSend: () => void;
  onProblems: (problems: Problem[]) => void;
  pop: Pop | null;
  onPop: (pop: Pop) => void;
  real: boolean;
  onCompareDone: () => void;
  onComparePicture: (picture: boolean) => void;
  onClaudeView: (before: boolean) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const stageRef = useRef<HTMLDivElement>(null);
  const frameEl = useRef<HTMLDivElement | null>(null);
  const frames = useRef(new Map<string, HTMLDivElement>());
  const [box, setBox] = useState<Box | null>(null);
  const review = ctx.claude?.phase === 'review' ? ctx.claude : undefined;
  const shownDefinition =
    review && !review.before
      ? applyOps(
          ctx.definition,
          applyChanges(
            ctx.definition,
            review.hunks.filter((h) => review.picked.includes(h.key)).flatMap((h) => h.changes),
          ),
        )
      : ctx.definition;
  const single: BlockState = ctx.view === 'all' ? 'filled' : ctx.view;

  useLayoutEffect(() => {
    const frame = frameEl.current;
    const stage = stageRef.current;
    const el = frame && ctx.selection ? locate(frame, ctx.selection, ctx.builtIn) : null;
    if (!el || !stage) {
      if (box) setBox(null);
      return;
    }
    const r = el.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const next = {
      top: r.top - s.top + stage.scrollTop,
      left: r.left - s.left + stage.scrollLeft,
      width: r.width,
      height: r.height,
    };
    if (!sameBox(box, next)) setBox(next);
  });

  const problemsKey = useRef('');
  useEffect(() => {
    const timer = setTimeout(() => {
      const found: Problem[] = [];
      const entries =
        ctx.view === 'all'
          ? [...frames.current.entries()]
          : frameEl.current
            ? [[single, frameEl.current] as const]
            : [];
      for (const [key, frame] of entries)
        found.push(...measureProblems(frame, key.split(':')[0] as BlockState, ctx));
      const key = JSON.stringify(found);
      if (key !== problemsKey.current) {
        problemsKey.current = key;
        onProblems(found);
      }
    }, 400);
    return () => clearTimeout(timer);
  });

  const select = (e: MouseEvent<HTMLDivElement>) => {
    if (!ctx.editable) return;
    e.preventDefault();
    e.stopPropagation();
    ctx.select(pickAt(e.target as Element, ctx));
  };
  const edit = (e: MouseEvent<HTMLDivElement>) => {
    if (!ctx.editable) return;
    e.preventDefault();
    const sel = pickAt(e.target as Element, ctx);
    ctx.select(sel);
    const key = sel?.texts[0];
    if (key) ctx.set({ editing: { key, value: textOf(ctx.definition, 'nb', key) } });
  };

  const stateButtons = [
    ...ctx.states.map((s, i) => ({
      value: s as StageView,
      label: t(stateKey[s]),
      key: String(i + 1),
      bad: ctx.problems.some((p) => p.state === s),
    })),
    {
      value: 'all' as StageView,
      label: t('studio.all'),
      key: String(ctx.states.length + 1),
      bad: false,
    },
  ];

  const compare = ctx.compare;
  const codeLines = compare
    ? changedOnly(lineDiff(emitSource(compare.definition), ctx.source))
    : [];

  return (
    <section className="studio-stagecol" aria-labelledby="studio-stage-h">
      <h2 id="studio-stage-h" className="visually-hidden">
        {t('studio.stageTitle', { name: ctx.name })}
      </h2>
      <div className="studio-stbar" role="toolbar" aria-label={t('studio.viewLabel')}>
        <ToggleGroup
          data-size="sm"
          variant="primary"
          aria-label={t('studio.stateLabel')}
          value={ctx.view}
          onChange={(v) => ctx.set({ view: v as StageView })}
        >
          {stateButtons.map((b) => (
            <ToggleGroup.Item
              key={b.value}
              value={b.value}
              title={t('studio.keyHint', { key: b.key })}
            >
              {b.label}
              {b.bad ? (
                <>
                  <span className="studio-dot" aria-hidden="true" />
                  <span className="visually-hidden">{t('studio.hasProblem')}</span>
                </>
              ) : null}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup>
        <span className="studio-pop-anchor">
          <Button
            variant="secondary"
            data-size="sm"
            aria-expanded={pop === 'app'}
            onClick={() => onPop('app')}
          >
            <span className="studio-sub">{t('studio.showIn')}</span>
            {ctx.detail.usedIn.find((u) => u.service === ctx.app)?.name ?? t('studio.appDigdir')}
          </Button>
          {pop === 'app' ? (
            <div className="studio-pop" role="dialog" aria-label={t('studio.showIn')}>
              {ctx.detail.usedIn.map((u) => (
                <button
                  key={u.service}
                  type="button"
                  className="studio-opt"
                  aria-pressed={ctx.app === u.service}
                  onClick={() => ctx.set({ app: u.service, pop: null })}
                >
                  <strong>{u.name}</strong>
                  <span className="studio-sub">
                    {t('studio.appOrgTheme', { org: ctx.tenantName })}
                  </span>
                </button>
              ))}
              <button
                type="button"
                className="studio-opt"
                aria-pressed={!ctx.detail.usedIn.some((u) => u.service === ctx.app)}
                onClick={() => ctx.set({ app: '', pop: null, real: false })}
              >
                <strong>{t('studio.appDigdir')}</strong>
                <span className="studio-sub">{t('studio.appNoTheme')}</span>
              </button>
              <a className="studio-opt" href="#/design/theme">
                <strong>{t('studio.editTheme', { org: ctx.tenantName })}</strong>
              </a>
            </div>
          ) : null}
        </span>
        <ToggleGroup
          data-size="sm"
          variant="primary"
          aria-label={t('studio.colourMode')}
          value={ctx.dark ? 'dark' : 'light'}
          onChange={(v) => ctx.set({ dark: v === 'dark' })}
        >
          <ToggleGroup.Item value="light" title={t('studio.lightKey')} icon>
            <SunIcon aria-hidden />
            <span className="visually-hidden">{t('design.light')}</span>
          </ToggleGroup.Item>
          <ToggleGroup.Item value="dark" title={t('studio.darkKey')} icon>
            <MoonIcon aria-hidden />
            <span className="visually-hidden">{t('design.dark')}</span>
          </ToggleGroup.Item>
        </ToggleGroup>
        <ToggleGroup
          data-size="sm"
          variant="primary"
          className="studio-wide-only"
          aria-label={t('studio.widthLabel')}
          value={ctx.width}
          onChange={(v) => ctx.set({ width: v as typeof ctx.width })}
        >
          <ToggleGroup.Item value="mobile">{t('studio.widthMobile')}</ToggleGroup.Item>
          <ToggleGroup.Item value="w1000">1000 px</ToggleGroup.Item>
          <ToggleGroup.Item value="w1280">1280 px</ToggleGroup.Item>
        </ToggleGroup>
        {ctx.kind === 'block' ? (
          <span className="studio-pop-anchor studio-wide-only">
            <Button
              variant="secondary"
              data-size="sm"
              aria-expanded={pop === 'data'}
              onClick={() => onPop('data')}
            >
              {dataLabel(ctx, real, t)}
            </Button>
            {pop === 'data' ? (
              <div className="studio-pop" role="dialog" aria-label={t('studio.data')}>
                <button
                  type="button"
                  className="studio-opt"
                  aria-pressed={!real && !ctx.dataCase}
                  onClick={() => ctx.set({ real: false, dataCase: null, pop: null })}
                >
                  <strong>{t('studio.dataExample')}</strong>
                  <span className="studio-sub">{t('studio.dataExampleHint')}</span>
                </button>
                <button
                  type="button"
                  className="studio-opt"
                  aria-pressed={real}
                  aria-disabled={!ctx.app || undefined}
                  onClick={() =>
                    ctx.app && ctx.set({ real: true, dataCase: null, pop: null, view: 'filled' })
                  }
                >
                  <strong>{t('studio.dataReal', { name: appNameOf(ctx) })}</strong>
                  <span className="studio-sub">{t('studio.dataRealHint')}</span>
                </button>
                {ctx.cases.map((c) => (
                  <button
                    key={c.case}
                    type="button"
                    className="studio-opt"
                    aria-pressed={!real && ctx.dataCase === c.case}
                    onClick={() =>
                      ctx.set({ real: false, dataCase: c.case, pop: null, view: c.state })
                    }
                  >
                    <strong>{c.name}</strong>
                    <span className="studio-sub">{t('studio.savedCase')}</span>
                  </button>
                ))}
                {ctx.canSaveCase ? (
                  <Button
                    variant="secondary"
                    data-size="sm"
                    onClick={() => ctx.set({ saveCase: true, pop: null })}
                  >
                    {t('studio.saveCase')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </span>
        ) : null}
        <span className="studio-grow" />
        <A11yChip open={pop === 'a11y'} onToggle={() => onPop('a11y')} />
      </div>

      <p className="studio-mobnote" role="note">
        {t('studio.mobileNote')}
      </p>

      {compare ? (
        <div className="studio-cmpbar">
          <strong>{t('studio.comparing', { version: compare.version })}</strong>
          <ToggleGroup
            data-size="sm"
            variant="primary"
            aria-label={t('studio.compareAs')}
            value={compare.picture ? 'picture' : 'code'}
            onChange={(v) => onComparePicture(v === 'picture')}
          >
            <ToggleGroup.Item value="picture">{t('studio.picture')}</ToggleGroup.Item>
            <ToggleGroup.Item value="code">{t('studio.code')}</ToggleGroup.Item>
          </ToggleGroup>
          <span className="studio-grow" />
          <Button variant="secondary" data-size="sm" onClick={onCompareDone}>
            {t('studio.done')}
          </Button>
        </div>
      ) : null}

      <div className="studio-stage" ref={stageRef}>
        {compare && !compare.picture ? (
          <div className="studio-diff" role="region" aria-label={t('studio.codeDiff')}>
            {codeLines.map((l, i) => (
              <div
                key={i}
                className="studio-ln"
                data-sign={l.sign === '+' ? 'add' : l.sign === '-' ? 'del' : 'same'}
              >
                {l.sign} {l.text}
              </div>
            ))}
          </div>
        ) : ctx.view === 'all' && !compare ? (
          ctx.states.flatMap((s) =>
            [false, true].map((dark) => {
              const key = `${s}:${dark ? 'dark' : 'light'}`;
              const bad = ctx.problems.filter((p) => p.state === s).length;
              return (
                <div key={key} className="studio-mini">
                  <Frame
                    definition={shownDefinition}
                    state={s}
                    dark={dark}
                    frameRef={(el) => {
                      if (el) frames.current.set(key, el);
                      else frames.current.delete(key);
                    }}
                    caption={
                      <>
                        <strong>{t(stateKey[s])}</strong>
                        <span className="studio-sub">
                          {dark ? t('design.dark') : t('design.light')}
                        </span>
                        {bad ? (
                          <span className="studio-badge">
                            {t('studio.problems', { count: bad })}
                          </span>
                        ) : null}
                        <span className="studio-grow" />
                        <Button
                          variant="secondary"
                          data-size="sm"
                          onClick={() => ctx.set({ view: s, dark })}
                        >
                          {t('studio.open')}
                        </Button>
                      </>
                    }
                  />
                </div>
              );
            }),
          )
        ) : (
          <>
            {compare ? (
              <Frame
                definition={compare.definition}
                state={single}
                dark={ctx.dark}
                caption={<strong>{t('design.version', { version: compare.version })}</strong>}
              />
            ) : null}
            <Frame
              definition={shownDefinition}
              state={single}
              dark={ctx.dark}
              live
              caption={compare ? <strong>{t('studio.now')}</strong> : undefined}
              frameRef={(el) => {
                frameEl.current = el;
              }}
              onClick={select}
              onDoubleClick={edit}
            />
          </>
        )}
        {box && ctx.selection && ctx.editable ? (
          <>
            <span
              className="studio-outline"
              aria-hidden="true"
              style={{
                top: box.top - 3,
                left: box.left - 3,
                width: box.width + 6,
                height: box.height + 6,
              }}
            />
            {ctx.editing ? (
              <InlineEdit box={box} />
            ) : (
              <Toolbar
                box={box}
                selection={ctx.selection}
                room={stageRef.current?.clientWidth ?? 0}
              />
            )}
          </>
        ) : null}
        {ctx.editable ? (
          <AskBar prompt={prompt} onPrompt={onPrompt} onSend={onSend} onClaudeView={onClaudeView} />
        ) : null}
      </div>
    </section>
  );
};

const appNameOf = (ctx: StudioContext) =>
  ctx.detail.usedIn.find((u) => u.service === ctx.app)?.name ?? '';

const sizePresets = [
  ['size.2', 'studio.tight'],
  ['size.3', 'studio.medium'],
  ['size.4', 'studio.airy'],
] as const;

const Toolbar = ({ box, selection, room }: { box: Box; selection: Selection; room: number }) => {
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const next = bar.current?.offsetWidth ?? 0;
    if (next !== width) setWidth(next);
  });
  const ctx = useStudio();
  const t = useT();
  const sizeVar =
    selection.kind === 'part' && ctx.manifest
      ? selection.vars.find((v) => ctx.manifest?.variables[v]?.type === 'size')
      : undefined;
  const current = sizeVar && ctx.manifest ? lookValue(ctx.definition, ctx.manifest, sizeVar) : '';
  const problem =
    selection.kind === 'part'
      ? ctx.problems.find((p) => p.part === selection.part && p.variable)
      : undefined;
  const axis = selection.kind === 'node' ? axesOf(ctx.definition)[0] : undefined;
  const ask = () => document.getElementById('studio-ask')?.focus();
  return (
    <div
      className="studio-ftb"
      role="toolbar"
      aria-label={selectionLabel(ctx, t)}
      ref={bar}
      style={{
        top: Math.max(0, box.top - 48),
        left: Math.max(0, Math.min(box.left - 4, room - width - 8)),
      }}
    >
      <span className="studio-ftb-name">{selectionLabel(ctx, t)}</span>
      {sizeVar
        ? sizePresets.map(([token, label]) => (
            <button
              key={token}
              type="button"
              aria-pressed={current === token}
              title={token}
              onClick={() =>
                ctx.apply(
                  [{ op: 'setField', path: ['spec', 'look', sizeVar], value: token }],
                  t('studio.logSpacing'),
                  'stage',
                )
              }
            >
              {t(label)}
            </button>
          ))
        : null}
      {axis
        ? axis.values.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={axis.value === value}
              onClick={() =>
                ctx.apply(
                  [
                    {
                      op: 'setField',
                      path: ['spec', 'template', 'variants', axis.name, 'default'],
                      value,
                    },
                  ],
                  nameOf(axis.name),
                  'stage',
                )
              }
            >
              {nameOf(value)}
            </button>
          ))
        : null}
      {selection.texts[0] ? (
        <button
          type="button"
          onClick={() =>
            ctx.set({
              editing: {
                key: selection.texts[0] ?? '',
                value: textOf(ctx.definition, 'nb', selection.texts[0] ?? ''),
              },
            })
          }
        >
          {t('studio.write')}
        </button>
      ) : null}
      {problem?.variable && problem.to ? (
        <button
          type="button"
          onClick={() =>
            ctx.apply(
              [
                {
                  op: 'setField',
                  path: ['spec', 'look', problem.variable ?? ''],
                  value: problem.to,
                },
              ],
              t('studio.logContrast'),
              'check',
            )
          }
        >
          {t('studio.fixContrast')}
        </button>
      ) : null}
      <span className="studio-ftb-sep" aria-hidden="true" />
      <button type="button" className="studio-ftb-claude" onClick={ask}>
        {t('studio.toClaude')}
      </button>
    </div>
  );
};

const InlineEdit = ({ box }: { box: Box }) => {
  const ctx = useStudio();
  const t = useT();
  const editing = ctx.editing;
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  if (!editing) return null;
  const commit = () => {
    if (editing.value !== textOf(ctx.definition, 'nb', editing.key))
      ctx.apply(
        [{ op: 'setText', lang: 'nb', key: editing.key, value: editing.value }],
        t('studio.logText'),
        'stage',
      );
    ctx.set({ editing: null });
  };
  return (
    <span
      className="studio-inline"
      style={{ top: box.top, left: box.left, width: Math.max(160, box.width) }}
    >
      <label htmlFor="studio-inline" className="visually-hidden">
        {t('studio.textNb', { key: editing.key })}
      </label>
      <input
        id="studio-inline"
        ref={ref}
        value={editing.value}
        onChange={(e) => ctx.set({ editing: { ...editing, value: e.target.value } })}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            ctx.set({ editing: null });
          }
        }}
      />
    </span>
  );
};

const A11yChip = ({ open, onToggle }: { open: boolean; onToggle: () => void }) => {
  const ctx = useStudio();
  const t = useT();
  const { locale } = useLocale();
  const count = ctx.problems.length;
  return (
    <span className="studio-pop-anchor">
      <Button
        variant="tertiary"
        data-size="sm"
        data-color={count ? 'warning' : 'success'}
        aria-expanded={open}
        onClick={onToggle}
      >
        {count ? <ExclamationmarkTriangleIcon aria-hidden /> : <CheckmarkIcon aria-hidden />}
        {count ? (
          t('studio.problems', { count })
        ) : (
          <span className="studio-cmdlabel">{t('design.a11y')}</span>
        )}
      </Button>
      {open ? (
        <div
          className="studio-pop studio-pop-end studio-pop-wide"
          role="dialog"
          aria-label={t('design.a11y')}
        >
          <h3 className="studio-poph">{t('studio.a11yAll')}</h3>
          {count === 0 ? <p className="studio-ok">{t('studio.a11yNone')}</p> : null}
          {ctx.problems.map((p) => (
            <div key={p.id} className="studio-pop-row studio-pop-col">
              <span>
                <strong>{p.part ? partLabel(t, p.part) : p.where}:</strong>{' '}
                {t('studio.a11yRatio', {
                  ratio: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
                    p.ratio,
                  ),
                })}
              </span>
              {p.from && p.to ? (
                <span className="studio-sub studio-mono">
                  {t('studio.a11yDetail', { from: p.from, to: p.to })}
                </span>
              ) : null}
              <span className="studio-row">
                <Button
                  variant="secondary"
                  data-size="sm"
                  onClick={() => {
                    ctx.set({ view: p.state, pop: null });
                    if (p.part && ctx.manifest)
                      ctx.select({
                        kind: 'part',
                        part: p.part,
                        vars: partVariables(ctx.manifest, ctx.builtIn, p.part),
                        texts: [],
                      });
                  }}
                >
                  {t('studio.show')}
                </Button>
                {p.variable && p.to && ctx.editable ? (
                  <Button
                    data-size="sm"
                    onClick={() =>
                      ctx.apply(
                        [{ op: 'setField', path: ['spec', 'look', p.variable ?? ''], value: p.to }],
                        t('studio.logContrast'),
                        'check',
                      )
                    }
                  >
                    {t('studio.fixContrast')}
                  </Button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </span>
  );
};

const AskBar = ({
  prompt,
  onPrompt,
  onSend,
  onClaudeView,
}: {
  prompt: string;
  onPrompt: (prompt: string) => void;
  onSend: () => void;
  onClaudeView: (before: boolean) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const claude = ctx.claude;
  return (
    <div className="studio-ask">
      <div className="studio-askbox">
        {claude?.phase === 'review' ? (
          <div className="studio-askrow">
            <span className="studio-pin" aria-hidden="true">
              ✦
            </span>
            <span className="studio-grow">{t('studio.newFromClaudeHint')}</span>
            <ToggleGroup
              data-size="sm"
              variant="primary"
              aria-label={t('studio.view')}
              value={claude.before ? 'before' : 'after'}
              onChange={(v) => onClaudeView(v === 'before')}
            >
              <ToggleGroup.Item value="before">{t('studio.before')}</ToggleGroup.Item>
              <ToggleGroup.Item value="after">{t('studio.after')}</ToggleGroup.Item>
            </ToggleGroup>
          </div>
        ) : null}
        {claude?.phase === 'waiting' ? (
          <div className="studio-askrow" role="status">
            <WaitingTag picked={claude.picked} />
            <span className="studio-grow">«{claude.text}»</span>
          </div>
        ) : null}
        <div className="studio-askrow">
          <span className="studio-ctx" title={t('studio.ctxHint')}>
            ✦ {selectionLabel(ctx, t)}
          </span>
          <label htmlFor="studio-ask" className="visually-hidden">
            {t('studio.askLabel')}
          </label>
          <input
            id="studio-ask"
            value={prompt}
            maxLength={4000}
            placeholder={t('studio.askPlaceholder')}
            onChange={(e) => onPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && prompt.trim()) {
                e.preventDefault();
                onSend();
              }
            }}
          />
          <Button
            data-size="sm"
            variant={prompt.trim() ? 'primary' : 'secondary'}
            onClick={() =>
              prompt.trim() ? onSend() : document.getElementById('studio-ask')?.focus()
            }
          >
            {t('studio.sendToClaude')}
          </Button>
        </div>
      </div>
    </div>
  );
};
