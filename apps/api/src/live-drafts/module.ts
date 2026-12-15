import { randomBytes } from 'node:crypto';
import { hasher } from '@genai/crypto-policy/node';
import {
  liveLimits,
  nodeIdPattern,
  tabPattern,
  type LiveActorKind,
  type LiveEvent,
} from '@genai/block-live';
import type { Principal } from '@genai/contracts';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { enterTenant } from '../access.js';
import { actorOf, AdminRefused, refusedBy, routeOnlyActions } from '../admin.js';
import { connectorCaller } from '../design-connector/acting.js';
import { requireFlag } from '../feature-flags.js';
import { changeReasonOf, isReasonLongEnough, problem, reasonTooShort } from '../http.js';
import { t } from '../i18n/index.js';
import type { MountDeps, PlatformModuleFactory } from '../platform-modules.js';
import { tooManyRequests } from '../rate-limit.js';
import { createLiveHub, type DraftLog, type LiveHub, type LiveLimits } from './hub.js';
import type { LiveBus } from './bus.js';
import { blockProposals, openProposalsPerBlock, type BlockProposals } from './proposals.js';
import type { ConfigEntryStore } from '../config-store.js';

export const liveFullType = 'urn:genai:problem:live-full';
export const presenceLimitedType = 'urn:genai:problem:presence-limited';
export const proposalsFullType = 'urn:genai:problem:proposals-full';
export const blockProposeAction = 'platform.block.propose';
export const blockProposalCloseAction = 'platform.block.proposal-close';

export interface LiveDrafts {
  hub: LiveHub;
  log: DraftLog;
  proposals: BlockProposals;
  streamMs: number;
  heartbeatMs: number;
  now: () => number;
}

export const createLiveDrafts = (input: {
  bus: LiveBus;
  log: DraftLog;
  configEntries: ConfigEntryStore;
  now?: () => number;
  limits?: Partial<LiveLimits>;
  streamMs?: number;
  heartbeatMs?: number;
  onError?: (error: unknown) => void;
}): LiveDrafts => {
  const proposals = blockProposals(input.configEntries, input.now);
  return {
    hub: createLiveHub({
      bus: input.bus,
      log: input.log,
      proposals,
      ...(input.now ? { now: input.now } : {}),
      ...(input.limits ? { limits: input.limits } : {}),
      ...(input.onError ? { onError: input.onError } : {}),
    }),
    log: input.log,
    proposals,
    streamMs: input.streamMs ?? 200_000,
    heartbeatMs: input.heartbeatMs ?? 15_000,
    now: input.now ?? Date.now,
  };
};

const personOf = (principal: Principal) => principal.actor ?? principal;

const shownName = (person: Principal) =>
  person.name && person.kind !== 'operator' ? { name: person.name } : {};

export const ownerOf = (tenant: string, principal: Principal) =>
  hasher('content')
    .update(`${tenant}\u0000${actorOf(personOf(principal))}`)
    .digest('base64url')
    .slice(0, 16);

const opNames = ['set', 'setText', 'insert', 'move', 'remove', 'setField'] as const;

const Presence = z.strictObject({
  tab: z.string().regex(tabPattern),
  selection: z.array(z.string().regex(nodeIdPattern)).max(liveLimits.selection),
});

const Proposal = z.strictObject({
  id: z.string().regex(tabPattern).optional(),
  baseRevision: z.number().int().nonnegative(),
  ops: z
    .array(z.looseObject({ op: z.enum(opNames) }))
    .min(1)
    .max(liveLimits.proposalOps),
  summary: z.string().trim().min(1).max(liveLimits.summary).optional(),
});

const Close = z.strictObject({ outcome: z.enum(['accepted', 'dismissed']) });

const tooLarge = (c: Context) =>
  c.json(
    {
      type: 'about:blank',
      title: t('problems.status413'),
      status: 413,
      detail: t('liveDrafts.tooLarge'),
    },
    413,
    { 'content-type': 'application/problem+json' },
  );

const encoder = new TextEncoder();
const frame = (event: LiveEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

export const liveDraftsModule: PlatformModuleFactory = () => ({
  id: 'live-drafts',
  handlers: routeOnlyActions([blockProposeAction, blockProposalCloseAction]),
  mount: (app, mounted) => {
    const live = mounted.liveDrafts;
    if (!live) return;
    const base = '/tenants/:tenant/blocks/:publisher/:id/draft';

    const guard = async (c: Context, deps: MountDeps) => {
      const principal = await deps.authenticate(c.req.raw);
      if (!principal) return { response: problem(c, 401, 'Unauthorized') } as const;
      const tenant = c.req.param('tenant') ?? '';
      const entered = enterTenant(c, deps.access, principal, tenant, 'manage-services');
      if ('response' in entered) return entered;
      const block = c.req.param('id') ?? '';
      if (c.req.param('publisher') !== tenant || !(await live.log.get(tenant, block)))
        return { response: problem(c, 404, t('problems.blockNotFound')) } as const;
      return { principal: entered.principal, tenant, block } as const;
    };

    const kindOf = (c: Context): LiveActorKind =>
      connectorCaller(c.req.raw) ? 'claude' : 'person';

    app.get(`${base}/live`, requireFlag(mounted, 'blockStudio'), async (c) => {
      const entered = await guard(c, mounted);
      if ('response' in entered) return entered.response;
      const tab = c.req.query('tab') ?? '';
      const draft = c.req.query('draft') ?? '';
      const since = Number(c.req.query('since'));
      if (
        !tabPattern.test(tab) ||
        !tabPattern.test(draft) ||
        !Number.isSafeInteger(since) ||
        since < 0
      )
        return problem(c, 400, 'Invalid request', {
          errors: [{ path: 'query', message: t('liveDrafts.badQuery') }],
        });
      const owner = ownerOf(entered.tenant, entered.principal);
      const subscribed = await live.hub.subscribe({
        tenant: entered.tenant,
        block: entered.block,
        draft,
        since,
        peer: `${owner}.${tab}`,
        owner,
      });
      if (!subscribed.ok)
        return subscribed.reason === 'no-draft'
          ? problem(c, 404, t('problems.blockNotFound'))
          : tooManyRequests(c, 5, liveFullType, t('liveDrafts.fullTitle'), t('liveDrafts.full'));
      const { subscription } = subscribed;
      const events = subscription.events()[Symbol.asyncIterator]();
      const timers: ReturnType<typeof setTimeout>[] = [];
      let open = true;
      const stop = () => {
        open = false;
        for (const timer of timers) clearTimeout(timer);
        subscription.close();
      };
      const body = new ReadableStream<Uint8Array>(
        {
          start: (controller) => {
            const finish = (last: LiveEvent) => {
              if (!open) return;
              stop();
              try {
                controller.enqueue(frame(last));
                controller.close();
              } catch {
                return;
              }
            };
            const beat = () => {
              if (!open) return;
              controller.enqueue(encoder.encode(': ping\n\n'));
              timers.push(setTimeout(beat, live.heartbeatMs));
            };
            timers.push(setTimeout(beat, live.heartbeatMs));
            timers.push(
              setTimeout(() => finish({ type: 'end', reason: 'longest' }), live.streamMs),
            );
          },
          pull: async (controller) => {
            const next = await events
              .next()
              .catch((): IteratorResult<LiveEvent> => ({ done: true, value: undefined }));
            if (!open) return;
            if (next.done) {
              stop();
              controller.close();
              return;
            }
            controller.enqueue(frame(next.value));
          },
          cancel: stop,
        },
        { highWaterMark: 1 },
      );
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
        },
      });
    });

    app.put(
      `${base}/presence`,
      requireFlag(mounted, 'blockStudio'),
      bodyLimit({ maxSize: 4096, onError: tooLarge }),
      async (c) => {
        const entered = await guard(c, mounted);
        if ('response' in entered) return entered.response;
        const parsed = Presence.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success)
          return problem(c, 400, 'Invalid request', {
            errors: [{ path: 'body', message: t('liveDrafts.badPresence') }],
          });
        const person = personOf(entered.principal);
        const owner = ownerOf(entered.tenant, entered.principal);
        const shown = await live.hub.present(entered.tenant, entered.block, {
          peer: `${owner}.${parsed.data.tab}`,
          ...shownName(person),
          kind: kindOf(c),
          selection: parsed.data.selection,
          at: live.now(),
        });
        if (!shown)
          return tooManyRequests(
            c,
            5,
            presenceLimitedType,
            t('liveDrafts.limitedTitle'),
            t('liveDrafts.limited'),
          );
        return c.body(null, 204);
      },
    );

    app.post(
      `${base}/proposals`,
      requireFlag(mounted, 'blockStudio'),
      bodyLimit({ maxSize: liveLimits.proposalBytes, onError: tooLarge }),
      async (c) => {
        const entered = await guard(c, mounted);
        if ('response' in entered) return entered.response;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', {
            errors: [{ path: 'change-reason', message: reasonTooShort }],
          });
        const parsed = Proposal.safeParse(await c.req.json().catch(() => undefined));
        if (!parsed.success)
          return problem(c, 400, 'Invalid request', {
            errors: [{ path: 'body', message: t('liveDrafts.badProposal') }],
          });
        const open = await live.proposals.open(entered.tenant, entered.block);
        if (open.length >= openProposalsPerBlock)
          return tooManyRequests(
            c,
            60,
            proposalsFullType,
            t('liveDrafts.proposalsFullTitle'),
            t('liveDrafts.proposalsFull'),
          );
        const id = parsed.data.id ?? randomBytes(12).toString('base64url');
        const person = personOf(entered.principal);
        const kind = kindOf(c);
        try {
          const done = await mounted.admin.within(
            entered.principal,
            blockProposeAction,
            { tenant: entered.tenant, id: entered.block, reason, proposal: id },
            async () => {
              const proposal = await live.proposals.create({
                tenant: entered.tenant,
                block: entered.block,
                id,
                baseRevision: parsed.data.baseRevision,
                ops: parsed.data.ops,
                kind,
                ...shownName(person),
                ...(parsed.data.summary ? { summary: parsed.data.summary } : {}),
                by: actorOf(person),
                reason,
              });
              return {
                value: proposal,
                target: `block:${entered.block}`,
                audit: { proposal: id, ops: parsed.data.ops.length },
              };
            },
          );
          await live.hub.proposalsChanged(entered.tenant, entered.block);
          c.header('genai-task', done.task);
          return c.json({ id: done.value.id, at: done.value.at }, 201);
        } catch (error) {
          if (error instanceof AdminRefused) {
            c.header('genai-task', error.task);
            return refusedBy(c, error);
          }
          if (error instanceof Error && error.name === 'VersionConflict')
            return problem(c, 409, t('liveDrafts.proposalTaken'));
          throw error;
        }
      },
    );

    app.delete(`${base}/proposals/:proposal`, requireFlag(mounted, 'blockStudio'), async (c) => {
      const entered = await guard(c, mounted);
      if ('response' in entered) return entered.response;
      const reason = changeReasonOf(c)?.trim() ?? '';
      if (!isReasonLongEnough(reason))
        return problem(c, 400, 'Invalid request', {
          errors: [{ path: 'change-reason', message: reasonTooShort }],
        });
      const parsed = Close.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success)
        return problem(c, 400, 'Invalid request', {
          errors: [{ path: 'body', message: t('liveDrafts.badClose') }],
        });
      const id = c.req.param('proposal') ?? '';
      try {
        const done = await mounted.admin.within(
          entered.principal,
          blockProposalCloseAction,
          { tenant: entered.tenant, id: entered.block, reason, proposal: id },
          async () => {
            const closed = await live.proposals.close({
              tenant: entered.tenant,
              block: entered.block,
              id,
              outcome: parsed.data.outcome,
              by: actorOf(personOf(entered.principal)),
              reason,
            });
            return {
              value: closed,
              target: `block:${entered.block}`,
              audit: { proposal: id, outcome: parsed.data.outcome, closed },
            };
          },
        );
        c.header('genai-task', done.task);
        if (!done.value) return problem(c, 404, t('liveDrafts.noProposal'));
        await live.hub.proposalsChanged(entered.tenant, entered.block);
        return c.body(null, 204);
      } catch (error) {
        if (error instanceof AdminRefused) {
          c.header('genai-task', error.task);
          return refusedBy(c, error);
        }
        throw error;
      }
    });
  },
});
