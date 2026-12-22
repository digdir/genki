import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { maxLeftOut, maxLeftOutId } from '@genai/contracts';
import { maxDocumentQueryLength } from '@genai/port-knowledge';
import type { PlatformModuleFactory } from './platform-modules.js';
import { keptDocumentRoutes } from './openapi/kept-documents.js';
import { memoryRoutes } from './openapi/memory.js';

const V1Error = z
  .object({
    error: z.object({
      message: z.string(),
      type: z.string(),
      param: z.string().nullable(),
      code: z.string(),
    }),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .openapi('V1Error');

const V1RunError = z
  .object({
    error: z.object({
      message: z.string(),
      type: z.string(),
      param: z.string().nullable(),
      code: z
        .string()
        .describe('`invoke_failed` for a run that failed, `internal_error` otherwise.'),
      failure_code: z
        .string()
        .optional()
        .describe(
          'Why the run failed: `model_error`, `deadline_exceeded`, `cancelled`, `strategy_error` or a code the run reported.',
        ),
      model_failed: z.boolean().optional(),
    }),
    conversation_id: z.string().optional(),
  })
  .openapi('V1RunError');

export const v1ErrorContent = { 'application/json': { schema: V1Error } };
const v1Error = (description: string) => ({ description, content: v1ErrorContent });

const FrontendProblem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    code: z.string().optional(),
    error: z.string().optional().describe('Same text as `title`; kept for headless-rag clients.'),
    errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  })
  .openapi('FrontendProblem');
const frontendProblem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: FrontendProblem } },
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

export const InputField = z
  .object({
    id: z.string(),
    label: z.string(),
    kind: z.enum([
      'text',
      'long-text',
      'choice',
      'multi-choice',
      'number',
      'year',
      'date',
      'organisation',
    ]),
    required: z.boolean().optional(),
    help: z.string().optional(),
    options: z.array(z.string()).optional(),
    optionsFrom: z
      .object({
        dataset: z.string(),
        facet: z.string(),
        min: z.number().optional(),
        max: z.number().optional(),
        pattern: z.string().optional(),
      })
      .optional(),
    default: z.union([z.string(), z.number(), z.array(z.string())]).optional(),
    dependsOn: z.string().optional(),
  })
  .openapi('InputField');

const DatasetFilter = z.object({
  field: z.string(),
  kinds: z.array(z.string()),
  'value-type': z
    .enum(['string', 'integer'])
    .describe('Send as `value-type` in `filters`; integer fields take integer options.'),
});

const ServiceDataset = z
  .object({
    id: z.string().describe('The dataset id, as in `/api/datasets/{id}`.'),
    tenant: z
      .string()
      .describe('The owner tenant: `tenant` for `/api/facets`, `/api/documents` and the ask body.'),
    'dataset-config-key': z
      .string()
      .describe(
        '`dataset-config-key` for `/api/facets` and `/api/documents`, `dataset_config_key` in the ask body.',
      ),
    filters: z.array(DatasetFilter),
  })
  .openapi('ServiceDataset');

const Model = z
  .object({
    id: z.string().describe('Send as `model`. Format `<service>__<variant>`.'),
    object: z.literal('model'),
    created: z.number().int(),
    owned_by: z.string(),
    title: z.string().optional(),
    description: z.string().optional().describe('The purpose of the service, as plain text.'),
    _agent_id: z
      .string()
      .optional()
      .describe('Same as `_service`, kept for headless-rag compatibility.'),
    _mode: z
      .string()
      .optional()
      .describe('Same as `_variant`, kept for headless-rag compatibility.'),
    _service: z.string().optional().describe('The service id. Group rows by this field.'),
    _service_title: z
      .string()
      .optional()
      .describe('The service name, the same on every row of the service.'),
    _variant: z.string().optional().describe('The variant id within the service.'),
    _variant_title: z
      .string()
      .optional()
      .describe('The variant name only, in the language of `Accept-Language`.'),
    _pickable: z
      .boolean()
      .describe(
        'Always present. `true` when an end user may pick this variant in chat. Never show a variant as a separate service.',
      ),
    _alias_of: z
      .string()
      .optional()
      .describe('On an alias row: the `id` it points to. Skip these rows in pickers.'),
    _default: z.literal(true).optional().describe('One entry per service: list these.'),
    _chat: z
      .boolean()
      .describe('Always present. `true` when the service wants a place in chat screens.'),
    _batch: z.literal(true).optional(),
    input_fields: z.array(InputField).optional(),
    _datasets: z
      .array(ServiceDataset)
      .optional()
      .describe('The datasets the service searches. Absent: the service takes no `filters`.'),
    _documents: z
      .object({
        accepts: z.array(z.string()),
        max_bytes: z.number().int(),
        max_count: z.number().int(),
      })
      .optional(),
    _media: z
      .object({
        accepts: z.array(z.string()),
        max_bytes: z.number().int(),
        max_count: z.number().int(),
      })
      .optional()
      .describe('Audio and image types the service takes as `input_audio` or `image_url` parts.'),
    _files: z
      .object({
        accepts: z.array(z.string()),
        max_bytes: z.number().int(),
        max_count: z.number().int(),
      })
      .optional()
      .describe('File types a step of the service takes, sent as `file` parts.'),
    status: z.literal('paused').optional(),
    status_reason: z.string().optional(),
  })
  .openapi('Model');

const ModelList = z
  .object({ object: z.literal('list'), data: z.array(Model) })
  .openapi('ModelList');

const Source = z
  .object({
    index: z
      .number()
      .int()
      .optional()
      .describe(
        'The N in `[N]` in the answer text. When the service cites excerpts, the lowest marker that cites this document; resolve `[N]` through `markers`.',
      ),
    title: z.string(),
    url: z.string().optional().describe('Present only for an http or https link people can open.'),
    document_id: z.string().optional(),
    excerpts: z.array(
      z.object({
        chunk_id: z.string(),
        text: z.string(),
        position: z.number().int().optional(),
        heading: z
          .string()
          .optional()
          .describe(
            'The section the excerpt is from: its heading path as plain text, levels joined by ` › `. Present only when the index gives the excerpt a heading.',
          ),
        page: z
          .number()
          .int()
          .optional()
          .describe(
            'The page of its file the excerpt starts on. Present only when the index gives the excerpt a page; answers stored before pages were kept have none.',
          ),
        page_end: z
          .number()
          .int()
          .optional()
          .describe('The page the excerpt ends on, present only when it is after `page`.'),
        url: z
          .string()
          .optional()
          .describe(
            "Where the excerpt opens. For a PDF excerpt with a `page`: its PDF opened at that page, `…#page=N`, the address the document's own record gives the excerpt's file, present only for an http or https PDF. For an excerpt of a web page with no `page`: the document's http or https page opened at the element the excerpt starts in, `…#<id>`, present only when the index knows that element's id. The source's `url` stays the document's page.",
          ),
        regions: z
          .array(
            z.object({
              page: z.number().int().describe('The page of the PDF, from 1.'),
              box: z
                .array(z.number())
                .length(4)
                .describe(
                  '`[x0, y0, x1, y1]` as fractions of the page from its top left, as a reader sees it.',
                ),
              start: z.number().int(),
              end: z.number().int(),
            }),
          )
          .optional()
          .describe(
            "Where the excerpt's text is on its PDF's pages: one entry per paragraph, heading or table and page, with the span of `text` it holds, `start` to `end` in Unicode code points, end exclusive (ADR 0095). Present only beside a PDF `url`, when the index knows the places; answers stored before places were kept have none.",
          ),
        markers: z
          .array(z.string())
          .optional()
          .describe('When the service cites excerpts: the markers that cite this excerpt.'),
      }),
    ),
    markers: z
      .array(z.string())
      .optional()
      .describe('When the service cites excerpts: the markers that cite this document.'),
    version: z.string().optional().describe('The document version, when known.'),
    published_at: z.string().optional().describe('The publish date, when known.'),
    publisher: z
      .string()
      .optional()
      .describe(
        "The organisation that published the document, several joined with a comma. Present only when the document's fields name one; on Kudos, the publisher, or the owners when Kudos lists none.",
      ),
    document_type: z
      .string()
      .optional()
      .describe(
        "The document's type, such as «Årsrapport»: its `document_type` field. Present only when the document's fields name one; on Kudos stored in the knowledge database, the type Kudos gives.",
      ),
    kind: z
      .literal('lookup')
      .optional()
      .describe(
        "`lookup` for a source from a tool's own data rather than a document, such as a sum in the state accounts or a lookup in Enhetsregisteret. Its one excerpt is Markdown in the answer's language (a line, a table or a list) that ends with the data's cite line and credit. The answer cites it `[N]` like a document when it uses its figures; uncited, it has no `index` and is listed after the answer's other sources.",
      ),
    credit: z
      .object({
        text: z
          .string()
          .describe("The credit the data's licence asks for, in the answer's language."),
        licence: z.string().optional().describe("The licence's address."),
        url: z.string().optional().describe("The data's own address."),
      })
      .optional()
      .describe(
        "On a `lookup`: whom the data is credited to and under which licence, such as NLOD 2.0. The excerpt's text already ends with `text`, so a client that shows the excerpt need not show it again.",
      ),
    own: z
      .enum(['conversation', 'kept'])
      .optional()
      .describe(
        "Present only on the person's own file: `conversation` for a file sent in this conversation, `kept` for a kept document or a project's document. Absent on answers stored before it was added.",
      ),
  })
  .passthrough()
  .openapi('Source');

const TextQuote = z
  .object({
    type: z.literal('TextQuoteSelector'),
    exact: z.string(),
    prefix: z.string(),
    suffix: z.string(),
  })
  .describe(
    'The words the marker rests on, found word for word in its excerpt text (W3C TextQuoteSelector). Present only when the model cited sentences of the excerpt.',
  );

const AnswerMarker = z.object({
  marker: z.string(),
  chunk_id: z.string(),
  document: z.string(),
  quote: TextQuote.optional(),
  quotes: z
    .array(TextQuote)
    .optional()
    .describe(
      'Every place the answer cites this excerpt with its own words, when there are two or more; `quote` is the first.',
    ),
});

const FigureText = z.object({ nb: z.string(), en: z.string() });

export const AnswerFigure = z
  .object({
    title: FigureText,
    table: z.object({
      columns: z.array(
        z.object({ key: z.string(), label: FigureText, numeric: z.boolean().optional() }),
      ),
      rows: z
        .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
        .describe('Each row by column key.'),
    }),
    tree: z
      .object({ root: z.string(), items: z.array(z.string()) })
      .optional()
      .describe('When the data is a unit and the units under it.'),
    chart: z
      .object({
        bars: z.array(z.object({ label: z.string(), value: z.number() })),
        note: FigureText.optional(),
      })
      .optional()
      .describe('When the data is one number per row, as horizontal bars.'),
    source: z.object({
      cite: FigureText,
      credit: FigureText.optional(),
      url: z.string().optional(),
    }),
  })
  .describe(
    "A figure drawn from a tool's own data, not written by the model, in bokmål and English. Its number is its place in `figures`, from 1; the answer refers to it as «(figur N)» (ADR 0085).",
  )
  .openapi('AnswerFigure');

const ResearchScope = z
  .object({
    question: z.string().optional(),
    brief: z.string(),
    term: z.string().optional(),
    include: z.array(z.string()),
    exclude: z.array(z.string()),
    subQuestions: z.array(z.string()),
    filters: z.object({
      types: z.array(z.string()).optional(),
      years: z
        .object({ from: z.number().int().optional(), to: z.number().int().optional() })
        .optional(),
      orgs: z.array(z.string()).optional(),
    }),
    format: z.enum(['answer-table', 'report', 'answer']),
    estimate: z.object({ kr: z.number(), seconds: z.number().int() }),
    ambiguity: z.object({ question: z.string(), options: z.array(z.string()) }).optional(),
  })
  .describe(
    'The scope of a deep research run (`scope@1`): the question asked, what it means and does not, sub-questions, filters, format and an estimate in kroner and seconds. With `ambiguity` the user picks an option as `term` before starting.',
  )
  .openapi('ResearchScope');

export const ResearchPlan = z
  .object({
    questions: z.array(z.string()).min(1).max(10),
    scope: z.object({
      types: z.array(z.string()).optional(),
      bodies: z.array(z.string()).optional(),
      years: z.array(z.number().int()).optional(),
    }),
    columns: z.array(z.string()).optional(),
    format: z.enum(['answer', 'bullets', 'table']),
    depth: z.enum(['fast', 'thorough']),
    estimateSeconds: z.number().int().optional(),
    research: ResearchScope.optional(),
  })
  .describe(
    'A plan a service shows before a long run: sub-questions, scope and format. The user edits it and sends it back as `genai_plan` to start (ADR 0089).',
  )
  .openapi('ResearchPlan');

const RefineRequest = z
  .object({
    of: z.string().describe('The task id of the earlier answer in this conversation.'),
    ask: z.enum(['shorter', 'longer', 'bullets', 'table', 'scope']),
    scope: z.string().max(100).optional().describe('The document type to keep, for `scope`.'),
  })
  .describe(
    'Rewrite an earlier answer of this conversation from the excerpts it cited, without a new search; needs `conversation_id` (ADR 0089).',
  )
  .openapi('RefineRequest');

const ChatRequest = z
  .object({
    model: z.string(),
    messages: z
      .array(z.object({ role: z.enum(['system', 'user', 'assistant']), content: z.unknown() }))
      .optional()
      .describe(
        'Required unless the service has an input form and `input` is sent. The last user message may be a list of parts: `text`, `input_audio` and `image_url` for the types in `_media`, and `{ "type": "file", "file": { "filename", "file_data": "data:<type>;base64,..." } }` for the types in `_files`, which reach a step flow as `{{input.files.N}}`.',
      ),
    input: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Form values, keyed by `input_fields[].id`.'),
    conversation_id: z.string().optional(),
    genai_conversation: z.boolean().optional(),
    filters: z.object({ fields: z.array(z.record(z.string(), z.unknown())) }).optional(),
    tenant: z.string().optional(),
    dataset_config_key: z.string().optional(),
    stream: z.boolean().optional(),
    genai_stream: z.enum(['live']).optional(),
    genai_steps: z.boolean().optional(),
    genai_plan: ResearchPlan.optional(),
    genai_refine: RefineRequest.optional(),
    genai_follow_ups: z
      .boolean()
      .optional()
      .describe(
        'Ask for two or three follow-up questions under the answer, when the service offers them (ADR 0090).',
      ),
    genai_research: z
      .boolean()
      .optional()
      .describe(
        'Alias for `genai_mode: "research"`, kept for callers from before modes (ADR 0091). Refused with `research_off` when the service has no research mode, and with 429 `research_limit_reached` once the login has spent its monthly kroner cap. Sent together with a `genai_mode` that names another mode, refused with `invalid_mode`.',
      ),
    genai_mode: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,31}$/)
      .optional()
      .describe(
        "Run this one question in a mode the service's owner listed on the chat block (`modes` in `spec.interface.layout`), such as `research`. The server takes the mode's technique and preset from the service definition only. Refused with `invalid_mode` when it is not a well-formed mode id, with `mode_off` when a well-formed id names no mode the service offers, and with 429 `mode_limit_reached` once the login has spent the mode's monthly kroner cap (ADR 0091).",
      ),
    genai_keep: z
      .array(z.string().min(1).max(200))
      .max(60)
      .optional()
      .describe(
        'Ids of documents a `screen` step frame listed as dropped that the user added back, at most 60; `screen@1` keeps them without asking its model, and an id that is not among its candidates changes nothing. Else 400 `invalid_keep` (ADR 0089).',
      ),
    genai_left_out: z
      .array(z.string().regex(/\S/))
      .optional()
      .describe(
        `Ids of documents of the filter's selection the person took out: at most ${maxLeftOut} different ids, each 1 to ${maxLeftOutId} characters once trimmed and not blank; an id given twice counts once. Retrieval leaves them out of every search, as a \`not-in-set\` filter on the document id would, in the dataset named by \`tenant\` and \`dataset_config_key\`, or in every dataset of the service when the question names none. Sent beside \`filters\`, not inside it. Else 400 \`invalid_left_out\`.`,
      ),
    genai_documents: z
      .array(z.object({ name: z.string(), media_type: z.string(), data: z.string() }))
      .optional(),
    metadata: z.object({ version: z.string() }).partial().optional(),
  })
  .passthrough()
  .openapi('ChatRequest');

const Attachment = z
  .object({
    type: z.string().describe('The top-level media type, such as `image` or `audio`.'),
    id: z.string(),
    mediaType: z.string().openapi({ example: 'image/png' }),
    bytes: z.number().int(),
    sha256: z.string(),
    step: z.string().optional().describe('The step in the service that made it.'),
    url: z.string().openapi({ example: '/v1/tasks/6f1c.../media/0b9e...' }),
  })
  .openapi('Attachment');

const ChatResponse = z
  .object({
    id: z.string(),
    object: z.literal('chat.completion'),
    created: z.number().int(),
    model: z.string(),
    choices: z.array(
      z.object({
        index: z.number().int(),
        message: z.object({ role: z.literal('assistant'), content: z.string() }),
        finish_reason: z.string(),
      }),
    ),
    usage: z.record(z.string(), z.unknown()).optional(),
    conversation_id: z.string().optional(),
    citations: z.array(z.string()).optional(),
    sources: z.array(Source).optional(),
    markers: z
      .array(AnswerMarker)
      .optional()
      .describe(
        'Present only when the service cites excerpts: every marker in the answer, in order, with the one excerpt and the document it leads to. `marker` is written as in the text, without brackets (ADR 0052).',
      ),
    attachments: z
      .array(Attachment)
      .optional()
      .describe(
        'Media that steps of the run made, each fetched from its `url` with the same credential.',
      ),
    skipped_documents: z
      .array(
        z.object({
          name: z.string(),
          skipped_pages: z.array(z.number().int()),
          skipped_images: z.number().int(),
        }),
      )
      .optional()
      .describe(
        'Pages of an attached PDF with no text, such as scanned ones, and pictures, which the answer did not read (ADR 0077).',
      ),
    searched_documents: z
      .array(
        z.object({
          name: z.string(),
          state: z.enum(['searched', 'reading']),
        }),
      )
      .optional()
      .describe(
        "The conversation's files too big to read whole, which the run searched instead: `searched` once its text could be searched, `reading` when it was still being read and the answer was made without it; a later question then searches it (ADR 0077, #1170). A stream sends it in a chunk just before the one with `finish_reason: stop`.",
      ),
    figures: z
      .array(AnswerFigure)
      .optional()
      .describe(
        'Figures under the answer from the tools it used, at most 5. A stream sends them in a chunk of their own before the one with `finish_reason: stop`.',
      ),
    follow_ups: z
      .array(z.string())
      .optional()
      .describe(
        'Follow-up questions the reader can ask next, in the language of the answer, when `genai_follow_ups` was sent. A stream sends them in a chunk of their own before the one with `finish_reason: stop` (ADR 0090).',
      ),
    plan: ResearchPlan.optional().describe(
      'A plan instead of an answer: the text is one lead line. A stream sends it in a chunk of its own before the one with `finish_reason: stop`.',
    ),
    no_answer: z
      .boolean()
      .optional()
      .describe(
        "True when the run found no answer: the text is empty, or it is the service's own words for declining. Show no sources warning, refine choices or follow-ups for it.",
      ),
    notice: z
      .string()
      .optional()
      .describe(
        "With `no_answer`: the text to show, the service's own decline when it wrote one, else «Fant ikke noe svar.».",
      ),
    clarification: z
      .object({ question: z.string(), options: z.array(z.string()) })
      .optional()
      .describe(
        'A clarifying question instead of an answer: `question` is also the text, and `options` the choices to offer as buttons, empty when the person should write. A stream sends it in a chunk of its own before the one with `finish_reason: stop`.',
      ),
    table: z
      .object({
        columns: z.array(z.object({ key: z.string(), label: z.string() })),
        rows: z.array(
          z.object({
            document: z.string().optional(),
            cells: z.record(
              z.string(),
              z.object({ value: z.unknown(), sources: z.array(z.unknown()) }),
            ),
          }),
        ),
      })
      .optional(),
    csv: z.string().optional(),
    ai_generated: z.literal(true),
  })
  .openapi('ChatResponse');

const Conversation = z
  .object({
    id: z.string(),
    topic: z.string(),
    agentId: z.string().describe('Same as `serviceId`, kept for headless-rag compatibility.'),
    serviceId: z.string(),
    userId: z.string(),
    tags: z.array(z.string()),
    created: z.number().int(),
    projectId: z
      .string()
      .nullable()
      .describe("The caller's own project the thread is in, or null. Older servers leave it out."),
  })
  .openapi('Conversation');

const UserProject = z
  .object({
    id: z.string(),
    name: z.string().describe('1 to 100 characters'),
    goal: z
      .string()
      .describe(
        "1 to 4,000 characters. Given to the model on every answer in the project's threads.",
      ),
    created: z.number().int(),
    updated: z.number().int(),
    documents: z
      .number()
      .int()
      .optional()
      .describe(
        "In the list only: how many of the project's own documents there are, without those being deleted. Absent where own documents are not switched on in the environment.",
      ),
  })
  .openapi('UserProject');

const userProjectFields = z.object({
  name: z.string().min(1).max(100),
  goal: z.string().min(1).max(4000),
});

const StoredMessage = z
  .object({
    id: z.string(),
    role: z.enum(['user', 'assistant']).nullable(),
    text: z.string(),
    created: z.number().int(),
    tags: z.array(z.string()),
    filterValue: z.unknown().nullable(),
    chunks: z.array(
      z.object({
        chunkId: z.string(),
        docTitle: z.string(),
        docNum: z.string().nullable(),
        contentMarkdown: z.string(),
      }),
    ),
    sources: z
      .array(Source)
      .optional()
      .describe('Assistant messages: the sources as the answer gave them, so `[N]` resolves.'),
    markers: z
      .array(AnswerMarker)
      .optional()
      .describe(
        'Assistant messages from a service that cites excerpts: the markers as the answer gave them, so `[N]` resolves to one excerpt (ADR 0052). Messages stored before markers were kept have none.',
      ),
    figures: z
      .array(AnswerFigure)
      .optional()
      .describe('Assistant messages: the figures under the answer, as it gave them.'),
    plan: ResearchPlan.optional().describe('Assistant messages that answered with a plan.'),
    followUps: z
      .array(z.string())
      .optional()
      .describe('Assistant messages: the follow-up questions written for the answer (ADR 0090).'),
    task: z
      .string()
      .optional()
      .describe(
        'Assistant messages: the task id to send as feedback. User messages: the run that answers it.',
      ),
    stopped: z
      .literal(true)
      .optional()
      .describe(
        'Assistant messages whose run was cancelled: `text` is what the run had made by then, without sources. A stopped answer is left out of the history later questions get.',
      ),
    noAnswer: z
      .literal(true)
      .optional()
      .describe(
        'Assistant messages where the service found no answer, as `no_answer` marked it when it streamed.',
      ),
    failure: z
      .object({ code: z.string() })
      .optional()
      .describe(
        'Assistant messages whose streamed run failed while its instance streamed it: `code` is the `failure_code` the stream ended with, such as `deadline_exceeded` or `model_error`, and `text` is empty. Left out of the history later questions get.',
      ),
    runState: z
      .enum(['running', 'failed', 'cancelled'])
      .optional()
      .describe(
        "The last question on the active branch, with no answer stored after it: `running` while its run goes on, or completed with its answer on the way to the store, until the service's deadline; `failed` when no answer will come; `cancelled` when the run was cancelled. Only for the key or signed-in person that asked.",
      ),
    attachments: z.array(z.string()).optional(),
    input: z.record(z.string(), z.unknown()).optional().describe('User messages: the form values.'),
  })
  .openapi('StoredMessage');

const idParam = z.object({
  id: z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'x7Gk2' }),
});
const Facet = z.object({
  field: z.string(),
  options: z.array(z.object({ value: z.string(), count: z.number(), selected: z.boolean() })),
});

export const frontendRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/v1/models',
    summary: 'List the services the credential may use',
    responses: {
      200: json(ModelList, 'OpenAI model list with the platform extension fields'),
      401: v1Error('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/sessions',
    summary: 'Open a live session on a service whose strategy is live-session@1',
    request: {
      query: z.object({
        model: z.string().openapi({ param: { name: 'model', in: 'query' } }),
      }),
    },
    responses: {
      101: {
        description:
          'The connection is upgraded to a WebSocket. Text and binary messages go through the same gate as a chat call; the run is the session. The server closes with 1000 when done, 1001 when cancelled, 4001 at the longest duration, 4002 when the kind is moved back to test and 1011 on an error.',
      },
      400: v1Error('missing_model, invalid_version, not_a_live_service'),
      401: v1Error('Invalid or missing credentials'),
      403: v1Error('The credential may not reach the service'),
      404: v1Error('model_not_found, agent_not_found'),
      426: v1Error('upgrade_required'),
      503: v1Error('service_paused'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/v1/chat/completions',
    summary: 'Ask a service, whole or streamed',
    request: { body: { required: true, content: { 'application/json': { schema: ChatRequest } } } },
    responses: {
      200: {
        description:
          'The answer. With `stream: true` the body is `text/event-stream` of `chat.completion.chunk` frames ending with `data: [DONE]`.',
        content: {
          'application/json': { schema: ChatResponse },
          'text/event-stream': { schema: z.string() },
        },
      },
      400: v1Error(
        'invalid_input, invalid_filters, invalid_version, invalid_environment, invalid_documents, documents_not_accepted, missing_model, missing_messages, invalid_messages, invalid_conversation_id, invalid_overrides, no_dataset_scope, conversations_unavailable, live_only, invalid_plan, invalid_refine, invalid_keep, invalid_left_out, invalid_research, research_off, invalid_mode, mode_off',
      ),
      401: v1Error('Invalid or missing credentials'),
      403: v1Error(
        'agent_disabled, agent_not_authorized, mode_not_authorized, dataset_not_authorized, environment_not_authorized',
      ),
      404: v1Error(
        'model_not_found, agent_not_found, mode_not_allowed, conversation_not_found, answer_not_found',
      ),
      409: v1Error('version_not_found, environment_not_found'),
      413: v1Error('document_too_large, request_too_large'),
      415: v1Error('unsupported_document_type'),
      422: v1Error('document_encrypted, document_no_text, document_too_long'),
      429: {
        description:
          'mode_limit_reached, research_limit_reached as V1Error; the monthly token quota as application/problem+json with a `retry-after` header.',
        content: {
          ...v1ErrorContent,
          'application/problem+json': { schema: FrontendProblem },
        },
      },
      500: {
        description:
          'A run that failed without streaming (`invoke_failed`, with `failure_code`), or a question that could not be stored (`internal_error`). A streamed run that fails ends its stream with `finish_reason: "error"` and the same `error` object instead.',
        content: { 'application/json': { schema: V1RunError } },
      },
      503: v1Error('service_paused'),
      504: v1Error('document_conversion_timeout'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/v1/tasks/{task}/cancel',
    summary: 'Stop a run the caller started through /v1',
    description:
      'Stops the run whose `genai-task` header the caller got from a streamed `POST /v1/chat/completions`, or a live session, on whichever instance runs it. When the run belongs to a conversation, its turn is stored as stopped. Closing the stream does not stop a run.',
    request: {
      params: z.object({
        task: z.string().openapi({ param: { name: 'task', in: 'path' } }),
      }),
    },
    responses: {
      200: json(
        z.object({ id: z.string(), object: z.literal('task'), status: z.literal('cancelled') }),
        'The run is stopped. Sending it again answers the same.',
      ),
      202: json(
        z.object({ id: z.string(), object: z.literal('task'), status: z.string() }),
        'The stop is recorded and has not landed yet: another instance runs it, or the instance that ran it has stopped.',
      ),
      401: v1Error('Invalid or missing credentials'),
      404: v1Error(
        'task_not_found: no such run, another caller or organisation started it, or its conversation belongs to another `X-User-Id`',
      ),
      409: v1Error(
        'run_finished when the run has completed or failed; run_not_cancellable when it was not started through /v1',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/tasks/{task}/stream',
    summary: 'Pick up a dropped answer stream where it stopped',
    description:
      'The same `chat.completion.chunk` frames as a streamed `POST /v1/chat/completions`, for a run the caller started there in a conversation. Every frame after the opening one carries its number in the answer as its SSE `id`; send the last one you got as `Last-Event-ID` (or `after`), and the numbered frames up to it are left out. Follows a run on another instance until it ends or 330 s pass, then ends with `failure_code: "still_running"`: the run goes on, so read the conversation again later.',
    request: {
      params: z.object({
        task: z.string().openapi({ param: { name: 'task', in: 'path' } }),
      }),
      query: z.object({
        after: z.string().optional().openapi({ example: '41' }),
        live: z.enum(['true', 'false']).optional().describe('As `genai_stream: "live"`.'),
        steps: z.enum(['true', 'false']).optional().describe('As `genai_steps`.'),
      }),
      headers: z.object({ 'last-event-id': z.string().optional() }),
    },
    responses: {
      200: {
        description: 'Server-sent events, ending with `data: [DONE]`.',
        content: { 'text/event-stream': { schema: z.string() } },
      },
      400: v1Error('invalid_event_id: the last event id is not a whole number from 0'),
      401: v1Error('Invalid or missing credentials'),
      404: v1Error(
        'task_not_found: no such run, another caller or organisation started it, it was not started through /v1, it has no conversation, or its conversation belongs to another `X-User-Id`',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/v1/tasks/{task}/media/{id}',
    summary: 'Fetch media an answer returned in `attachments`',
    request: {
      params: z.object({
        task: z.string().openapi({ param: { name: 'task', in: 'path' } }),
        id: z.string().openapi({ param: { name: 'id', in: 'path' } }),
      }),
    },
    responses: {
      200: {
        description:
          'The bytes, with the media type as `content-type`. Only a caller that may read the run gets them.',
        content: {
          'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) },
        },
      },
      401: v1Error('Invalid or missing credentials'),
      404: v1Error(
        'not_found: no such media, or the caller may not read the run: another caller or organisation started it, it was not started through /v1, its conversation belongs to another `X-User-Id`, or it has no conversation and the request names an `X-User-Id`',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/conversations',
    summary: 'List the conversations of the key and X-User-Id',
    request: {
      query: z.object({
        page_size: z.string().optional().openapi({ example: '50' }),
        page_index: z.string().optional().openapi({ example: '0' }),
        tags: z.string().optional(),
        project: z
          .string()
          .optional()
          .describe('A project id for its threads, or `none` for threads in no project.'),
      }),
    },
    responses: {
      200: json(
        z.object({
          conversations: z.array(Conversation),
          total: z.number().int(),
          pageSize: z.number().int(),
          pageIndex: z.number().int(),
        }),
        'Newest first',
      ),
      400: frontendProblem('Invalid page parameter'),
      401: frontendProblem('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/conversations',
    summary: 'Create an empty conversation',
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({
              service: z
                .string()
                .optional()
                .describe('The service id or a model `id`. `agent-id` and `agent` also work.'),
              'agent-id': z.string().optional(),
              title: z.string().optional(),
              tags: z.array(z.string()).optional(),
            }),
          },
        },
      },
    },
    responses: {
      201: json(z.object({ conversation: Conversation }), 'Created'),
      400: frontendProblem('Unknown or ambiguous service, or a malformed body'),
      401: frontendProblem('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/conversations/{id}',
    summary: 'Read a conversation with its messages',
    request: {
      params: idParam,
      query: z.object({ branches: z.enum(['all']).optional() }),
    },
    responses: {
      200: json(
        z.object({ conversation: Conversation, messages: z.array(StoredMessage) }),
        'The system prompt is never returned',
      ),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('conversation_not_found'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/api/conversations/{id}',
    summary: 'Rename a conversation or change its tags',
    request: {
      params: idParam,
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              title: z.string().optional(),
              topic: z.string().optional().describe('Same as `title`.'),
              tags: z.array(z.string()).optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: json(z.object({ conversation: Conversation }), 'Updated'),
      400: frontendProblem('unknown_field for any other key, or a value of the wrong type'),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('conversation_not_found'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/conversations/{id}',
    summary: 'Delete a conversation',
    request: { params: idParam },
    responses: {
      200: json(z.object({ success: z.literal(true) }), 'Deleted'),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('conversation_not_found'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/conversations/{id}/answers/{task}/document',
    summary: 'Download one answer of a conversation as Word, PDF or Markdown, with its sources',
    description:
      "The answer is the finished one the run `task` gave in the caller's own conversation. The title is `title` when given, else the answer's first heading, else the thread's name or the question; for a planned research run, the question the plan was made for. Footnotes stay as written, each figure follows as a table with its cells' footnotes after the paragraph that names it, and the sources follow as a list with page and year. Every error is a problem of type `urn:genai:problem:answer-document`, and its `code` says which.",
    request: {
      params: z.object({ id: z.string(), task: z.string() }),
      query: z.object({
        format: z.enum(['docx', 'pdf', 'md']).optional().describe('`docx` when left out.'),
        title: z.string().max(200).optional(),
      }),
    },
    responses: {
      200: {
        description: 'The file, as an attachment',
        content: Object.fromEntries(
          [
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/pdf',
            'text/markdown',
          ].map((type) => [type, { schema: z.string().openapi({ format: 'binary' }) }]),
        ),
      },
      400: frontendProblem(
        'invalid_format: not docx, pdf or md; or invalid_request: a title over 200 characters',
      ),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem(
        "answer_not_found: no finished answer of that run in your own conversation; another user's answers the same",
      ),
      413: frontendProblem(
        'answer_too_long: an answer over 200 000 characters with its figures is made only as md',
      ),
    },
  }),
  createRoute({
    method: 'put',
    path: '/api/conversations/{id}/project',
    summary: "Move a conversation into one of the caller's projects, or out of it with null",
    request: {
      params: idParam,
      body: {
        required: true,
        content: {
          'application/json': { schema: z.object({ projectId: z.string().nullable() }) },
        },
      },
    },
    responses: {
      200: json(z.object({ conversation: Conversation }), 'Moved'),
      400: frontendProblem('Invalid parameter value: projectId'),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('conversation_not_found or project_not_found'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/projects',
    summary: 'List the projects of the caller',
    responses: {
      200: json(z.object({ projects: z.array(UserProject) }), 'Newest first'),
      401: frontendProblem('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/projects',
    summary: 'Make a project with a name and a goal',
    request: {
      body: { required: true, content: { 'application/json': { schema: userProjectFields } } },
    },
    responses: {
      201: json(z.object({ project: UserProject }), 'Made'),
      400: frontendProblem(
        'invalid_length, goal_has_personal_data (an ID number, phone, email or account number in the goal), or a value of the wrong type',
      ),
      401: frontendProblem('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/projects/{id}',
    summary: 'Read a project',
    request: { params: idParam },
    responses: {
      200: json(z.object({ project: UserProject }), 'The project'),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem("project_not_found, also for another user's project"),
    },
  }),
  createRoute({
    method: 'put',
    path: '/api/projects/{id}',
    summary: "Change a project's name, goal or both",
    request: {
      params: idParam,
      body: {
        required: true,
        content: { 'application/json': { schema: userProjectFields.partial() } },
      },
    },
    responses: {
      200: json(z.object({ project: UserProject }), 'Changed'),
      400: frontendProblem(
        'unknown_field, invalid_length, goal_has_personal_data (an ID number, phone, email or account number in the goal), or a value of the wrong type',
      ),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('project_not_found'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/projects/{id}',
    summary: 'Delete a project; its threads go back to no project',
    request: { params: idParam },
    responses: {
      200: json(
        z.object({
          success: z.literal(true),
          threads: z.number().int().describe('How many threads went back to no project'),
        }),
        'Deleted',
      ),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('project_not_found'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/datasets',
    summary: 'List the datasets the credential may use',
    responses: {
      200: json(
        z.object({
          datasets: z.array(
            z.object({
              id: z.string(),
              tenant: z.string().optional(),
              name: z.string(),
              description: z.string().nullable(),
              'enabled?': z.literal(true),
              status: z.string(),
            }),
          ),
        }),
        'Datasets',
      ),
      401: frontendProblem('Invalid or missing credentials'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/datasets/{id}',
    summary: 'One dataset and the filter fields it declares',
    request: { params: idParam },
    responses: {
      200: json(
        z.object({
          dataset: z.object({
            id: z.string(),
            tenant: z.string().optional(),
            name: z.string(),
            description: z.string().nullable(),
            'enabled?': z.literal(true),
            status: z.string(),
            filters: z.array(DatasetFilter),
          }),
        }),
        'The dataset',
      ),
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('dataset_not_found'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/datasets/{id}/documents/{doc}/file',
    summary:
      "Open a document's file: its uploaded original, or a redirect to its source's address (302)",
    description:
      'Same access as `/api/datasets/{id}`. An uploaded original is only for callers of the organisation that owns the dataset, or a frontend of its service; a PDF is inline, anything else an attachment. A PDF the record lists on an origin in `GENAI_DOCUMENT_FILE_ORIGINS` is read and served by genki, inline (ADR 0066). With `Accept: application/json` the answer says what the file is instead of sending it.',
    request: {
      params: idParam.extend({
        doc: z.string().openapi({ param: { name: 'doc', in: 'path' }, example: '4711' }),
      }),
      query: z.object({
        file: z
          .string()
          .optional()
          .describe(
            "A PDF the record lists, such as an excerpt's file; served only when it is one of them on an allowed origin.",
          ),
      }),
    },
    responses: {
      200: json(
        z.discriminatedUnion('kind', [
          z.object({
            kind: z.literal('original'),
            mediaType: z.string(),
            name: z.string(),
          }),
          z.object({
            kind: z.literal('source'),
            url: z.string().describe('http or https, without credentials or a fragment'),
            mediaType: z.string().nullable().describe('null when the address does not show it'),
          }),
          z.object({
            kind: z.literal('served'),
            mediaType: z.literal('application/pdf'),
            source: z.string().describe('The remote PDF genki reads and serves at this address'),
          }),
        ]),
        'What the file is (Accept: application/json), or the file itself',
      ),
      302: { description: "The source's own address, in Location" },
      401: frontendProblem('Invalid or missing credentials'),
      404: frontendProblem('dataset_not_found, document_not_found or document_file_not_found'),
      502: frontendProblem('document_unavailable'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/facets',
    summary: 'Facet values to build filters',
    request: {
      query: z.object({
        tenant: z.string(),
        'dataset-config-key': z.string(),
        fields: z.string().openapi({ example: 'type,year' }),
        filter: z.string().optional().describe('JSON, same shape as `filters` in a chat request.'),
      }),
    },
    responses: {
      200: json(z.object({ fields: z.array(Facet) }), 'Values per field'),
      400: frontendProblem('invalid_request'),
      401: frontendProblem('Invalid or missing credentials'),
      403: frontendProblem('dataset_not_authorized'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/documents',
    summary: 'The documents a filter keeps, a page at a time',
    request: {
      query: z.object({
        tenant: z.string(),
        'dataset-config-key': z.string(),
        filter: z.string().optional().describe('JSON, same shape as `filters` in a chat request.'),
        q: z
          .string()
          .max(maxDocumentQueryLength)
          .optional()
          .describe(
            "Keeps the documents whose title, or a value of one of the dataset's declared filter fields other than the document id (`doc_num`), such as the organisation, holds this text, ignoring case. Surrounding spaces are ignored.",
          ),
        limit: z
          .string()
          .optional()
          .openapi({ example: '25' })
          .describe('1 to 100; 50 when left out.'),
        offset: z
          .string()
          .optional()
          .openapi({ example: '25' })
          .describe('A multiple of `limit`, at most 100000; 0 when left out.'),
      }),
    },
    responses: {
      200: json(
        z.object({
          documents: z.array(
            z.object({
              id: z.string(),
              title: z.string().optional(),
              url: z.string().optional(),
              fields: z
                .record(z.string(), z.unknown())
                .describe(
                  "Only the dataset's declared filter fields, such as the organisation and the year.",
                ),
            }),
          ),
          total: z
            .number()
            .int()
            .optional()
            .describe('How many documents the filter and `q` keep, when the index counts them.'),
          limit: z.number().int(),
          offset: z.number().int(),
        }),
        'One page, in the order of the document ids',
      ),
      400: frontendProblem('invalid_request'),
      401: frontendProblem('Invalid or missing credentials'),
      403: frontendProblem(
        'dataset_not_authorized, or forbidden for a member who neither manages the organisation’s datasets or services nor signs in through a frontend registered for it',
      ),
      501: frontendProblem('documents_not_supported'),
      502: frontendProblem('documents_unavailable'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/feedback',
    summary: 'Rate an answer',
    request: {
      body: {
        required: true,
        content: {
          'application/json': {
            schema: z.object({
              task: z.string().describe('The `genai-task` response header.'),
              rating: z.enum(['up', 'down']),
              comment: z.string().optional(),
              reasons: z.array(z.string()).optional(),
            }),
          },
        },
      },
    },
    responses: {
      201: json(z.object({ ok: z.literal(true), task: z.string() }), 'Recorded'),
      400: frontendProblem('A missing task or a rating that is not up or down'),
      401: frontendProblem('Invalid or missing credentials'),
      403: frontendProblem('The run was made with another credential'),
      404: frontendProblem('No such task'),
    },
  }),
];

export const frontendOpenApiModule: PlatformModuleFactory = () => ({
  id: 'frontend-openapi',
  mount: (app) => {
    const registry = (app as { openAPIRegistry?: { registerPath(r: RouteConfig): void } })
      .openAPIRegistry;
    if (registry)
      for (const route of [...frontendRoutes, ...keptDocumentRoutes, ...memoryRoutes])
        registry.registerPath(route);
  },
});
