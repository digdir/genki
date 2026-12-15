import type { Principal, Task } from '@genai/contracts';
import type { KeptTurn } from '@genai/jobs';
import type { TaskTimeline } from './timeline.js';

/**
 * Of these runs in one organisation, the ones that read a kept document, or are in a conversation
 * one turn of which did: a later turn carries that answer in its history.
 */
export type KeptTurnsOf = (tenant: string, tasks: KeptTurn[]) => Promise<Set<string>>;

/** A run as the kept-turn check needs it. */
export const keptTurnOf = (task: Pick<Task, 'id' | 'thread'>): KeptTurn =>
  task.thread === undefined ? { id: task.id } : { id: task.id, thread: task.thread };

/** The kept turns of the kept-document store, when this environment keeps documents. */
export const keptTurnsIn = (
  kept: { store: { keptTurns: KeptTurnsOf } } | undefined,
): KeptTurnsOf | undefined =>
  kept ? (tenant, tasks) => kept.store.keptTurns(tenant, tasks) : undefined;

/** True when the service lets colleagues see its kept turns (`uploads.keptTurns: visible`). */
export const keptTurnsShown = (config: unknown) =>
  (config as { uploads?: { keptTurns?: string } } | undefined)?.uploads?.keptTurns === 'visible';

/**
 * Who reads the question, answer and model text of a run that read a person's own kept document:
 * the person, always; a colleague with Administrere tjenester only when the service shows kept
 * turns; an operator never, also with the day's reason and also acting in the organisation
 * (ADR 0077, #1169 Q1, Q13 and Q16).
 */
export const readsKeptTurn = (
  viewer: Principal,
  task: Pick<Task, 'principal'>,
  options: { shown: boolean; managesServices: boolean },
) => {
  if (task.principal.id === JSON.stringify([viewer.issuer, viewer.subject])) return true;
  if (viewer.kind === 'operator' || viewer.actor) return false;
  return options.shown && options.managesServices;
};

/** The runs among these whose content this viewer may not read, because they read a kept document. */
export const hiddenKeptTurns = async (
  keptTurns: KeptTurnsOf | undefined,
  viewer: Principal,
  tasks: Pick<Task, 'id' | 'tenant' | 'principal' | 'service' | 'thread'>[],
  options: { managesServices: boolean; configOf: (capability: string) => unknown },
): Promise<Set<string>> => {
  if (!keptTurns || tasks.length === 0) return new Set();
  const byTenant = new Map<string, KeptTurn[]>();
  for (const t of tasks) byTenant.set(t.tenant, [...(byTenant.get(t.tenant) ?? []), keptTurnOf(t)]);
  const kept = new Set<string>();
  for (const [tenant, ids] of byTenant) for (const id of await keptTurns(tenant, ids)) kept.add(id);
  return new Set(
    tasks
      .filter(
        (t) =>
          kept.has(t.id) &&
          !readsKeptTurn(viewer, t, {
            shown: keptTurnsShown(options.configOf(t.service.capability.id)),
            managesServices: options.managesServices,
          }),
      )
      .map((t) => t.id),
  );
};

/**
 * A kept turn's timeline as others see it: its steps, times, models and tokens, without the
 * question, the answer, the model's text, the chunks it read or the raw events.
 */
export const withoutTurnContent = ({
  evidence: _evidence,
  ...timeline
}: TaskTimeline): TaskTimeline => ({
  ...timeline,
  contentHidden: 'kept-document',
  steps: timeline.steps.map(({ reads: _reads, raw: _raw, refusalCategory: _r, ...step }) => ({
    ...step,
    summary: '',
    blocks: [],
  })),
});
