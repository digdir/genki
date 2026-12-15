import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import {
  demoDraftRequest,
  demoFields,
  demoSettings,
  demoSpec,
  lineScore,
  soundReport,
  recordingFailure,
  recordingRequest,
  recordingFinish,
  recordingStart,
  recordingStatuses,
  voiceSampleFailure,
  voiceSampleRequest,
  voiceSampleStatuses,
} from '../demos.js';
import { changeReason, problemContent } from '../http.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });

const viewerOnly = {
  401: problem('Not authenticated'),
  403: problem('Not allowed to see demos'),
} as const;

const recorderOnly = {
  401: problem(
    "urn:genai:problem:recorder-key: no valid recorder key in x-recorder-key and no Entra token of the recorder's workload identity",
  ),
} as const;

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

const idParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'playground' }),
});
const recordingParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
});
const fileParams = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
  name: z
    .string()
    .openapi({ param: { name: 'name', in: 'path' }, example: 'demo.mp4' })
    .describe(
      'demo.mp4, demo.srt, poster.jpg, contact.jpg, sample.mp3, step-{n}.png after each step, failed-step-{n}.png, capture.mp4, events.json, edl.json, edl-round-{0-3}.json, review-round-{1-3}.json, voice-{hash}.mp3 or voice-{hash}.words.json',
    ),
});

const RecordingFile = z.object({
  name: z.string(),
  size: z.number().int(),
  contentType: z.string(),
});

const Recording = z
  .object({
    id: z.string(),
    demo: z.string(),
    demoVersion: z.number().int(),
    genkiVersion: z.string(),
    status: z.enum(recordingStatuses),
    steps: z.number().int(),
    narrated: z.boolean(),
    voice: z.string().optional(),
    startedAt: z.string(),
    finishedAt: z.string().optional(),
    seconds: z.number().optional(),
    files: z.array(RecordingFile),
    failure: recordingFailure.optional(),
    requestedBy: z.string().optional().describe('Who asked for it from the console'),
    upTo: z
      .number()
      .int()
      .optional()
      .describe('A trial of the first steps only, kept out of the library'),
    cancelledBy: z.string().optional(),
    editOf: z.string().optional().describe('The recording whose film this one edits'),
    instruction: z.string().optional().describe('The change asked for in an edit'),
    costCapUsd: z
      .number()
      .optional()
      .describe(
        'The most the recorder may spend on models for this recording, approved by the requester',
      ),
    requesterAdmitted: z
      .boolean()
      .optional()
      .describe(
        'Whether the requester could use models in lockdown when they approved costCapUsd; the director runs with model admission only then',
      ),
    costUsd: z.number().optional().describe('What the recorder spent on models'),
    lines: z
      .array(lineScore)
      .optional()
      .describe(
        'How each voiced line was heard back: takes read, score (0 is clean), missing and extra words, key terms missed and pace',
      ),
    sound: soundReport
      .optional()
      .describe(
        'Integrated loudness in LUFS of the voice, the music and the mix, and the peak in dBFS',
      ),
    retakeOf: z
      .string()
      .optional()
      .describe('The film whose other steps this recording keeps, taking only retakeSteps again'),
    retakeSteps: z
      .array(z.number().int())
      .optional()
      .describe('The steps recorded again, by number from 1'),
  })
  .openapi('DemoRecording');

const RecordingInDemo = Recording.extend({
  changedSteps: z
    .array(z.number().int())
    .optional()
    .describe(
      'On a finished full recording: the steps whose text or spoken line differs from the demo as it is stored now',
    ),
});

const voiceParam = z.object({
  voice: z
    .string()
    .openapi({ param: { name: 'voice', in: 'path' }, example: 'nb-NO-PernilleNeural' }),
});

const VoiceSample = z
  .object({
    voice: z.string(),
    status: z
      .enum(['none', ...voiceSampleStatuses])
      .describe('none: no sample yet; queued: asked for; ready: GET .../sample plays it'),
    needsApproval: z
      .boolean()
      .describe('A model or ElevenLabs voice: asking for its sample needs costCapUsd'),
    costCapUsd: z.number().optional(),
    costUsd: z.number().optional(),
    failure: z.string().optional(),
  })
  .openapi('DemoVoiceSample');

const recorder = z
  .enum(['job', 'scheduled', 'workflow'])
  .describe(
    'job: a recorder job takes a queued recording at once; scheduled: the demo-recorder workflow picks it up within minutes; workflow: recordings come only from the hand-run demos workflow',
  );

const Settings = demoSettings
  .extend({
    version: z.number().int().describe('0 while the defaults are in use'),
    updatedBy: z.string().optional(),
    updatedAt: z.string().optional(),
    recorder,
    sample: z
      .object({ recording: z.string(), file: z.literal('sample.mp3') })
      .optional()
      .describe('A recording file with a sample of the default voice'),
  })
  .openapi('DemoSettings');

const Storyboard = z
  .object({
    approved: z
      .boolean()
      .describe(
        'The stored storyboard is approved, by a person starting a silent recording of every step or by the approve route; a full recording needs this',
      ),
    ownDraft: z
      .boolean()
      .describe(
        'The caller saved the latest version and every version since the approved one, so the console acts on it without asking for a reason',
      ),
    approvedVersion: z
      .number()
      .int()
      .optional()
      .describe('The newest approved version; a version saved by the seeding counts as approved'),
    approvedBy: z.string().optional(),
    approvedAt: z.string().optional(),
  })
  .openapi('DemoStoryboard');

const Demo = demoFields
  .extend({
    id: z.string(),
    version: z.number().int(),
    updatedBy: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Demo');

const DemoInLibrary = Demo.extend({
  storyboard: Storyboard,
  latest: Recording.optional().describe(
    'The newest full recording that ended, whatever its result',
  ),
  recorded: Recording.optional().describe('The newest full recording that finished'),
  open: Recording.optional().describe('A recording that is queued or running'),
  editions: z
    .number()
    .int()
    .describe('How many full recordings finished as recorded, edits of a film included'),
});

const Problem = z.object({ path: z.string(), message: z.string() });

const ServiceAppTarget = z
  .union([
    z.object({ hostname: z.string(), origin: z.string(), environment: z.string() }),
    z.object({ problem: z.string(), message: z.string() }),
  ])
  .describe(
    "Only for a demo of a service's app: the active hostname it records on in the demo settings' test organisation, prod first, or why there is none",
  );

const serviceAppProblem = problem(
  "urn:genai:problem:demo-tenant-not-set, demo-service-not-in-tenant or demo-service-not-hosted: the demo settings name no test organisation, the service is not one of its services, or it has no active hostname; urn:genai:problem:demo-service-app-sign-in-off: the recorder signs in to a service's app only on the test tier",
);

const genkiVersion = z
  .string()
  .nullable()
  .describe('The version this API runs; a recording on another version is out of date');

export const demoRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/demos',
    summary: 'The demo library: every demo with its newest and newest finished recording',
    responses: {
      200: json(z.object({ genkiVersion, recorder, data: z.array(DemoInLibrary) }), 'Demos'),
      ...viewerOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demos/{id}',
    summary: 'One demo with every recording, newest first',
    request: { params: idParam },
    responses: {
      200: json(
        Demo.extend({
          serviceApp: ServiceAppTarget.optional(),
          genkiVersion,
          recorder,
          storyboard: Storyboard,
          sceneTags: z
            .record(z.string(), z.string())
            .describe(
              'The if-match tag of each scene by its id; every step carries an id here, s1, s2 and on for one stored without, and its tag as version, which a save drops',
            ),
          recordings: z.array(RecordingInDemo),
        }),
        'The demo',
      ),
      ...viewerOnly,
      404: problem('No such demo'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/demos/{id}',
    summary:
      'Save a new version of a demo, as JSON or as the YAML of demos/*.yaml (demo editors, audited)',
    request: {
      params: idParam,
      headers: changeReason.extend({
        'if-match': z
          .string()
          .optional()
          .openapi({ description: 'The version you read; 409 if it moved' }),
      }),
      body: {
        required: true,
        content: {
          'application/json': { schema: demoSpec },
          'application/yaml': { schema: z.string() },
        },
      },
    },
    responses: {
      200: json(Demo, 'Saved as a new version'),
      201: json(Demo, 'Created'),
      400: problem('Invalid demo or missing reason'),
      ...viewerOnly,
      409: problem(
        "The demo moved past the version in if-match; for a demo of a service's app, urn:genai:problem:demo-tenant-not-set or demo-service-not-in-tenant",
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/demos/{id}',
    summary:
      'Delete a demo and remove its recordings and their files; the versions stay in the history (demo editors, audited as platform.demo.delete)',
    request: {
      params: idParam,
      headers: changeReason.extend({
        'if-match': z
          .string()
          .optional()
          .openapi({ description: 'The version you read; 409 if it moved' }),
      }),
    },
    responses: {
      204: { description: 'Deleted' },
      400: problem('Missing reason'),
      ...viewerOnly,
      404: problem('No such demo'),
      409: problem(
        'urn:genai:problem:recording-open: the demo has a queued or running recording, cancel it first; or the demo moved past the version in if-match',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/validate',
    summary:
      'Check a full demo, as JSON or as the YAML of demos/*.yaml, without saving it (demo editors, not audited)',
    request: {
      body: {
        required: true,
        content: {
          'application/json': { schema: demoSpec },
          'application/yaml': { schema: z.string() },
        },
      },
    },
    responses: {
      200: json(
        z.object({
          valid: z.boolean().describe('PUT /operator/demos/{id} would take it'),
          spec: demoSpec.optional().describe('The demo as it would be stored'),
          errors: z.array(Problem).optional().describe('Why PUT would refuse it'),
          warnings: z
            .array(Problem)
            .describe(
              'Allowed but likely wrong: a path or page outside the known screens, a cue word the step does not say, or a claim without a source',
            ),
        }),
        'The result of the check',
      ),
      ...viewerOnly,
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/{id}/storyboard',
    summary:
      'Approve the storyboard of a stored demo version, which a full recording needs (demo editors, audited as platform.demo.save)',
    request: {
      params: idParam,
      headers: changeReason.extend({
        'if-match': z.string().openapi({ description: 'The demo version you approve' }),
      }),
    },
    responses: {
      200: json(Storyboard, 'Approved'),
      400: problem('No if-match or missing reason'),
      ...viewerOnly,
      404: problem('No such demo'),
      409: problem('The demo moved past the version in if-match'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demos/{id}/recordings',
    summary:
      'Queue a recording of the demo as it is stored now, a silent trial of its first steps, an edit of a recorded film by an instruction, or a retake of some steps of a recorded film that keeps the others (demo editors, audited as platform.demo.recording.start)',
    request: {
      params: idParam,
      headers: changeReason,
      body: { required: false, content: { 'application/json': { schema: recordingRequest } } },
    },
    responses: {
      202: json(Recording, 'Queued for the recorder'),
      400: problem(
        'Invalid body, upTo or retakeSteps past the last step, editOf or retakeOf not a recorded recording of the demo with capture.mp4, events.json and edl.json, a retake of a film with another number of steps than the demo, no costCapUsd for an edit or a voice read by a model, or missing reason',
      ),
      ...viewerOnly,
      404: problem('No such demo'),
      409: problem(
        'urn:genai:problem:recording-open: the demo has a recording that has not ended; urn:genai:problem:storyboard-not-approved: a full recording (no upTo or editOf, and no retakeOf unless it retakes every step) of a version whose storyboard is not approved; urn:genai:problem:claim-without-source: a voiced recording of a demo with a claim that has no source; for a demo of the app of a service, urn:genai:problem:demo-tenant-not-set, demo-service-not-in-tenant, demo-service-not-hosted or demo-service-app-sign-in-off',
      ),
      503: problem(
        'urn:genai:problem:recorder-not-set-up: no recorder here; record with the demos workflow',
      ),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/recordings/{id}/cancel',
    summary:
      'Cancel a queued or running recording (demo editors, audited as platform.demo.recording.finish)',
    request: { params: recordingParam, headers: changeReason },
    responses: {
      200: json(Recording, 'Cancelled'),
      400: problem('Missing reason'),
      ...viewerOnly,
      404: problem('No such recording'),
      409: problem('urn:genai:problem:recording-finished: the recording has ended'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-settings',
    summary: 'The settings for recording demos',
    responses: { 200: json(Settings, 'The settings'), ...viewerOnly },
  }),
  createRoute({
    method: 'put',
    path: '/operator/demo-settings',
    summary: 'Save the settings for recording demos (demo editors, audited as platform.demo.save)',
    request: {
      headers: changeReason.extend({
        'if-match': z
          .string()
          .optional()
          .openapi({ description: 'The version you read; 409 if it moved' }),
      }),
      body: { required: true, content: { 'application/json': { schema: demoSettings } } },
    },
    responses: {
      200: json(Settings, 'Saved'),
      400: problem('Invalid settings or missing reason'),
      ...viewerOnly,
      409: problem('The settings moved past the version in if-match'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/recordings/{id}',
    summary: 'One recording of a demo',
    request: { params: recordingParam },
    responses: {
      200: json(Recording, 'The recording'),
      ...viewerOnly,
      404: problem('No such recording'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/recordings/{id}/files/{name}',
    summary:
      "One file of a recording: the video, its subtitles, a still, or a failed step's screenshot",
    request: { params: fileParams },
    responses: {
      200: {
        description: 'The file',
        content: {
          'video/mp4': { schema: z.string().openapi({ format: 'binary' }) },
          'application/x-subrip': { schema: z.string() },
          'image/jpeg': { schema: z.string().openapi({ format: 'binary' }) },
          'image/png': { schema: z.string().openapi({ format: 'binary' }) },
          'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) },
          'application/json': { schema: z.unknown() },
        },
      },
      ...viewerOnly,
      404: problem('No such recording or file'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/recorder/recordings',
    summary: 'The queued recordings, oldest first, by id and demo (the recorder only)',
    request: {
      query: z.object({
        status: z.enum(['queued']).openapi({ param: { name: 'status', in: 'query' } }),
      }),
      headers: recorderKey,
    },
    responses: {
      200: json(
        z.object({
          data: z.array(
            z.object({
              id: z.string(),
              demo: z.string(),
              editOf: z.string().optional(),
              instruction: z.string().optional(),
              retakeOf: z.string().optional(),
              retakeSteps: z.array(z.number().int()).optional(),
            }),
          ),
        }),
        'Queued recordings',
      ),
      400: problem('status is not queued'),
      ...recorderOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/recorder/recordings/{id}',
    summary:
      'A recording with the demo version it records and the recording settings (the recorder only)',
    request: { params: recordingParam, headers: recorderKey },
    responses: {
      200: json(
        Recording.extend({
          demoSpec,
          serviceApp: ServiceAppTarget.optional(),
          settings: demoSettings.pick({ voice: true, viewport: true, tenant: true, login: true }),
        }),
        'The recording',
      ),
      ...recorderOnly,
      404: problem('No such recording'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/recorder/recordings/{id}/app-session',
    summary:
      "A one-time address, valid for 60 seconds, that signs the recorder's browser in to the service's hosted app a running recording films, for that hostname only, with use of that service and nothing else; the session ends with the recording (the recorder only, test tier, audited as platform.demo.app-session)",
    request: { params: recordingParam, headers: recorderKey },
    responses: {
      200: json(
        z.object({
          hostname: z.string(),
          origin: z.string(),
          signIn: z.string().describe('https://{hostname}/auth/recorder?code=...'),
        }),
        'The sign-in address',
      ),
      400: problem("The recording is not of a service's app"),
      ...recorderOnly,
      404: problem('No such recording'),
      409: serviceAppProblem,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-service-apps',
    summary:
      "The services of the demo settings' test organisation that a demo can record, each on its active hostname, prod first",
    responses: {
      200: json(
        z.object({
          tenant: z.string().nullable(),
          signIn: z.boolean().describe('Whether the recorder may sign in to them here'),
          data: z.array(
            z.object({
              service: z.string(),
              name: z.union([z.string(), z.object({ nb: z.string(), en: z.string() })]),
              hostname: z.string(),
              origin: z.string(),
              environment: z.string(),
            }),
          ),
        }),
        'The services',
      ),
      ...viewerOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/recorder/recordings/{id}/files/{name}',
    summary:
      'One file of a recorded recording that a queued or running edit or retake points at with editOf or retakeOf (the recorder only)',
    request: { params: fileParams, headers: recorderKey },
    responses: {
      200: {
        description: 'The file',
        content: {
          'video/mp4': { schema: z.string().openapi({ format: 'binary' }) },
          'image/png': { schema: z.string().openapi({ format: 'binary' }) },
          'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) },
          'application/json': { schema: z.unknown() },
        },
      },
      ...recorderOnly,
      404: problem('No such file, or no open edit or retake of the recording'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/recorder/demos/{id}/recordings',
    summary:
      'Start a recording of the demo as it is stored now, or take up a queued one named by recording (the recorder only)',
    request: {
      params: idParam,
      headers: recorderKey,
      body: { required: true, content: { 'application/json': { schema: recordingStart } } },
    },
    responses: {
      201: json(Recording, 'The recording, running'),
      400: problem('Invalid body'),
      ...recorderOnly,
      404: problem('No such demo, or a queued recording of another demo'),
      409: problem(
        'urn:genai:problem:recording-open: another recording of the demo has not ended; urn:genai:problem:recording-finished: the queued recording was cancelled',
      ),
    },
  }),
  createRoute({
    method: 'put',
    path: '/recorder/recordings/{id}/files/{name}',
    summary: 'Upload one file of a running recording (the recorder only)',
    request: {
      params: fileParams,
      headers: recorderKey,
      body: {
        required: true,
        content: {
          'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
    },
    responses: {
      200: json(RecordingFile, 'Stored'),
      400: problem('Empty file'),
      ...recorderOnly,
      404: problem('No such recording, or a file name the recording does not take'),
      409: problem('urn:genai:problem:recording-finished: the recording has finished'),
      413: problem('urn:genai:problem:file-too-large: the file is too large'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/recorder/recordings/{id}/finish',
    summary: 'Finish a running recording as recorded or failed (the recorder only)',
    request: {
      params: recordingParam,
      headers: recorderKey,
      body: { required: true, content: { 'application/json': { schema: recordingFinish } } },
    },
    responses: {
      200: json(Recording, 'The finished recording'),
      400: problem('Invalid body, no demo.mp4 for a recorded one, or no failure for a failed one'),
      ...recorderOnly,
      404: problem('No such recording'),
      409: problem('urn:genai:problem:recording-finished: the recording has finished'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demo-drafts',
    summary:
      'Draft a demo from a description in plain language, or change the stored demo named in demo, with the demo writer model through the model gate (audited as platform.demo.draft), or by rules when no model is set up; nothing is saved (demo editors)',
    request: {
      body: { required: true, content: { 'application/json': { schema: demoDraftRequest } } },
    },
    responses: {
      200: json(
        z.object({
          drafter: z
            .enum(['model', 'rules'])
            .describe('What drafted it: the demo writer model, or rules when no model is set up'),
          model: z.string().optional().describe('The model that drafted it'),
          spec: demoSpec,
          usage: z
            .object({
              tokens: z.number().int(),
              costNok: z.number(),
              budgetLeftToday: z.number().int(),
              dailyBudget: z.number().int(),
            })
            .optional()
            .describe("The draft's tokens and cost, and what is left of writerDailyTokens today"),
        }),
        'A draft to edit and save with PUT /operator/demos/{id}',
      ),
      400: problem('No description, or a draft by rules that is not a valid demo'),
      ...viewerOnly,
      404: problem('No demo with the id in demo'),
      409: problem(
        "A draft of a service's app: urn:genai:problem:demo-tenant-not-set or demo-service-not-in-tenant",
      ),
      429: problem(
        'urn:genai:problem:demo-writer-budget: the demo writer has used its tokens today',
      ),
      502: problem(
        'urn:genai:problem:demo-draft-invalid: the model answered something that is not a valid demo, and again when sent the errors once to correct it while the writer tokens of the day last (otherwise after the first answer); refused whole, with the errors of the last answer (a path steps.N is scene N+1). urn:genai:problem:demo-writer-failed: the model did not answer',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-voices',
    summary: 'Every listed demo voice with whether it has a sample to listen to',
    responses: {
      200: json(z.object({ recorder, data: z.array(VoiceSample) }), 'Voices'),
      ...viewerOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/demo-voices/{voice}/sample',
    summary: 'The stored sample of a voice',
    request: { params: voiceParam },
    responses: {
      200: {
        description: 'The sample',
        content: { 'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      ...viewerOnly,
      404: problem('No such voice, or no sample yet'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/demo-voices/{voice}/sample',
    summary:
      'Ask the recorder for a sample of a voice, made once; a model or ElevenLabs voice needs costCapUsd (demo editors, audited as platform.demo.recording.start)',
    request: {
      params: voiceParam,
      headers: changeReason,
      body: { required: false, content: { 'application/json': { schema: voiceSampleRequest } } },
    },
    responses: {
      202: json(VoiceSample, 'Queued for the recorder'),
      400: problem('Invalid body, no costCapUsd for a priced voice, or missing reason'),
      ...viewerOnly,
      404: problem('No such voice'),
      409: problem(
        'urn:genai:problem:voice-sample-exists: the voice has a sample or one is queued; urn:genai:problem:recording-open: the recorder job has a recording open',
      ),
      503: problem(
        'urn:genai:problem:recorder-not-set-up: no recorder here, or the recorder job did not start',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/recorder/voice-samples',
    summary:
      'Samples to make: queued ones, oldest first, or the Azure Speech voices with none (the recorder only)',
    request: {
      query: z.object({
        status: z.enum(['queued', 'missing']).openapi({ param: { name: 'status', in: 'query' } }),
      }),
      headers: recorderKey,
    },
    responses: {
      200: json(
        z.object({
          data: z.array(z.object({ voice: z.string(), costCapUsd: z.number().optional() })),
        }),
        'Voices',
      ),
      400: problem('status is not queued or missing'),
      ...recorderOnly,
    },
  }),
  createRoute({
    method: 'put',
    path: '/recorder/voice-samples/{voice}',
    summary:
      'Store the sample of a voice that was asked for, or of an Azure Speech voice without one (the recorder only, audited as platform.demo.recording.finish)',
    request: {
      params: voiceParam,
      headers: recorderKey,
      query: z.object({
        costUsd: z
          .string()
          .optional()
          .openapi({ param: { name: 'costUsd', in: 'query' }, description: 'What it cost' }),
      }),
      body: {
        required: true,
        content: { 'audio/mpeg': { schema: z.string().openapi({ format: 'binary' }) } },
      },
    },
    responses: {
      200: json(VoiceSample, 'Stored'),
      400: problem('Empty file or invalid costUsd'),
      ...recorderOnly,
      404: problem('No such voice'),
      409: problem(
        'urn:genai:problem:voice-sample-not-requested: a priced voice whose sample nobody asked for, or a voice that has one',
      ),
      413: problem('urn:genai:problem:file-too-large: more than 1 MiB'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/recorder/voice-samples/{voice}/fail',
    summary: 'Mark a queued sample as failed, so it can be asked for again (the recorder only)',
    request: {
      params: voiceParam,
      headers: recorderKey,
      body: { required: true, content: { 'application/json': { schema: voiceSampleFailure } } },
    },
    responses: {
      200: json(VoiceSample, 'Failed'),
      400: problem('Invalid body'),
      ...recorderOnly,
      404: problem('No such voice'),
      409: problem('urn:genai:problem:recording-finished: no sample of the voice is queued'),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentDemoRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of demoRoutes) registry.registerPath(route);
};
