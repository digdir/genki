import { blockFixtures } from '@genai/contracts/block-fixtures';
import type { RefBlockPayload } from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import { RefBlock } from '@genai/ui-assembly';
import { useEffect, useRef, useState } from 'react';
import { useT, type T } from '../../i18n';
import { nameOf } from './labels';
import { axesOf, checkLook, checkTemplate, type CheckMessages } from './look';
import { useStudio, type CodeTab } from './studio-context';
import { parseSource, setIn, type Doc, type SourceProblem } from './studio-model';

export const checkMessages = (t: T, name: string): CheckMessages => ({
  notToken: (value, example) => t('studio.errNotToken', { value, example }),
  noVariable: (variable) => t('studio.errNoVariable', { name, variable }),
  fixed: (variable) => t('studio.errFixed', { variable }),
  noText: (key) => t('studio.errNoText', { name, key }),
  noNode: (id) => t('studio.errNoNode', { id }),
  identity: (field) => t('studio.errIdentity', { field }),
});

export const checkSource = (
  text: string,
  base: Doc,
  ctx: { kind: string; manifest: Parameters<typeof checkLook>[2] | undefined },
  say: CheckMessages,
  t: T,
): { definition: Doc } | { problems: SourceProblem[] } => {
  const parsed = parseSource(text);
  if (!parsed.ok)
    return {
      problems: parsed.problems.map((p) => ({
        line: p.line,
        message:
          p.message === 'tab'
            ? t('studio.errTab')
            : p.message === 'not-a-map'
              ? t('studio.errNotMap')
              : p.message,
      })),
    };
  const problems =
    ctx.kind === 'look' && ctx.manifest
      ? checkLook(base, parsed.definition, ctx.manifest, text, say)
      : checkTemplate(base, parsed.definition, text, say);
  return problems.length ? { problems } : { definition: parsed.definition };
};

const Matrix = () => {
  const ctx = useStudio();
  const t = useT();
  const { locale } = useLocale();
  const axes = axesOf(ctx.definition);
  const [rows, cols] = axes;
  if (!rows) return <span className="studio-mxh">{t('studio.noVariants')}</span>;
  const colValues = cols ? cols.values : [''];
  const render = ctx.detail.edition.render;
  const spec = (ctx.definition.spec ?? {}) as Record<string, unknown>;
  const unstyled = axes.filter((a) => !a.styled).map((a) => a.name);
  const cell = (row: string, col: string) => {
    let def = setIn(
      ctx.definition,
      ['spec', 'template', 'variants', rows.name, 'default'],
      row,
    ) as Doc;
    if (cols) def = setIn(def, ['spec', 'template', 'variants', cols.name, 'default'], col) as Doc;
    return def;
  };
  return (
    <div className="studio-mxwrap">
      <span className="studio-mxh">
        {t('studio.matrixHead', {
          count: rows.values.length * colValues.length,
          rows: rows.name,
          cols: cols?.name ?? '',
        })}
      </span>
      {unstyled.length ? (
        <div className="studio-cerr">{t('studio.unstyled', { names: unstyled.join(', ') })}</div>
      ) : null}
      {axes.length > 2 ? <span className="studio-mxh">{t('studio.matrixTwo')}</span> : null}
      {rows.values.map((row) => (
        <div key={row} className="studio-mxrow">
          {colValues.map((col) => {
            const current = rows.value === row && (!cols || cols.value === col);
            const def = cell(row, col);
            const payload: RefBlockPayload | undefined = render
              ? {
                  ...render,
                  template: (def.spec as Record<string, unknown>).template,
                  ...(spec.texts ? { texts: spec.texts as RefBlockPayload['texts'] } : {}),
                }
              : undefined;
            return (
              <button
                key={`${row}-${col}`}
                type="button"
                className="studio-mxcell"
                aria-pressed={current}
                onClick={() =>
                  ctx.apply(
                    [
                      {
                        op: 'setField',
                        path: ['spec', 'template', 'variants', rows.name, 'default'],
                        value: row,
                      },
                      ...(cols
                        ? [
                            {
                              op: 'setField' as const,
                              path: ['spec', 'template', 'variants', cols.name, 'default'],
                              value: col,
                            },
                          ]
                        : []),
                    ],
                    t('studio.logMatrix'),
                    'code',
                  )
                }
              >
                <span className="studio-mxh">
                  {[
                    `${nameOf(rows.name)}: ${nameOf(row)}`,
                    cols ? `${nameOf(cols.name)}: ${nameOf(col)}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span
                  className="studio-mxel"
                  data-color-scheme={ctx.dark ? 'dark' : 'light'}
                  aria-hidden="true"
                >
                  {payload ? (
                    <RefBlock
                      payload={payload}
                      data={blockFixtures.filled ?? {}}
                      state="filled"
                      settings={{}}
                      locale={locale}
                      level={3}
                    />
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
};

const Variables = () => {
  const ctx = useStudio();
  const t = useT();
  const [q, setQ] = useState('');
  const manifest = ctx.manifest;
  if (!manifest) return null;
  const own = (ctx.definition.spec as { look?: Record<string, string> } | undefined)?.look ?? {};
  const names = Object.keys(manifest.variables).filter(
    (n) => !q.trim() || n.includes(q.trim().toLowerCase()),
  );
  return (
    <div className="studio-mxwrap">
      <span className="studio-mxh">
        {t('studio.varsHead', {
          name: ctx.name,
          vars: Object.keys(manifest.variables).length,
          texts: Object.keys(manifest.texts).length,
        })}
      </span>
      <label htmlFor="studio-varq" className="visually-hidden">
        {t('studio.varSearch')}
      </label>
      <input
        id="studio-varq"
        className="studio-cin"
        placeholder={t('studio.varSearchHint')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="studio-vtable">
        {names.slice(0, 80).map((n) => (
          <div key={n} className="studio-vrow" data-set={own[n] ? 'true' : 'false'}>
            <span>{n.replace(`--genai-${ctx.builtIn}-`, '')}</span>
            <span className="studio-vt">{manifest.variables[n]?.type}</span>
            <span>{own[n] ?? manifest.variables[n]?.default}</span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const CodePane = ({
  tab,
  onTab,
  onSource,
}: {
  tab: CodeTab;
  onTab: (tab: CodeTab) => void;
  onSource: (text: string, definition: Doc | undefined) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const [text, setText] = useState(ctx.source);
  const [problems, setProblems] = useState<SourceProblem[]>([]);
  const mine = useRef(ctx.source);
  useEffect(() => {
    if (ctx.source !== mine.current) {
      mine.current = ctx.source;
      setText(ctx.source);
      setProblems([]);
    }
  }, [ctx.source]);
  const change = (next: string) => {
    setText(next);
    const result = checkSource(next, ctx.saved, ctx, checkMessages(t, ctx.name), t);
    if ('problems' in result) {
      setProblems(result.problems);
      return;
    }
    setProblems([]);
    mine.current = next;
    onSource(next, result.definition);
  };
  const tabs: { value: CodeTab; label: string; show: boolean }[] = [
    { value: 'source', label: t('studio.tabSource'), show: true },
    { value: 'matrix', label: t('studio.tabMatrix'), show: ctx.kind === 'block' },
    {
      value: 'variables',
      label: t('studio.tabVariables', { count: Object.keys(ctx.manifest?.variables ?? {}).length }),
      show: ctx.kind === 'look',
    },
    { value: 'data', label: t('studio.tabData'), show: true },
  ];
  const shown = tabs.find((x) => x.value === tab && x.show) ? tab : 'source';
  const lines = text.split('\n').length;
  const data = ctx.data ?? blockFixtures.filled;
  return (
    <section className="studio-codecol studio-wide-only" aria-labelledby="studio-code-h">
      <h2 id="studio-code-h" className="visually-hidden">
        {t('studio.code')}
      </h2>
      <div className="studio-ctabs" role="group" aria-label={t('studio.codeView')}>
        {tabs
          .filter((x) => x.show)
          .map((x) => (
            <button
              key={x.value}
              type="button"
              aria-pressed={shown === x.value}
              onClick={() => onTab(x.value)}
            >
              {x.label}
            </button>
          ))}
        <span className="studio-path">{`${ctx.detail.id} · block/spec.yaml`}</span>
      </div>
      {shown === 'source' ? (
        <>
          {problems.length ? (
            <div className="studio-cerr" aria-live="polite">
              {problems
                .slice(0, 3)
                .map((p) => t('studio.errLine', { line: p.line, message: p.message }))
                .join(' ')}{' '}
              {t('studio.lastValid')}
            </div>
          ) : (
            <div className="studio-cok">{t('studio.inSync')}</div>
          )}
          <div className="studio-editor">
            <div className="studio-gut" aria-hidden="true">
              {Array.from({ length: lines }, (_, i) => (
                <span key={i}>{i + 1}</span>
              ))}
            </div>
            <label htmlFor="studio-src" className="visually-hidden">
              {t('studio.sourceOf', { name: ctx.name })}
            </label>
            <textarea
              id="studio-src"
              className="studio-src"
              spellCheck={false}
              readOnly={!ctx.editable}
              value={text}
              rows={Math.max(20, lines)}
              onChange={(e) => change(e.target.value)}
            />
          </div>
        </>
      ) : null}
      {shown === 'matrix' ? <Matrix /> : null}
      {shown === 'variables' ? <Variables /> : null}
      {shown === 'data' ? <pre className="studio-pre">{JSON.stringify(data, null, 2)}</pre> : null}
      {ctx.claude?.phase === 'waiting' ? (
        <div className="studio-term">{t('studio.termWaiting')}</div>
      ) : null}
      {ctx.claude?.phase === 'review' ? (
        <div className="studio-term">
          <span className="studio-term-p">{t('studio.newFromClaude')} ›</span> {ctx.claude.text}
          <span className="studio-term-dim">
            {t('studio.termReview', {
              element: ctx.claude.element,
              from: ctx.claude.from,
              to: ctx.claude.to,
              count: ctx.claude.hunks.length,
            })}
          </span>
        </div>
      ) : null}
    </section>
  );
};
