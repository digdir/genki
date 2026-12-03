import { Button, Paragraph } from '@digdir/designsystemet-react';
import { useEffect } from 'react';
import type { ApiClient } from '../../api';
import { useT, type T } from '../../i18n';
import { ConnectionLine, type Connection } from './ConnectorStatus';
import { nodeLabel, partLabel } from './labels';
import { isToken } from './look';
import type { Claude, StudioContext } from './studio-context';
import {
  claudeUrl,
  diffDocs,
  findNode,
  hunksOf,
  pointerPath,
  toPointer,
  type Doc,
  type Hunk,
} from './studio-model';

export const selectionPointers = (ctx: Pick<StudioContext, 'selection' | 'definition'>) => {
  const sel = ctx.selection;
  if (!sel) return [];
  if (sel.kind === 'part') return sel.vars.slice(0, 20).map((v) => toPointer(['spec', 'look', v]));
  const node = findNode(ctx.definition, sel.id);
  return node ? [toPointer(node.path)] : [];
};

export const selectionLabel = (ctx: Pick<StudioContext, 'selection' | 'name'>, t: T) => {
  const sel = ctx.selection;
  if (!sel) return ctx.name;
  return sel.kind === 'part' ? partLabel(t, sel.part) : nodeLabel(t, sel.type, sel.id);
};

export const handoffTarget = (
  ctx: Pick<StudioContext, 'detail' | 'tenant' | 'version' | 'kind' | 'builtIn'>,
) =>
  ctx.version > 0
    ? {
        element: ctx.detail.publisher === ctx.tenant ? ctx.detail.id : ctx.builtIn,
        edition: ctx.version,
      }
    : {
        element: ctx.detail.id,
        publisher: ctx.detail.publisher,
        edition: ctx.detail.latest.version,
      };

export const sendToClaude = async (ctx: StudioContext, text: string, t: T): Promise<Claude> => {
  const target = handoffTarget(ctx);
  const selection = selectionPointers(ctx);
  const sent = await ctx.api.design.handOff(ctx.tenant, {
    ...target,
    ...(selection.length ? { selection } : {}),
    text,
  });
  return {
    phase: 'waiting',
    id: sent.id,
    text,
    prompt: sent.prompt,
    element: target.element,
    base: target.edition,
    selection: selectionLabel(ctx, t),
    ids: ctx.selection?.kind === 'node' ? [ctx.selection.id] : [],
    ...(ctx.version > 0 ? {} : { fresh: ctx.saved }),
  };
};

const failsCheck = (hunk: Hunk) =>
  hunk.changes.some((c) => {
    const path = pointerPath(c.path);
    const inLook = path.includes('look');
    if (!inLook || typeof c.after !== 'string') return false;
    return !isToken(c.after) || /\.base-(default|hover|active)$/.test(c.after);
  });

export const reviewOf = (
  waiting: Extract<Claude, { phase: 'waiting' }>,
  base: Doc,
  after: Doc,
  answer: { from: number; to: number; changes: Hunk['changes'] },
): Claude => {
  const hunks = hunksOf(base, after, answer.changes);
  const warned = hunks.filter(failsCheck).map((h) => h.key);
  const asked = (h: Hunk) =>
    waiting.ids.length === 0 ||
    waiting.ids.some((id) => h.node?.id === id || isInside(after, id, h));
  return {
    phase: 'review',
    text: waiting.text,
    element: waiting.element,
    selection: waiting.selection,
    from: answer.from,
    to: answer.to,
    after,
    hunks,
    picked: hunks.filter((h) => asked(h) && !warned.includes(h.key)).map((h) => h.key),
    warned,
    before: false,
  };
};

const isInside = (definition: Doc, id: string, hunk: Hunk) => {
  const parent = findNode(definition, id);
  if (!parent || !hunk.node) return false;
  const head = parent.path.map(String);
  return head.every((p, i) => String(hunk.node?.path[i]) === p);
};

export const useClaudeAnswer = (
  api: ApiClient,
  tenant: string,
  claude: Claude | null,
  onAnswer: (claude: Claude) => void,
  onError: (error: unknown) => void,
  onPicked?: (claude: Claude) => void,
) => {
  const waiting = claude?.phase === 'waiting' ? claude : undefined;
  useEffect(() => {
    if (!waiting) return undefined;
    let alive = true;
    const poll = async () => {
      const open = await api.design.openHandoff(tenant).catch(() => undefined);
      const mine = open?.id === waiting.id ? open : undefined;
      const edition = mine?.answered?.edition;
      if (alive && !edition && mine?.readAt && !waiting.picked)
        onPicked?.({ ...waiting, picked: true });
      if (!alive || !edition) return;
      try {
        const after = await api.design.detail(tenant, tenant, waiting.element, edition);
        const next = waiting.fresh
          ? reviewOf(waiting, waiting.fresh, after.edition.definition, {
              from: 0,
              to: edition,
              changes: diffDocs(waiting.fresh.spec, after.edition.definition.spec, '/spec'),
            })
          : await Promise.all([
              api.design.changes(tenant, waiting.element, waiting.base, edition),
              api.design.detail(tenant, tenant, waiting.element, waiting.base),
            ]).then(([answer, before]) =>
              reviewOf(waiting, before.edition.definition, after.edition.definition, answer),
            );
        if (alive) onAnswer(next);
      } catch (e) {
        if (alive) onError(e);
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, tenant, waiting, onAnswer, onError, onPicked]);
};

export const ClaudeMenu = ({
  connection,
  onAsk,
  onWeb,
  onConnect,
}: {
  connection: Connection | undefined;
  onAsk: () => void;
  onWeb: () => void;
  onConnect: () => void;
}) => {
  const t = useT();
  return (
    <div className="studio-pop studio-pop-end" role="dialog" aria-label="Claude">
      <div className="studio-pop-row">
        <ConnectionLine connection={connection} onConnect={onConnect} />
      </div>
      <div className="studio-pop-row studio-pop-col">
        <strong>{t('studio.claudeOwn')}</strong>
        <Paragraph data-size="sm" className="studio-sub">
          {t('studio.claudeOwnLead')}
        </Paragraph>
      </div>
      <button type="button" className="studio-opt" onClick={onAsk}>
        <strong>{t('studio.claudeAsk')}</strong>
        <span className="studio-sub">{t('studio.claudeAskHint')}</span>
      </button>
      <button type="button" className="studio-opt" onClick={onWeb}>
        <strong>{t('studio.claudeWeb')}</strong>
        <span className="studio-sub">{t('studio.claudeWebHint')}</span>
      </button>
      <button type="button" className="studio-opt" onClick={onConnect}>
        <strong>{t('studio.claudeCode')}</strong>
      </button>
    </div>
  );
};

export const OpenClaude = ({ prompt }: { prompt: string }) => {
  const t = useT();
  return (
    <a
      className="ds-button"
      data-variant="primary"
      data-size="sm"
      href={claudeUrl(prompt)}
      target="_blank"
      rel="noreferrer"
    >
      {t('studio.openClaude')}
    </a>
  );
};

export const CancelRequest = ({ onDone }: { onDone: () => void }) => {
  const t = useT();
  return (
    <Button variant="tertiary" data-size="sm" onClick={onDone}>
      {t('studio.withdraw')}
    </Button>
  );
};
