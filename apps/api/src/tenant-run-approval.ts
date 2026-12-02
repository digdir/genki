import type { Interrupt, Principal, Task } from '@genai/contracts';
import type { ValidationError } from '@genai/definitions';
import { KernelError } from '@genai/kernel';
import type { Context, Env, Hono, Schema } from 'hono';
import { enterTenant, refusedRight } from './access.js';
import { AdminRefused, refusedBy, routeOnlyActions } from './admin.js';
import {
  changeReasonOf,
  isReasonLongEnough,
  reasonTooShort,
  problem as sharedProblem,
} from './http.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';

export const runNotWaitingType = 'urn:genai:problem:run-not-waiting';
export const approvalAnsweredType = 'urn:genai:problem:approval-answered';
export const approvalExpiredType = 'urn:genai:problem:approval-expired';
export const approvalAssignedType = 'urn:genai:problem:approval-assigned';
export const approvalPeopleOnlyType = 'urn:genai:problem:approval-people-only';
export const notAnApprovalType = 'urn:genai:problem:not-an-approval';

export const answersApproval = (interrupt: Interrupt): boolean => {
  const schema = interrupt.responseSchema as
    { properties?: Record<string, { type?: unknown }> } | undefined;
  return schema === undefined || schema.properties?.approved?.type === 'boolean';
};

export const tenantRunApprovalActions = ['platform.run.approve', 'platform.run.reject'] as const;

export const runApprover: Principal = {
  kind: 'operator',
  issuer: 'platform',
  subject: 'run-approval',
};

type Decision = 'approve' | 'reject';

const isDecision = (value: unknown): value is Decision => value === 'approve' || value === 'reject';

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409,
  title: string,
  errors: ValidationError[] = [],
  type?: string,
) => sharedProblem(c, status, title, { errors, ...(type ? { type } : {}) });

const idOf = (principal: Principal) => JSON.stringify([principal.issuer, principal.subject]);

const sameTenantPerson = (ref: Task['principal'] | undefined, principal: Principal) =>
  ref !== undefined &&
  ref.id === idOf(principal) &&
  (ref.tenant === undefined || ref.tenant === principal.tenant);

export const createTenantRunApprovalModule: PlatformModuleFactory = (deps) => ({
  id: 'tenant-run-approval',
  handlers: routeOnlyActions(tenantRunApprovalActions),
  mount: <E extends Env, S extends Schema, B extends string>(
    app: Hono<E, S, B>,
    mounted: MountDeps,
  ) => {
    const answerTo = async (task: string, interrupt: string) => {
      for await (const event of mounted.events(task)) {
        if (event.type !== 'kernel.interrupt.resolved') continue;
        const data = event.data as {
          interrupt?: unknown;
          response?: { data?: { approved?: unknown } };
        };
        if (data.interrupt === interrupt)
          return data.response?.data?.approved === false ? 'reject' : 'approve';
      }
      return undefined;
    };

    app.post('/tenants/:tenant/tasks/:task/resume', async (c) => {
      const principal = await mounted.authenticate(c.req.raw);
      if (!principal) return problem(c, 401, 'Not authenticated');
      const tenant = c.req.param('tenant') ?? '';
      const entered = enterTenant(c, mounted.access, principal, tenant);
      if ('response' in entered) return entered.response;
      const found = await mounted.task(c.req.param('task') ?? '');
      if (!found || found.tenant !== tenant) return problem(c, 404, 'Not found');
      const person = entered.principal;
      if (person.kind !== 'employee' || person.actor !== undefined)
        return problem(
          c,
          403,
          'Forbidden',
          [
            {
              path: 'principal',
              message:
                'only a person in the organisation, signed in as themselves, answers an approval',
            },
          ],
          approvalPeopleOnlyType,
        );
      const assignee = found.pendingInterrupt?.assignee;
      const own = sameTenantPerson(found.principal, person) || sameTenantPerson(assignee, person);
      if (assignee && !own)
        return problem(
          c,
          403,
          'Forbidden',
          [{ path: 'principal', message: 'the approval is assigned to someone else' }],
          approvalAssignedType,
        );
      const lacking = refusedRight(c, person, tenant, own ? 'use-services' : 'manage-services');
      if (lacking) return lacking;
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const errors: ValidationError[] = [];
      if (!isDecision(body.decision))
        errors.push({ path: 'decision', message: 'decision is approve or reject' });
      if (typeof body.interrupt !== 'string' || body.interrupt.length === 0)
        errors.push({ path: 'interrupt', message: 'interrupt is the id the run waits on' });
      const reason = changeReasonOf(c)?.trim() ?? '';
      if (!isReasonLongEnough(reason))
        errors.push({ path: 'change-reason', message: reasonTooShort });
      if (errors.length > 0) return problem(c, 400, 'Invalid request', errors);
      const decision = body.decision as Decision;
      const interrupt = body.interrupt as string;

      const settled = async () => {
        const earlier = await answerTo(found.id, interrupt);
        if (earlier === undefined) return undefined;
        if (earlier !== decision)
          return problem(
            c,
            409,
            'Conflict',
            [{ path: 'decision', message: 'the approval has already been answered' }],
            approvalAnsweredType,
          );
        const now = (await mounted.task(found.id)) ?? found;
        return c.json({ task: found.id, status: now.status, decision }, 200);
      };

      const pending = found.pendingInterrupt;
      if (found.status !== 'interrupted' || pending?.id !== interrupt)
        return (
          (await settled()) ??
          problem(
            c,
            409,
            'Conflict',
            [{ path: 'interrupt', message: 'the run is not waiting on this approval' }],
            runNotWaitingType,
          )
        );
      if (pending.expiresAt && Date.parse(pending.expiresAt) < Date.now())
        return problem(
          c,
          409,
          'Conflict',
          [{ path: 'interrupt', message: 'the approval has expired' }],
          approvalExpiredType,
        );
      if (!answersApproval(pending))
        return problem(
          c,
          409,
          'Conflict',
          [{ path: 'interrupt', message: 'the run waits for an answer other than an approval' }],
          notAnApprovalType,
        );

      try {
        const done = await mounted.admin.within(
          person,
          decision === 'approve' ? 'platform.run.approve' : 'platform.run.reject',
          { tenant, reason, task: found.id, own },
          async () => {
            const run = await deps.kernel.resume(
              runApprover,
              found.id,
              interrupt,
              { data: { approved: decision === 'approve' } },
              { onBehalfOf: person },
            );
            void run.result.catch(() => undefined);
            return { value: undefined, target: `task:${found.id}` };
          },
        );
        c.header('genai-task', done.task);
      } catch (error) {
        if (error instanceof AdminRefused) return refusedBy(c, error);
        if (error instanceof KernelError && error.code === 'invalid_state')
          return (
            (await settled()) ??
            problem(
              c,
              409,
              'Conflict',
              [{ path: 'interrupt', message: 'the run is not waiting on this approval' }],
              runNotWaitingType,
            )
          );
        throw error;
      }
      const now = (await mounted.task(found.id)) ?? found;
      return c.json({ task: found.id, status: now.status, decision }, 200);
    });
  },
});
