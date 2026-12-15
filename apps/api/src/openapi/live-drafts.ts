import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { changeReason, problemContent } from '../http.js';

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });

const params = z.object({
  tenant: pathParam('tenant', '991825827'),
  publisher: pathParam('publisher', '991825827'),
  id: pathParam('id', 'sporsmal-kort'),
});
const problem = (description: string) => ({ description, content: problemContent });
const errors = {
  403: problem(
    'Missing manage-services; urn:genai:problem:content-reason-required for an operator without a content reason today on the stream and proposals; urn:genai:problem:locked-environment for a change in lockdown by someone who may only read then',
  ),
  404: problem(
    'Not signed in, blockStudio is off for the caller, the tenant is not reachable for the caller, or the organisation has no draft of its own block by that id. Until the platform has a block draft store (genki#1127) these routes are not mounted and always answer 404',
  ),
};
const limited = (type: string) => ({
  description: `${type}; Retry-After says when to try again`,
  content: problemContent,
});

const ops = z
  .array(
    z.looseObject({
      op: z.enum(['set', 'setText', 'insert', 'move', 'remove', 'setField']),
    }),
  )
  .min(1)
  .max(200);

export const liveDraftRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/live',
    summary:
      "Follow the working draft of one of the organisation's own blocks as server-sent events: hello (who is here, open proposals, the draft's revision), entry (each committed revision, in order, from the one after since), presence, left, proposal, proposal-closed, resync (load the draft again), gone (published or discarded) and end. The server ends the stream after 200 s and sends a comment every 15 s; the client reconnects with the revision it has. Needs manage-services, only while blockStudio is on for the caller",
    request: {
      params,
      query: z.object({
        draft: z.string().openapi({ description: 'The draft the client holds' }),
        since: z.string().openapi({ description: 'The revision the client has; 0 for none' }),
        tab: z.string().openapi({ description: 'A random id of 8 to 64 letters, digits, - or _' }),
      }),
    },
    responses: {
      200: {
        description: 'The event stream; each data line is one JSON event',
        content: { 'text/event-stream': { schema: z.string() } },
      },
      400: problem('The draft, since or tab is missing or malformed'),
      ...errors,
      429: limited(
        'urn:genai:problem:live-full: too many streams for the person, the draft or the server',
      ),
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/presence',
    summary:
      "Say which nodes this tab has selected; everyone on the draft sees it under the caller's name until it is not repeated for 30 s. No change reason. Needs manage-services, only while blockStudio is on",
    request: {
      params,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              tab: z.string(),
              selection: z.array(z.string()).max(20).openapi({ description: 'Node ids' }),
            }),
          },
        },
      },
    },
    responses: {
      204: { description: 'Shown to the others' },
      400: problem('The tab or selection is malformed'),
      ...errors,
      413: problem('The body is larger than 4 KiB'),
      429: limited('urn:genai:problem:presence-limited: more than 20 updates in 10 s from one tab'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/proposals',
    summary:
      'Propose ops for the draft, shown to everyone on it as a change to take or dismiss; nothing in the draft changes until a person takes it. Sent through the design connector it is marked as from Claude. Needs manage-services and a change reason, only while blockStudio is on; audited',
    request: {
      params,
      headers: changeReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              id: z.string().optional(),
              baseRevision: z.number().int().nonnegative(),
              ops,
              summary: z.string().max(200).optional(),
            }),
          },
        },
      },
    },
    responses: {
      201: {
        description: 'Proposed',
        content: { 'application/json': { schema: z.object({ id: z.string(), at: z.string() }) } },
        headers: z.object({
          'genai-task': z.string().openapi({ description: 'The audit task that recorded it' }),
        }),
      },
      400: problem('No change-reason, or a malformed proposal'),
      ...errors,
      409: problem('A proposal with this id exists'),
      413: problem('The body is larger than 64 KiB'),
      429: limited('urn:genai:problem:proposals-full: 20 proposals are open on the block'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/blocks/{publisher}/{id}/draft/proposals/{proposal}',
    summary:
      'Close an open proposal as taken or dismissed, for everyone on the draft. Taking it does not apply it: the client sends its ops to the draft. Needs manage-services and a change reason, only while blockStudio is on; audited',
    request: {
      params: params.extend({ proposal: pathParam('proposal', 'q3v1b2c4d5e6f7g8') }),
      headers: changeReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({ outcome: z.enum(['accepted', 'dismissed']) }),
          },
        },
      },
    },
    responses: {
      204: {
        description: 'Closed',
        headers: z.object({
          'genai-task': z.string().openapi({ description: 'The audit task that recorded it' }),
        }),
      },
      400: problem('No change-reason, or the outcome is missing'),
      ...errors,
      404: problem('No open proposal by that id, or see the other reasons for 404'),
    },
  }),
];
