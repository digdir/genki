import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { changeReason, problemContent } from '../http.js';

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });

const tenant = pathParam('tenant', '991825827');
const params = z.object({
  tenant,
  publisher: pathParam('publisher', '991825827'),
  id: pathParam('id', 'kildekort'),
});
const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });
const errors = {
  401: problem('Not signed in'),
  403: problem('Missing manage-services'),
  404: problem(
    'blockStudio is off for the caller, the tenant is not reachable for the caller, the publisher is not the tenant, or there is no draft',
  ),
};
const gone = problem(
  'urn:genai:problem:block-draft-gone: the draft id is not the current draft, which was published or discarded',
);

const definition = z.record(z.string(), z.unknown());
const fieldError = z.object({ path: z.string(), message: z.string() });
const op = z
  .object({ op: z.enum(['set', 'setText', 'insert', 'move', 'remove', 'setField']) })
  .passthrough()
  .openapi({
    description:
      'One edit by stable node id: set (node, attr, value), setText (lang, key, value), insert (at, node), move (node, to), remove (node) or setField (path, value). A missing value unsets',
  });
const entry = z.object({
  revision: z.number().int(),
  ops: z.array(op),
  sourceReplaced: z.boolean(),
  client: z.string().optional(),
  by: z.string(),
  at: z.string(),
  source: z.string().optional(),
});
const conflict = z.object({
  node: z.string().optional(),
  key: z.string(),
  mine: z.array(op),
  theirs: z.array(op),
  reason: z.enum(['same-attr', 'removed', 'moved', 'invalid']),
  restore: op.optional(),
});
const draftView = z
  .object({
    draft: z.string(),
    block: z.string(),
    revision: z.number().int(),
    baseVersion: z
      .number()
      .int()
      .openapi({ description: 'The edition it started from; 0 for a new element' }),
    source: z.string().openapi({ description: "The element's YAML as written, comments kept" }),
    definition,
    updatedBy: z.string(),
    updatedAt: z.string(),
    problems: z
      .array(fieldError)
      .openapi({ description: 'What would stop it from being published' }),
  })
  .openapi('BlockDraft');

export const blockDraftRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/block-drafts',
    summary:
      "The organisation's working drafts of its own design elements. Only while blockStudio is on for the caller. Needs manage-services",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              draft: z.string(),
              block: z.string(),
              revision: z.number().int(),
              baseVersion: z.number().int(),
              updatedBy: z.string(),
              updatedAt: z.string(),
            }),
          ),
        }),
        'The drafts',
      ),
      ...errors,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft',
    summary:
      "The working draft of one of the organisation's own design elements. Only while blockStudio is on for the caller. Needs manage-services",
    request: { params },
    responses: { 200: json(draftView, 'The draft'), ...errors },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft',
    summary:
      "Start the working draft of one of the organisation's own design elements, from the YAML in the body, or else from the latest edition's stored YAML or its canonical YAML. Missing node ids are filled once here. When a draft exists it is answered as it is and the body is not used. Only while blockStudio is on for the caller. Needs manage-services; audited",
    request: {
      params,
      headers: changeReason,
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z.object({
              source: z.string().optional().openapi({ description: 'At most 64 KiB' }),
            }),
          },
        },
      },
    },
    responses: {
      200: json(draftView, 'The draft that already exists'),
      201: json(draftView, 'The new draft'),
      400: problem('No change-reason'),
      ...errors,
      422: problem(
        'The YAML does not parse, uses anchors, aliases, tags or duplicate keys, is over 64 KiB, or describes another element',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/ops',
    summary:
      'Apply edits to the working draft from the revision the caller holds. Edits since then by others are rebased over: disjoint ones are kept, edits to the same key are answered as conflicts and nothing is written. The YAML keeps its formatting and comments, and a source sent with the edits is kept as written when it reads as the result. A draft is not live, so no change-reason is asked. Only while blockStudio is on for the caller. Needs manage-services; audited with the number of edits',
    request: {
      params,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              draft: z.string(),
              revision: z.number().int().nonnegative(),
              ops: z.array(op).max(200),
              source: z.string().optional(),
              client: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: json(
        z.object({
          ok: z.literal(true),
          draft: z.string(),
          revision: z.number().int(),
          source: z.string(),
          definition,
          missed: z.array(entry),
          problems: z.array(fieldError),
        }),
        'Written',
      ),
      400: problem('The request is malformed'),
      ...errors,
      409: {
        description:
          'urn:genai:problem:block-draft-conflict: edits since the revision touch the same keys, and nothing was written. Carries the server state so the caller can rebase. urn:genai:problem:block-draft-stale: other writes kept winning the race; send again',
        content: {
          'application/problem+json': {
            schema: z.union([
              z.object({
                type: z.literal('urn:genai:problem:block-draft-stale'),
                title: z.string(),
                status: z.literal(409),
              }),
              z.object({
                type: z.literal('urn:genai:problem:block-draft-conflict'),
                title: z.string(),
                status: z.literal(409),
                ok: z.literal(false),
                reason: z.literal('conflict'),
                revision: z.number().int(),
                source: z.string(),
                definition,
                conflicts: z.array(conflict),
                missed: z.array(entry),
              }),
            ]),
          },
        },
      },
      410: gone,
      413: problem('urn:genai:problem:block-draft-too-large: the draft would be over 64 KiB'),
      422: problem('An edit does not fit the draft: unknown node, id taken, or a protected field'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/ops',
    summary:
      'The edits to the working draft after a revision, to catch up. Only while blockStudio is on for the caller. Needs manage-services',
    request: {
      params,
      query: z.object({
        draft: z.string(),
        since: z.string().optional().openapi({ example: '0' }),
      }),
    },
    responses: {
      200: json(z.object({ revision: z.number().int(), data: z.array(entry) }), 'The edits'),
      400: problem('since is not a whole number'),
      ...errors,
      410: gone,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/publish',
    summary:
      "Save the working draft as a new edition with its YAML in files['block/spec.yaml'], and end the draft. Refused when a newer edition was saved after the draft started. Only while blockStudio is on for the caller. Needs manage-services; audited",
    request: {
      params,
      headers: changeReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({ draft: z.string(), revision: z.number().int().nonnegative() }),
          },
        },
      },
    },
    responses: {
      201: json(
        z.object({
          block: z.string(),
          version: z.number().int(),
          publishedAt: z.string(),
          files: z.array(z.string()),
          draftKept: z.boolean().openapi({
            description:
              'True when edits arrived while it was published: the draft stays, built on the new edition',
          }),
        }),
        'The new edition',
      ),
      400: problem('No change-reason'),
      ...errors,
      403: problem(
        'Missing manage-services, or urn:genai:problem:share-operator-only: only an operator may share the element with everyone',
      ),
      409: problem(
        'urn:genai:problem:block-draft-stale: the revision is not the latest, or urn:genai:problem:block-draft-outdated: a newer edition was saved after the draft started',
      ),
      410: gone,
      422: problem('The draft is not a valid element'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft',
    summary:
      'Discard the working draft. Only while blockStudio is on for the caller. Needs manage-services; audited',
    request: {
      params,
      headers: changeReason,
      query: z.object({ draft: z.string().optional() }),
    },
    responses: {
      200: json(z.object({ block: z.string(), discarded: z.literal(true) }), 'Discarded'),
      400: problem('No change-reason'),
      ...errors,
    },
  }),
];
