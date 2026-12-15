import {
  Button,
  Details,
  Field,
  Heading,
  Input,
  Label,
  Paragraph,
  Switch,
  Tag,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import { CopyButton } from '../../components/CopyButton';
import { useT, type PlainKey, type T } from '../../i18n';
import { CancelRequest, OpenClaude } from './ClaudeHandoff';
import { CodeBundle } from './CodeBundle';
import { ConnectClaude } from './ConnectClaude';
import { WaitingTag } from './ConnectorStatus';
import { axesOf, lookTokens, lookValue, propSettings, textOf, type LookManifest } from './look';
import { nameOf, nodeLabel, partLabel, variableLabel } from './labels';
import { zoneKey } from './naming';
import { useStudio, type Claude } from './studio-context';
import {
  applyChanges,
  findNode,
  getIn,
  templateNodes,
  type Doc,
  type Entry,
  type Op,
  type Path,
} from './studio-model';
import { Archive, Sharing } from './Versions';

const originKey: Record<Entry['origin'], PlainKey> = {
  stage: 'studio.fromStage',
  panel: 'studio.fromPanel',
  code: 'studio.fromCode',
  claude: 'studio.fromClaude',
  keyboard: 'studio.fromKeyboard',
  check: 'studio.fromCheck',
};

const TextField = ({
  id,
  label,
  value,
  onCommit,
}: {
  id: string;
  label: string;
  value: string;
  onCommit: (value: string) => void;
}) => {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const commit = () => {
    if (draft !== undefined && draft !== value) onCommit(draft);
    setDraft(undefined);
  };
  return (
    <Field data-size="sm">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        value={draft ?? value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
      />
    </Field>
  );
};

const Head = ({ title, onDone, aside }: { title: string; onDone?: () => void; aside?: string }) => {
  const t = useT();
  return (
    <div className="studio-ph">
      <div className="studio-ph-title">
        <Heading level={2} data-size="2xs" id="studio-panel-h">
          {title}
        </Heading>
        {aside ? <span className="studio-sub">{aside}</span> : null}
      </div>
      {onDone ? (
        <Button variant="tertiary" data-size="sm" onClick={onDone}>
          {t('studio.done')}
        </Button>
      ) : null}
    </div>
  );
};

const Texts = ({ keys }: { keys: string[] }) => {
  const ctx = useStudio();
  const t = useT();
  if (keys.length === 0) return null;
  return (
    <div className="studio-sec">
      <span className="studio-lbl">{t('design.texts')}</span>
      {keys.map((key) =>
        (['nb', 'en'] as const).map((lang) => (
          <TextField
            key={`${key}-${lang}`}
            id={`studio-text-${lang}-${key}`}
            label={t(lang === 'nb' ? 'studio.textNb' : 'studio.textEn', {
              key: partLabel(t, key.split('.').at(-1) ?? key),
            })}
            value={textOf(ctx.definition, lang, key)}
            onCommit={(value) =>
              ctx.apply([{ op: 'setText', lang, key, value }], t('studio.logText'), 'panel')
            }
          />
        )),
      )}
    </div>
  );
};

const TokenPick = ({
  id,
  label,
  value,
  options,
  hint,
  onPick,
  onReset,
}: {
  id: string;
  label: string;
  value: string;
  options: string[];
  hint?: string;
  onPick: (value: string) => void;
  onReset?: () => void;
}) => {
  const t = useT();
  return (
    <div className="studio-fld">
      <label htmlFor={id}>{label}</label>
      <div className="studio-row">
        <select
          id={id}
          className="studio-select studio-mono"
          value={value}
          onChange={(e) => onPick(e.target.value)}
        >
          {options.includes(value) ? null : <option value={value}>{value}</option>}
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        {onReset ? (
          <Button variant="tertiary" data-size="sm" onClick={onReset}>
            {t('studio.default')}
          </Button>
        ) : null}
      </div>
      {hint ? <span className="studio-sub studio-mono">{hint}</span> : null}
    </div>
  );
};

const LookPart = ({
  manifest,
  part,
  vars,
  texts,
}: {
  manifest: LookManifest;
  part: string;
  vars: string[];
  texts: string[];
}) => {
  const ctx = useStudio();
  const t = useT();
  const own = (getIn(ctx.definition, ['spec', 'look']) as Record<string, string> | undefined) ?? {};
  const problem = ctx.problems.find((p) => p.variable && vars.includes(p.variable));
  const set = (name: string, value?: string) =>
    ctx.apply(
      [{ op: 'setField', path: ['spec', 'look', name], ...(value ? { value } : {}) }],
      variableLabel(t, name, ctx.builtIn),
      'panel',
    );
  return (
    <>
      {problem?.variable && problem.to ? (
        <div className="studio-sec">
          <div className="studio-prob">
            <strong>{t('studio.lowContrast')}</strong>
            <span>
              {t('studio.a11yRatio', { ratio: problem.ratio.toFixed(1).replace('.', ',') })}
            </span>
            <Button data-size="sm" onClick={() => set(problem.variable ?? '', problem.to)}>
              {t('studio.fixContrast')}
            </Button>
          </div>
        </div>
      ) : null}
      <Texts keys={texts} />
      {vars.length ? (
        <div className="studio-sec">
          <span className="studio-lbl">{t('studio.lookTitle')}</span>
          {vars.map((name) => {
            const declared = manifest.variables[name];
            if (!declared || declared.type === 'fixed') return null;
            return (
              <TokenPick
                key={name}
                id={`studio-var-${name}`}
                label={variableLabel(t, name, ctx.builtIn, part)}
                value={lookValue(ctx.definition, manifest, name)}
                options={lookTokens[declared.type]}
                hint={name}
                onPick={(value) => set(name, value)}
                {...(own[name] ? { onReset: () => set(name) } : {})}
              />
            );
          })}
        </div>
      ) : null}
    </>
  );
};

const nodeLookKeys = [
  ['gap', 'size'],
  ['padding', 'size'],
  ['radius', 'radius'],
] as const;

const NodePart = ({ id, texts }: { id: string; texts: string[] }) => {
  const ctx = useStudio();
  const t = useT();
  const node = findNode(ctx.definition, id);
  if (!node) return null;
  const look =
    (getIn(ctx.definition, [...node.path, 'look']) as Record<string, string> | undefined) ?? {};
  const shown = nodeLookKeys.filter(
    ([key]) => key in look || node.type === 'card' || node.type === 'stack',
  );
  return (
    <>
      <Axes />
      <Texts keys={texts} />
      {shown.length ? (
        <div className="studio-sec">
          <span className="studio-lbl">{t('studio.lookTitle')}</span>
          {shown.map(([key, type]) => (
            <TokenPick
              key={key}
              id={`studio-node-${id}-${key}`}
              label={t(`studio.look_${key}` as PlainKey)}
              value={look[key] ?? ''}
              options={['', ...lookTokens[type]]}
              onPick={(value) =>
                ctx.apply(
                  [
                    {
                      op: 'setField',
                      path: [...node.path, 'look', key],
                      ...(value ? { value } : {}),
                    },
                  ],
                  t(`studio.look_${key}` as PlainKey),
                  'panel',
                )
              }
            />
          ))}
        </div>
      ) : null}
    </>
  );
};

const Axes = () => {
  const ctx = useStudio();
  const t = useT();
  const axes = axesOf(ctx.definition);
  if (axes.length === 0) return null;
  return (
    <div className="studio-sec">
      {axes.map((axis) => (
        <div key={axis.name} className="studio-fld">
          <span className="studio-lbl" id={`studio-axis-${axis.name}`}>
            {nameOf(axis.name)}
          </span>
          <ToggleGroup
            data-size="sm"
            variant="secondary"
            aria-labelledby={`studio-axis-${axis.name}`}
            value={axis.value}
            onChange={(value) =>
              ctx.apply(
                [
                  {
                    op: 'setField',
                    path: ['spec', 'template', 'variants', axis.name, 'default'],
                    value,
                  },
                ],
                nameOf(axis.name),
                'panel',
              )
            }
          >
            {axis.values.map((v) => (
              <ToggleGroup.Item key={v} value={v}>
                {nameOf(v)}
                {v === axis.value ? (
                  <>
                    {' '}
                    <span className="studio-deftag">{t('studio.defaultTag')}</span>
                  </>
                ) : null}
              </ToggleGroup.Item>
            ))}
          </ToggleGroup>
          {!axis.styled ? <span className="studio-sub">{t('studio.noApply')}</span> : null}
        </div>
      ))}
    </div>
  );
};

const Props = () => {
  const ctx = useStudio();
  const t = useT();
  const props = propSettings(ctx.definition);
  if (props.length === 0) return null;
  const set = (name: string, value: unknown, label: string) =>
    ctx.apply(
      [{ op: 'setField', path: ['spec', 'props', 'properties', name, 'default'], value }],
      label,
      'panel',
    );
  return (
    <div className="studio-sec">
      <span className="studio-lbl">{t('design.props')}</span>
      {props.map((p) => {
        const label = p.label ?? nameOf(p.name);
        if (p.type === 'boolean')
          return (
            <Switch
              key={p.name}
              data-size="sm"
              label={label}
              position="end"
              checked={p.value === true}
              onChange={() => set(p.name, p.value !== true, label)}
            />
          );
        if (p.type === 'integer' || p.type === 'number') {
          const n = typeof p.value === 'number' ? p.value : (p.minimum ?? 0);
          return (
            <div key={p.name} className="studio-row studio-spread">
              <span>{label}</span>
              <span className="studio-step">
                <button
                  type="button"
                  aria-label={t('studio.decrease', { name: label })}
                  aria-disabled={(p.minimum !== undefined && n <= p.minimum) || undefined}
                  onClick={() =>
                    (p.minimum === undefined || n > p.minimum) && set(p.name, n - 1, label)
                  }
                >
                  −
                </button>
                <span>{n}</span>
                <button
                  type="button"
                  aria-label={t('studio.increase', { name: label })}
                  aria-disabled={(p.maximum !== undefined && n >= p.maximum) || undefined}
                  onClick={() =>
                    (p.maximum === undefined || n < p.maximum) && set(p.name, n + 1, label)
                  }
                >
                  +
                </button>
              </span>
            </div>
          );
        }
        if (p.choices)
          return (
            <div key={p.name} className="studio-fld">
              <span className="studio-lbl" id={`studio-prop-${p.name}`}>
                {label}
              </span>
              <ToggleGroup
                data-size="sm"
                variant="secondary"
                aria-labelledby={`studio-prop-${p.name}`}
                value={String(p.value ?? '')}
                onChange={(v) => set(p.name, v, label)}
              >
                {p.choices.map((c) => (
                  <ToggleGroup.Item key={c} value={c}>
                    {nameOf(c)}
                  </ToggleGroup.Item>
                ))}
              </ToggleGroup>
            </div>
          );
        return (
          <TextField
            key={p.name}
            id={`studio-prop-${p.name}`}
            label={label}
            value={String(p.value ?? '')}
            onCommit={(v) => set(p.name, v, label)}
          />
        );
      })}
    </div>
  );
};

const Waiting = ({
  claude,
  onClaude,
  onNeedCode,
}: {
  claude: Extract<Claude, { phase: 'waiting' }>;
  onClaude: (c: Claude | null) => void;
  onNeedCode: () => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const sentence = t('studio.fetchSentence');
  return (
    <>
      <div className="studio-ph">
        <Heading level={2} data-size="2xs" id="studio-panel-h">
          {t('studio.requestTitle')}
        </Heading>
        <WaitingTag picked={claude.picked} />
      </div>
      <div className="studio-sec">
        <div className="studio-cmsg">«{claude.text}»</div>
        <span className="studio-sub">
          {t('studio.requestFor', {
            selection: claude.selection,
            name: ctx.name,
            version: claude.base,
          })}
        </span>
      </div>
      <div className="studio-sec">
        <span>{t('studio.fetchInClaude')}</span>
        <div className="studio-row">
          <code className="studio-say">{sentence}</code>
          <CopyButton text={sentence} label={t('studio.copy')} />
        </div>
        <div className="studio-row">
          <OpenClaude prompt={claude.prompt} />
        </div>
        <details className="studio-more">
          <summary>{t('studio.prompt')}</summary>
          <pre className="studio-hand">{claude.prompt}</pre>
        </details>
        <details className="studio-more">
          <summary>{t('studio.whatClaudeGets')}</summary>
          <Paragraph data-size="sm">
            {t('studio.whatClaudeGetsBody', { org: ctx.tenantName })}
          </Paragraph>
        </details>
      </div>
      {ctx.kind === 'look' ? (
        <div className="studio-sec">
          <span>{t('studio.lookLimit', { name: ctx.name })}</span>
          <Button variant="secondary" data-size="sm" onClick={onNeedCode}>
            {t('studio.needsCode')}
          </Button>
        </div>
      ) : null}
      <div className="studio-sec">
        <CancelRequest
          onDone={() => {
            void ctx.api.design.dropHandoff(ctx.tenant);
            onClaude(null);
          }}
        />
      </div>
    </>
  );
};

const hunkName = (t: T, key: string, node?: { type: string; id: string }) =>
  node ? nodeLabel(t, node.type, node.id) : nameOf(key.split('.').slice(1).join(' ') || key);

const Review = ({
  claude,
  onClaude,
}: {
  claude: Extract<Claude, { phase: 'review' }>;
  onClaude: (c: Claude | null) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const picked = claude.hunks.filter((h) => claude.picked.includes(h.key));
  const end = () => {
    void ctx.api.design.dropHandoff(ctx.tenant);
    onClaude(null);
  };
  return (
    <>
      <div className="studio-ph">
        <span className="studio-pin" aria-hidden="true">
          ✦
        </span>
        <Heading level={2} data-size="2xs" id="studio-panel-h">
          {t('studio.newFromClaude')}
        </Heading>
        <Tag data-size="sm" data-color="success">
          {t('studio.stateDone')}
        </Tag>
      </div>
      <div className="studio-sec">
        <span className="studio-sub">
          {t('studio.answerTo', { text: claude.text, selection: claude.selection })}
        </span>
        <span className="studio-sub">{t('studio.onlyAsked')}</span>
        {claude.hunks.map((h, i) => {
          const warn = claude.warned.includes(h.key);
          return (
            <label key={h.key} className="studio-chg" data-warn={warn ? 'true' : 'false'}>
              <input
                type="checkbox"
                checked={claude.picked.includes(h.key)}
                onChange={() =>
                  onClaude({
                    ...claude,
                    picked: claude.picked.includes(h.key)
                      ? claude.picked.filter((k) => k !== h.key)
                      : [...claude.picked, h.key],
                  })
                }
              />
              <span className="studio-pop-col">
                <span className="studio-row">
                  <span className="studio-pin">{i + 1}</span>
                  <strong>{hunkName(t, h.key, h.node)}</strong>
                </span>
                {warn ? (
                  <span className="studio-warn">{t('studio.hunkWarn')}</span>
                ) : (
                  <span className="studio-sub">
                    {t('studio.hunkChanges', { count: h.changes.length })}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      <div className="studio-sec studio-row">
        <Button
          aria-disabled={picked.length === 0 || undefined}
          onClick={() => {
            if (picked.length === 0) return;
            ctx.apply(
              applyChanges(
                ctx.definition,
                picked.flatMap((h) => h.changes),
              ),
              t('studio.logClaude'),
              'claude',
            );
            end();
          }}
        >
          {t('studio.applyClaude', { picked: picked.length, total: claude.hunks.length })}
        </Button>
        <Button variant="secondary" onClick={end}>
          {t('studio.discard')}
        </Button>
      </div>
    </>
  );
};

const groups: [PlainKey, Path][] = [
  ['design.texts', ['spec', 'texts']],
  ['studio.lookTitle', ['spec', 'look']],
  ['design.props', ['spec', 'props']],
  ['studio.variants', ['spec', 'template', 'variants']],
];

const nested = new Set(['children', 'items', 'then', 'else']);

export const ownFields = (node: unknown): Record<string, unknown> =>
  node && typeof node === 'object' && !Array.isArray(node)
    ? Object.fromEntries(Object.entries(node).filter(([k]) => !nested.has(k)))
    : {};

const Compare = ({ version, old }: { version: number; old: Doc }) => {
  const ctx = useStudio();
  const t = useT();
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const nodes = templateNodes(ctx.definition).filter((n) => n.path.length <= 7);
  const rows: { key: string; name: string; changed: boolean; ops: Op[] }[] = [
    ...groups
      .filter(
        ([, path]) => getIn(old, path) !== undefined || getIn(ctx.definition, path) !== undefined,
      )
      .map(([label, path]) => ({
        key: path.join('.'),
        name: t(label),
        changed: !same(getIn(old, path), getIn(ctx.definition, path)),
        ops: [{ op: 'setField' as const, path, value: getIn(old, path) }],
      })),
    ...nodes.map((n) => {
      const before = findNode(old, n.id);
      const was = ownFields(before ? getIn(old, before.path) : undefined);
      const now = ownFields(getIn(ctx.definition, n.path));
      const keys = [...new Set([...Object.keys(was), ...Object.keys(now)])];
      return {
        key: n.id,
        name: nodeLabel(t, n.type, n.id),
        changed: !same(was, now),
        ops: before
          ? keys.map((k) => ({
              op: 'setField' as const,
              path: [...n.path, k],
              ...(was[k] === undefined ? {} : { value: was[k] }),
            }))
          : [],
      };
    }),
  ];
  return (
    <>
      <Head title={t('studio.diffFrom', { version })} />
      <div className="studio-sec">
        <span className="studio-sub">{t('studio.restoreHint')}</span>
        {rows.map((r) => (
          <div key={r.key} className="studio-chg studio-row">
            <strong className="studio-grow">{r.name}</strong>
            {r.changed && r.ops.length && ctx.editable ? (
              <Button
                variant="secondary"
                data-size="sm"
                onClick={() => ctx.apply(r.ops, t('studio.logRestore', { version }), 'panel')}
              >
                {t('studio.restore', { version })}
              </Button>
            ) : (
              <span className="studio-sub">
                {r.changed ? t('studio.changed') : t('studio.same')}
              </span>
            )}
          </div>
        ))}
      </div>
    </>
  );
};

const Web = ({ onAsk, onClose }: { onAsk: () => void; onClose: () => void }) => {
  const t = useT();
  return (
    <>
      <Head title={t('studio.claudeWeb')} onDone={onClose} />
      <div className="studio-sec">
        <ol className="studio-nlist">
          <li>{t('studio.webStep1')}</li>
          <li>{t('studio.webStep2')}</li>
          <li>{t('studio.webStep3')}</li>
          <li>{t('studio.webStep4')}</li>
        </ol>
        <Button data-size="sm" onClick={onAsk}>
          {t('studio.writeRequest')}
        </Button>
      </div>
    </>
  );
};

export const AdjustPanel = ({
  log,
  onClaude,
  onNeedCode,
  onAsk,
  onCodeSaved,
}: {
  log: Entry[];
  onClaude: (claude: Claude | null) => void;
  onNeedCode: () => void;
  onAsk: () => void;
  onCodeSaved?: (version: number) => void;
}) => {
  const ctx = useStudio();
  const t = useT();
  const claude = ctx.claude;
  const sel = ctx.selection;
  let body;
  if (claude?.phase === 'waiting')
    body = <Waiting claude={claude} onClaude={onClaude} onNeedCode={onNeedCode} />;
  else if (claude?.phase === 'review') body = <Review claude={claude} onClaude={onClaude} />;
  else if (claude?.phase === 'web') body = <Web onAsk={onAsk} onClose={() => onClaude(null)} />;
  else if (claude?.phase === 'connect')
    body = (
      <>
        <Head title={t('studio.claudeCode')} onDone={() => onClaude(null)} />
        <div className="studio-sec">
          <ConnectClaude
            api={ctx.api}
            tenant={ctx.tenant}
            tenantName={ctx.tenantName}
            connection={ctx.connection}
            onEnded={ctx.connectionEnded}
          />
        </div>
      </>
    );
  else if (ctx.compare)
    body = <Compare version={ctx.compare.version} old={ctx.compare.definition} />;
  else if (sel && ctx.editable)
    body = (
      <>
        <Head
          title={nameOf(
            sel.kind === 'part' ? partLabel(t, sel.part) : nodeLabel(t, sel.type, sel.id),
          )}
          onDone={() => ctx.select(null)}
        />
        {sel.kind === 'part' && ctx.manifest ? (
          <LookPart manifest={ctx.manifest} part={sel.part} vars={sel.vars} texts={sel.texts} />
        ) : sel.kind === 'node' ? (
          <NodePart id={sel.id} texts={sel.texts} />
        ) : null}
      </>
    );
  else
    body = (
      <>
        <Head title={ctx.name} {...(ctx.editable ? { aside: t('studio.clickToPick') } : {})} />
        {ctx.kind === 'look' ? (
          <div className="studio-sec">
            <span>{t('studio.lookLead', { name: ctx.name })}</span>
            {ctx.manifest ? (
              <span className="studio-sub">
                {t('studio.lookCounts', {
                  vars: Object.keys(ctx.manifest.variables).length,
                  texts: Object.keys(ctx.manifest.texts).length,
                })}
              </span>
            ) : null}
          </div>
        ) : null}
        {ctx.kind === 'block' && ctx.editable ? (
          <>
            <Axes />
            <Props />
          </>
        ) : null}
      </>
    );
  return (
    <aside className="studio-panel" aria-labelledby="studio-panel-h">
      {body}
      {log.length ? (
        <div className="studio-sec">
          <span className="studio-lbl">{t('studio.log')}</span>
          <ul className="studio-log">
            {log.map((e, i) => (
              <li key={i}>
                <span className="studio-kbd">{t(originKey[e.origin])}</span>
                <span>{e.label}</span>
              </li>
            ))}
          </ul>
          <span className="studio-sub">{t('studio.oneHistory')}</span>
        </div>
      ) : null}
      <Details data-size="sm" className="studio-more-ds">
        <Details.Summary>{t('studio.more')}</Details.Summary>
        <Details.Content>
          <div className="studio-pop-col studio-more-body">
            {ctx.kind === 'code' && ctx.detail.origin === 'own' && onCodeSaved ? (
              <CodeBundle onSaved={onCodeSaved} />
            ) : null}
            <span>
              {t('studio.placement', {
                zones: ctx.detail.zones.map((z) => t(zoneKey[z])).join(', '),
              })}
            </span>
            <Button variant="secondary" data-size="sm" onClick={onNeedCode}>
              {t('studio.needsCode')}
            </Button>
            <span className="studio-sub">{t('studio.needsCodeHint')}</span>
            {ctx.kind !== 'look' ? (
              <>
                <Sharing
                  api={ctx.api}
                  tenant={ctx.tenant}
                  tenantName={ctx.tenantName}
                  detail={ctx.detail}
                  onDone={ctx.refresh}
                />
                <Archive api={ctx.api} tenant={ctx.tenant} detail={ctx.detail} />
              </>
            ) : null}
          </div>
        </Details.Content>
      </Details>
    </aside>
  );
};
