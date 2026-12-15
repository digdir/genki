import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { demoBriefMaxChars, maxCostCapUsd } from '@genai/contracts';
import { demoStep, voiceSampleFailure } from '../demos.js';
import { changeReason, problemContent } from '../http.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });

const editorOnly = {
  401: problem('Not authenticated'),
  403: problem('Not allowed to edit demos'),
} as const;

const recorderOnly = {
  401: problem(
    "urn:genai:problem:recorder-key: no valid recorder key in x-recorder-key and no Entra token of the recorder's workload identity",
  ),
} as const;

const recorderKey = z.object({
  'x-recorder-key': z.string().optional(),
  authorization: z.string().optional(),
});

const idParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'playground' }),
});
const sceneParams = idParam.extend({
  sceneId: z.string().openapi({ param: { name: 'sceneId', in: 'path' }, example: 's3' }),
});
const changeParams = idParam.extend({
  changeId: z.string().openapi({ param: { name: 'changeId', in: 'path' } }),
});
const previewParam = z.object({
  previewId: z.string().openapi({ param: { name: 'previewId', in: 'path' } }),
});

const Scene = demoStep.and(z.object({ id: z.string() }));

const Change = z
  .object({
    id: z.string().describe('The change id, for POST .../changes/{changeId}/undo'),
    sceneId: z.string().nullable().describe('The scene, or null for a field of the whole film'),
    field: z
      .string()
      .describe(
        'A scene field (say, chapter, page, focus, scene, hold, still, music, effect, cardEffect, spoken), a film field (title, intro, outro, respell, style, voice, music, density, exampleData), or step for a scene inserted (before null) or removed (after null)',
      ),
    before: z.unknown(),
    after: z.unknown(),
    position: z.number().int().optional().describe('Where an inserted or removed scene sits'),
    afterScene: z
      .string()
      .nullable()
      .optional()
      .describe('The scene an inserted or removed scene follows, null when it is first'),
  })
  .openapi('DemoChange');

const Proposal = z
  .object({
    kind: z.enum(['recording', 'retake']),
    silent: z.boolean().optional(),
    sceneIds: z.array(z.string()).optional(),
    estimateUsd: z.number(),
    capUsd: z.number(),
    reason: z.string(),
  })
  .describe('A run the director proposes; only the person starts it, with a priced button');

const Message = z.object({
  id: z.string(),
  role: z.enum(['user', 'director']),
  text: z.string(),
  at: z.string(),
  by: z.string().optional(),
  sceneId: z.string().optional(),
  runId: z.string().optional().describe('The task of the director run, for the run timeline'),
  costNok: z.number().optional(),
  costUsd: z.number().nullable().optional(),
  changes: z.array(Change).optional(),
  proposals: z.array(Proposal).optional(),
  undone: z.boolean().optional().describe('Every change of this director reply is undone'),
});

const optionalReason = z.object({
  'change-reason': z
    .string()
    .optional()
    .describe('Kept as the audit reason; a fixed one is used without it, never the message'),
});

const sceneTags = z
  .record(z.string(), z.string())
  .describe('The if-match tag of each scene, by scene id');

const Preview = z.object({
  id: z.string(),
  voice: z.string(),
  text: z.string(),
  status: z.enum(['queued', 'ready', 'failed']),
  needsApproval: z.boolean(),
  costCapUsd: z.number().optional(),
  costUsd: z.number().optional(),
  failure: z.string().optional(),
  audio: z.string().optional().describe('The path of the mp3 once it is ready'),
});

const routes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/demos/{id}/director',
    summary: 'The conversation with the demo director about one demo, oldest message first',
    request: { params: idParam },
    responses: {
      200: json(
        z.object({
          threadId: z.string().nullable(),
          demoVersion: z.number().int(),
          sceneTags,
          messages: z.array(Message),
        }),
        'The thread',
      ),
      ...editorOnly,
      404: problem('No such demo'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/{id}/director',
    summary:
      'Send the demo director a message; it edits the scenes with its tools through the model gate and saves the changes it made (demo editors, audited as platform.demo.draft)',
    request: {
      params: idParam,
      headers: optionalReason,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              message: z.string().min(1).max(demoBriefMaxChars),
              sceneId: z.string().optional().describe('The scene the person is looking at'),
            }),
          },
        },
      },
    },
    responses: {
      200: json(
        z.object({
          threadId: z.string(),
          reply: z.string(),
          changes: z.array(Change).describe('What was saved, each undoable'),
          skipped: z
            .array(Change)
            .describe('Changes not saved, since a person changed the scene meanwhile'),
          proposals: z.array(Proposal),
          refused: z
            .array(z.object({ path: z.string(), message: z.string() }))
            .optional()
            .describe('Why nothing was saved when the final demo broke a rule'),
          runId: z.string(),
          usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() }),
          costUsd: z.number().nullable().describe('null until a USD/NOK rate is known'),
          costNok: z.number(),
          demoVersion: z.number().int(),
        }),
        'The reply and the saved changes',
      ),
      400: problem('No message, a key-like value, or a sceneId not in the demo'),
      ...editorOnly,
      404: problem('No such demo'),
      409: problem('The demo moved on while the changes were saved'),
      429: problem(
        'urn:genai:problem:demo-writer-budget: the demo AI has used writerDailyTokens today',
      ),
      502: problem('urn:genai:problem:demo-director-failed: the model did not answer'),
      503: problem(
        'urn:genai:problem:demo-director-unavailable: the demo-director service or its model is not set up',
      ),
    },
  }),
  createRoute({
    method: 'patch',
    path: '/operator/demos/{id}/scenes/{sceneId}',
    summary:
      'Change fields of one scene; if-match is the scene tag, so edits of other scenes never clash (demo editors, audited as platform.demo.save)',
    request: {
      params: sceneParams,
      headers: changeReason.extend({
        'if-match': z.string().openapi({ description: 'The scene tag from sceneTags or etag' }),
      }),
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z
              .record(z.string(), z.unknown())
              .describe('Scene fields to set; null removes a field'),
          },
        },
      },
    },
    responses: {
      200: json(
        z.object({
          scene: Scene,
          etag: z.string(),
          changes: z.array(Change),
          demoVersion: z.number().int(),
        }),
        'Saved',
      ),
      400: problem('An unknown field, a change that breaks the demo rules, or missing reason'),
      ...editorOnly,
      404: problem('No such demo or scene'),
      409: problem(
        'urn:genai:problem:scene-changed: the scene changed since its version; etag carries the new one',
      ),
      428: problem('No if-match'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/{id}/changes/{changeId}/undo',
    summary:
      'Undo one change by its id, or every change of a director reply by its runId, while each field still holds what the change wrote (demo editors, audited as platform.demo.save)',
    request: { params: changeParams, headers: changeReason },
    responses: {
      200: json(
        z.object({ undone: z.array(z.string()), demoVersion: z.number().int(), sceneTags }),
        'Undone',
      ),
      400: problem('Missing reason'),
      ...editorOnly,
      404: problem('No such change on this demo'),
      409: problem(
        'urn:genai:problem:change-superseded: already undone, or the field changed since',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/{id}/scenes/{sceneId}/preview-line',
    summary:
      "Hear one line in the demo's voice: the same voice and text is read once and kept, so asking again is free (demo editors, audited as platform.demo.recording.start)",
    request: {
      params: sceneParams,
      headers: optionalReason,
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z.object({
              say: z
                .string()
                .optional()
                .describe('The line to hear instead of the stored one, such as one being written'),
              costCapUsd: z
                .number()
                .positive()
                .max(maxCostCapUsd)
                .optional()
                .describe('The approved cost, needed when the voice is read by a model'),
            }),
          },
        },
      },
    },
    responses: {
      200: json(Preview, 'Ready: fetch audio'),
      202: json(Preview, 'Queued for the recorder'),
      400: problem('A line over 300 characters, or no costCapUsd for a model voice'),
      ...editorOnly,
      404: problem('No such demo or scene'),
      503: problem('urn:genai:problem:recorder-not-set-up: no recorder makes previews'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-line-previews/{previewId}',
    summary: 'A line preview and its status',
    request: { params: previewParam },
    responses: {
      200: json(Preview, 'The preview'),
      ...editorOnly,
      404: problem('No such preview'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-line-previews/{previewId}/audio',
    summary: 'The mp3 of a ready line preview',
    request: { params: previewParam },
    responses: {
      200: { description: 'The mp3', content: { 'audio/mpeg': { schema: z.string() } } },
      ...editorOnly,
      404: problem('No ready preview'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/recorder/line-previews',
    summary: 'Queued line previews, oldest first (the recorder only)',
    request: { headers: recorderKey, query: z.object({ status: z.literal('queued') }) },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              id: z.string(),
              voice: z.string(),
              language: z.string(),
              text: z.string(),
              respell: z.record(z.string(), z.string()).optional(),
              costCapUsd: z.number().optional(),
            }),
          ),
        }),
        'The queue',
      ),
      400: problem('status is not queued'),
      ...recorderOnly,
    },
  }),
  createRoute({
    method: 'put',
    path: '/recorder/line-previews/{previewId}',
    summary: 'Upload the mp3 of a queued preview (the recorder only)',
    request: {
      params: previewParam,
      headers: recorderKey,
      query: z.object({ costUsd: z.string().optional() }),
      body: { required: true, content: { 'audio/mpeg': { schema: z.string() } } },
    },
    responses: {
      200: json(Preview, 'Ready'),
      400: problem('An empty file or an invalid cost'),
      ...recorderOnly,
      404: problem('No such preview'),
      409: problem('urn:genai:problem:line-preview-not-queued: the preview is not queued'),
      413: problem('urn:genai:problem:file-too-large: more than 1 MiB'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/recorder/line-previews/{previewId}/fail',
    summary: 'Mark a queued preview as failed (the recorder only)',
    request: {
      params: previewParam,
      headers: recorderKey,
      body: { required: true, content: { 'application/json': { schema: voiceSampleFailure } } },
    },
    responses: {
      200: json(Preview, 'Failed'),
      400: problem('Invalid body'),
      ...recorderOnly,
      404: problem('No such preview'),
      409: problem('urn:genai:problem:line-preview-not-queued: the preview is not queued'),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentDemoDirectorRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of routes) registry.registerPath(route);
};
