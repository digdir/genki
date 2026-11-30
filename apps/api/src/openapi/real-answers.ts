import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { blockStates } from '@genai/contracts';
import { BlockDataSchema, blockCaseMax } from '../block-cases.js';
import { changeReason, problemContent } from '../http.js';
import { realAnswerMax, realAnswerWindowDays } from '../real-answers.js';
import { withContentReasons } from './content-reason.js';

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });

const tenant = pathParam('tenant', '991825827');
const publisher = pathParam('publisher', '991825827');
const block = pathParam('id', 'svarkort');
const caseId = pathParam('case', 'mange-kilder');

const RealAnswer = z
  .object({
    task: z.string().openapi({ description: 'The run, as the log lists it' }),
    at: z.string().openapi({ description: 'When the run ended' }),
    data: BlockDataSchema.openapi({
      description: 'The stage data a block reads, every text scrubbed of personal data',
    }),
  })
  .openapi('RealAnswer');

const BlockCase = z
  .object({
    case: z.string(),
    name: z.string(),
    state: z.enum(blockStates),
    data: BlockDataSchema,
    version: z.number().int(),
    updatedAt: z.string(),
    updatedBy: z.string(),
  })
  .openapi('BlockCase');

const notReachable =
  'The tenant is not reachable for the caller, the caller is not signed in or has blockStudio off';

export const realAnswerRoutes: RouteConfig[] = withContentReasons([
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/real-answers',
    summary: `The newest finished runs of the organisation's own service from the last ${realAnswerWindowDays} days, as block stage data with personal data scrubbed. Needs manage-services; only runs the organisation itself made; no prompts. Behind the blockStudio flag`,
    request: {
      params: z.object({ tenant, service: pathParam('service', 'klarsprak') }),
      query: z.object({
        limit: z
          .string()
          .optional()
          .openapi({ description: `How many runs, 1 to ${realAnswerMax}; 5 by default` }),
      }),
    },
    responses: {
      200: json(
        z.object({
          service: z.object({ id: z.string(), name: z.string() }),
          days: z.number().int(),
          data: z.array(RealAnswer),
        }),
        'The runs, newest first',
      ),
      400: problem('A limit outside 1 to 20'),
      403: problem('Missing manage-services'),
      404: problem(`${notReachable}, or no such service in the organisation`),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/cases',
    summary:
      "The saved cases of the organisation's own design element, by name. The publisher is the organisation itself. Needs manage-services. Behind the blockStudio flag",
    request: { params: z.object({ tenant, publisher, id: block }) },
    responses: {
      200: json(z.object({ data: z.array(BlockCase) }), 'The cases'),
      403: problem('Missing manage-services'),
      404: problem(`${notReachable}, or no such element of the organisation`),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/cases/{case}',
    summary: `Save a case on the organisation's own design element, at most ${blockCaseMax} per element. Needs manage-services and a change-reason; audited. Behind the blockStudio flag`,
    request: {
      params: z.object({ tenant, publisher, id: block, case: caseId }),
      headers: changeReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              name: z.string().max(80),
              state: z.enum(blockStates).optional(),
              data: BlockDataSchema,
              version: z
                .number()
                .int()
                .optional()
                .openapi({ description: 'The version read; a newer stored one answers 409' }),
            }),
          },
        },
      },
    },
    responses: {
      200: json(BlockCase, 'The case, changed'),
      201: json(BlockCase, 'The case, new'),
      400: problem('An invalid case id, body or change-reason'),
      403: problem('Missing manage-services'),
      404: problem(`${notReachable}, or no such element of the organisation`),
      409: problem('urn:genai:problem:block-case-conflict: the case changed since it was read'),
      422: problem(
        'urn:genai:problem:block-case-personal-data: the scrub rules found personal data; urn:genai:problem:block-case-limit: the element has the most cases',
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/cases/{case}',
    summary:
      'Remove a saved case. Needs manage-services and a change-reason; audited. Behind the blockStudio flag',
    request: {
      params: z.object({ tenant, publisher, id: block, case: caseId }),
      headers: changeReason,
    },
    responses: {
      200: json(z.object({ case: z.string(), deleted: z.literal(true) }), 'Removed'),
      400: problem('No change-reason'),
      403: problem('Missing manage-services'),
      404: problem(`${notReachable}, or no such element or case`),
      409: problem('urn:genai:problem:block-case-conflict: the case changed meanwhile'),
    },
  }),
]);
