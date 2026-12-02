import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { directorRequest, maxDirectorBodyBytes } from '../demo-cut-request.js';
import { problemContent } from '../http.js';

const problem = (description: string) => ({ description, content: problemContent });

const recorderKey = z.object({
  'x-recorder-key': z
    .string()
    .optional()
    .openapi({ description: "The recorder's key, or instead an authorization header" }),
  authorization: z.string().optional().openapi({
    description:
      "Bearer and an Entra application token of the recorder's workload identity for GENAI_DEMO_RECORDER_AUDIENCE",
  }),
});

const recordingParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
});

const Usage = z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() });

const routes = (): RouteConfig[] => [
  createRoute({
    method: 'post',
    path: '/recorder/recordings/{id}/director',
    summary:
      "One call of the film director (the platform service demo-director-cut) through the model gate, within what is left of the recording's approved cost cap, audited as platform.demo.draft (the recorder only)",
    request: {
      params: recordingParam,
      headers: recorderKey,
      body: {
        required: true,
        content: { 'application/json': { schema: directorRequest } },
        description:
          'task (direct, review or revise), the parts in order (text, or a JPEG image as base64, at most 60 images of 512 KiB) and optionally spentUsd, what the recorder has spent of the cap on other calls',
      },
    },
    responses: {
      200: {
        description: 'The model answer, its tokens, its cost and what is left of the cap',
        content: {
          'application/json': {
            schema: z.object({
              text: z.string(),
              usage: Usage,
              costUsd: z.number(),
              leftUsd: z.number(),
            }),
          },
        },
      },
      400: problem('Invalid body'),
      401: problem(
        "urn:genai:problem:recorder-key: no valid recorder key in x-recorder-key and no Entra token of the recorder's workload identity",
      ),
      403: problem(
        'urn:genai:problem:requester-not-admitted: in lockdown, the person who approved the cost cap could not use models when they queued the recording',
      ),
      404: problem('No such recording'),
      409: problem(
        'urn:genai:problem:recording-finished: the recording is not queued or running; urn:genai:problem:no-cost-cap: the recording has no approved cost cap; urn:genai:problem:cost-cap-reached: the next call could cost more than is left of the cap (leftUsd)',
      ),
      413: problem(`urn:genai:problem:file-too-large: more than ${maxDirectorBodyBytes} bytes`),
      502: problem(
        'urn:genai:problem:director-failed: the model did not answer; what the call cost is in usage and costUsd',
      ),
      503: problem(
        'urn:genai:problem:director-not-set-up: the service, its model, its prices or the USD/NOK rate are missing',
      ),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentDemoCutRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of routes()) registry.registerPath(route);
};
