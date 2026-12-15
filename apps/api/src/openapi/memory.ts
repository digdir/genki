import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { memoryLimits } from '@genai/conversations';

const Problem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    code: z.string().optional(),
  })
  .openapi('MemoryProblem');

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: Problem } },
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const AboutYou = z
  .object({
    role: z.string().max(memoryLimits.role).optional(),
    subjects: z.array(z.string().max(memoryLimits.subject)).max(memoryLimits.subjects).optional(),
    note: z.string().max(memoryLimits.note).optional(),
  })
  .openapi('AboutYou');

const Memory = z
  .object({
    id: z.string(),
    text: z.string().max(memoryLimits.text),
    project: z
      .string()
      .nullable()
      .describe('The project of the thread it was learnt in; it is read only there.'),
    thread: z.string().nullable(),
    task: z.string().nullable().describe('The run whose question taught it.'),
    created: z.number().int(),
    updated: z.number().int(),
    lastUsed: z.number().int(),
  })
  .openapi('UserMemory');

const serviceQuery = z.object({
  service: z.string().describe('The service id; memory is per organisation, service and login.'),
});
const idParam = z.object({ id: z.string() });

const guestEnded = problem(
  '`guest_ended`: a guest removed or past its end date while the request ran; its memory in the service is cleared',
);
const off = problem(
  '`memory_off`: the service, in the version the request’s environment runs (chosen as for a run, prod by default), has no `spec.memory` or does not take this part of it; also for a key without `x-user-id`, one not allowed the service, or an environment the caller may not use',
);
const offAndEmpty = problem(
  '`memory_off`: the service has no `spec.memory` in the version the request’s environment runs and the login has nothing stored there; also for a key without `x-user-id`, one not allowed the service, or an environment the caller may not use',
);
const unauthorized = problem('Invalid or missing credentials');

export const memoryRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/api/memory',
    summary: '«Om deg» and what the assistant remembers of you in a service',
    description:
      'Only your own, found from your verified login (or the key and `x-user-id` of a frontend bound to the service). Off by default: nothing is learnt until you set `remember`.',
    request: { query: serviceQuery },
    responses: {
      200: json(
        z.object({
          service: z.string(),
          offers: z.object({ about: z.boolean(), learn: z.boolean() }),
          about: AboutYou,
          remember: z.boolean(),
          retentionDays: z.number().int(),
          memories: z.array(Memory).describe('Newest first'),
        }),
        'Yours; with `offers` both false when the service has no `spec.memory` but the login still has memory stored there, so it can be seen and erased',
      ),
      400: problem('No service given'),
      401: unauthorized,
      404: offAndEmpty,
    },
  }),
  createRoute({
    method: 'put',
    path: '/api/memory/about',
    summary: 'Replace «Om deg»: role, subjects and a note, used in every answer of the service',
    request: {
      query: serviceQuery,
      body: { required: true, content: { 'application/json': { schema: AboutYou } } },
    },
    responses: {
      200: json(z.object({ about: AboutYou }), 'Saved'),
      400: problem(
        '`unknown_field`, `invalid_length`, `too_many_subjects`, or `memory_refused` when the service’s own input rules would refuse the text',
      ),
      401: unauthorized,
      403: guestEnded,
      404: off,
    },
  }),
  createRoute({
    method: 'put',
    path: '/api/memory/settings',
    summary: '«Husk ting fra tidligere tråder»: turn learning on or off',
    description:
      'Off stops reading and saving learnt memories at once; they stay listed until you forget them or the retention removes them.',
    request: {
      query: serviceQuery,
      body: {
        required: true,
        content: { 'application/json': { schema: z.object({ remember: z.boolean() }) } },
      },
    },
    responses: {
      200: json(z.object({ remember: z.boolean() }), 'Saved'),
      400: problem('`remember` is not a boolean'),
      401: unauthorized,
      403: guestEnded,
      404: off,
    },
  }),
  createRoute({
    method: 'patch',
    path: '/api/memory/{id}',
    summary: 'Change the text of one memory',
    request: {
      query: serviceQuery,
      params: idParam,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({ text: z.string().min(1).max(memoryLimits.text) }),
          },
        },
      },
    },
    responses: {
      200: json(z.object({ memory: Memory }), 'Changed'),
      400: problem('No text, `invalid_length`, or `memory_refused`'),
      401: unauthorized,
      403: guestEnded,
      404: problem(
        "`memory_not_found`, also for another user's memory; or `memory_off` for the service",
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/memory/{id}',
    summary: 'Forget one memory («Glem», or «Angre» under the answer that saved it)',
    request: { query: serviceQuery, params: idParam },
    responses: {
      200: json(z.object({ success: z.literal(true) }), 'Forgotten'),
      401: unauthorized,
      404: problem(
        "`memory_not_found`, also for another user's memory; or `memory_off` when the service has no `spec.memory` and the login has nothing stored there",
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/memory',
    summary: '«Glem alt»: every memory and «Om deg» in the service',
    description:
      'Deletes the rows and erases the key they were sealed with, so a copy in a backup cannot be read either.',
    request: { query: serviceQuery },
    responses: {
      200: json(
        z.object({ success: z.literal(true), forgotten: z.number().int() }),
        'Forgotten; `forgotten` counts the learnt memories',
      ),
      401: unauthorized,
      404: offAndEmpty,
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/services/{id}/memory',
    summary: "«Slett alle minner»: every login's memory in the service",
    description:
      'Needs Administrere tjenester and a change reason; audited as `platform.service.memory-cleared` with the reason, never any memory text.',
    request: { params: z.object({ tenant: z.string(), id: z.string() }) },
    responses: {
      200: json(
        z.object({ cleared: z.number().int() }),
        'Deleted; `cleared` counts learnt memories',
      ),
      400: problem('A change reason that is too short'),
      401: unauthorized,
      403: problem('Lacks Administrere tjenester'),
      404: problem('No such service'),
    },
  }),
];
