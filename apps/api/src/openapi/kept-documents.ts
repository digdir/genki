import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { keptRefusals } from '@genai/jobs';
import { guestEndedType } from '../app-guests.js';

export const keptLoginsOnlyType = 'urn:genai:problem:kept-documents-logins-only';
export const uploadEncryptedType = 'urn:genai:problem:upload-encrypted';
export const keptUnavailableType = 'urn:genai:problem:kept-documents-unavailable';
export const keptCapType = 'urn:genai:problem:kept-documents-cap';

const Problem = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string().optional(),
    code: z.string().optional(),
  })
  .openapi('KeptDocumentProblem');

const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: Problem } },
});

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

export const KeptDocument = z
  .object({
    id: z.uuid(),
    name: z.string().describe('The file name as uploaded; only its owner ever gets it.'),
    mediaType: z.enum([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/html',
      'application/xhtml+xml',
      'text/plain',
      'text/markdown',
    ]),
    size: z.number().int().describe('Bytes.'),
    status: z
      .enum(['reading', 'ready', 'refused'])
      .describe(
        '`reading` while the worker reads, chunks and embeds it; `ready` once it is searchable; `refused` with a `reason` when it gives no text. A document still reading after 15 minutes is refused with `document_conversion_timeout`.',
      ),
    reason: z.enum(keptRefusals).optional(),
    createdAt: z.string(),
    lastUsed: z
      .string()
      .describe(
        'When it was last read into a turn or opened. The nightly retention deletes it once `uploads.keptIdleDays` (365 by default) have passed since.',
      ),
  })
  .openapi('KeptDocument');

const idParam = z.object({ id: z.uuid() });

const noLogin = problem(
  `${keptLoginsOnlyType}: only an employee, citizen or guest of a hosted app signed in with their own login has kept documents; never an API key, also one that names a user in x-user-id, a Maskinporten client or an operator acting in an organisation`,
);
const unavailable = problem(
  `${keptUnavailableType}: kept documents need a database and a worker in this environment`,
);
const guestCap = problem(
  `${keptCapType}, code \`kept_cap_reached\`: a guest of a hosted app is at its app's \`guestLimit.keptDocuments\` or \`guestLimit.keptMegabytes\`, counted over its own and its projects' documents`,
);
const notFound = problem(
  "No such document of yours: another user's document answers the same 404 as one that does not exist",
);

const projectParam = z.object({ project: z.string() });
const projectDocumentParam = z.object({ project: z.string(), id: z.uuid() });
const projectNotFound = problem(
  "`project_not_found`: no such project of yours: another user's project answers the same 404 as one that does not exist, also one deleted while the upload ran",
);

/** A project's own documents (#1188): kept documents with the caller's own project as their scope. */
const projectDocumentRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/api/projects/{project}/documents',
    summary: "List the documents of one of your projects («Egne dokumenter» on the project's page)",
    description:
      'The project must be your own, found from your verified login. Its documents are searched in every thread of the project where the service has `uploads.projectDocuments` on (left out, it follows `uploads.kept`), and never listed in «Dine dokumenter».',
    request: { params: projectParam },
    responses: {
      200: json(z.object({ data: z.array(KeptDocument) }), 'Newest first'),
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: projectNotFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/projects/{project}/documents',
    summary:
      'Add a document to one of your projects: one PDF, Word, HTML, text or Markdown file of at most 10 MiB',
    description:
      "As `POST /api/kept-documents`, with the project as its scope: the file is stored at `projects/p-<project>/<document>/` and its chunks carry `project:<project>`. Audited with the project's scope, never the file name.",
    request: {
      params: projectParam,
      body: {
        content: {
          'multipart/form-data': {
            schema: z.object({ file: z.string().openapi({ format: 'binary' }) }),
          },
        },
      },
    },
    responses: {
      202: json(KeptDocument, 'Stored, and being read'),
      400: problem('`invalid_documents`: no file in the field `file`; or an empty file'),
      401: problem('Invalid or missing credentials'),
      403: problem(
        `${keptLoginsOnlyType}: not your own login; \`model_use_refused\` in lockdown; or ${guestEndedType}, code \`guest_ended\`: a guest removed or past its end date while the upload ran, its document deleted again`,
      ),
      404: projectNotFound,
      409: guestCap,
      413: problem('`document_too_large`: over 10 MiB'),
      415: problem(
        '`unsupported_document_type`: not PDF, Word, HTML, text or Markdown by its content',
      ),
      422: problem(`${uploadEncryptedType}: \`document_encrypted\`, a Word file with a password`),
      503: unavailable,
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/projects/{project}/documents/answers',
    summary: 'Save one of your answers in one of your projects as a document («Lagre i prosjekt»)',
    description:
      "Both the project and the conversation must be your own, found from your verified login. The finished answer of the run `task` is stored as a Markdown document with its title, text, footnotes and sources, and read in as any project document. The title is `title` when given, else the answer's first heading, else the thread's name or the question.",
    request: {
      params: projectParam,
      body: {
        content: {
          'application/json': {
            schema: z.object({
              conversation: z.string().max(200),
              task: z.string().max(200),
              title: z.string().max(200).optional(),
            }),
          },
        },
      },
    },
    responses: {
      202: json(KeptDocument, 'Stored, and being read'),
      400: problem('`invalid_request`: no conversation or task'),
      401: problem('Invalid or missing credentials'),
      403: problem(
        `${keptLoginsOnlyType}: not your own login; \`model_use_refused\` in lockdown; or ${guestEndedType}, code \`guest_ended\`: a guest removed or past its end date while the upload ran, its document deleted again`,
      ),
      404: problem(
        "`project_not_found`, or `answer_not_found`: no finished answer of that run in your own conversation; another user's answers the same",
      ),
      409: guestCap,
      413: problem(
        '`request_too_large`: a request body over 16 KiB; or `document_too_large`: a document over 10 MiB',
      ),
      503: unavailable,
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/projects/{project}/documents/{id}',
    summary: 'Read one document of one of your projects',
    request: { params: projectDocumentParam },
    responses: {
      200: json(KeptDocument, 'The document'),
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/projects/{project}/documents/{id}/file',
    summary: "Open a project's document as it was uploaded, to show a cited page",
    description: 'As `GET /api/kept-documents/{id}/file`. Opening restarts the idle clock.',
    request: { params: projectDocumentParam },
    responses: {
      200: {
        description: 'The file',
        content: Object.fromEntries(
          [
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'text/html',
            'application/xhtml+xml',
            'text/plain',
            'text/markdown',
          ].map((type) => [type, { schema: z.string().openapi({ format: 'binary' }) }]),
        ),
      },
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/projects/{project}/documents/{id}',
    summary: 'Delete one document of one of your projects',
    description:
      'It leaves the list at once, and is deleted in the same order as a kept document. Deleting the project deletes all its documents this way.',
    request: { params: projectDocumentParam },
    responses: {
      202: { description: 'Being deleted' },
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
];

export const keptDocumentRoutes: RouteConfig[] = [
  ...projectDocumentRoutes,
  createRoute({
    method: 'get',
    path: '/api/kept-documents',
    summary: 'List your own kept documents («Dine dokumenter») in the organisation you act for',
    description:
      'The tenant and the user come from your verified login only. Documents being deleted are not listed.',
    responses: {
      200: json(z.object({ data: z.array(KeptDocument) }), 'Newest first'),
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'post',
    path: '/api/kept-documents',
    summary: 'Keep a document: one PDF, Word, HTML, text or Markdown file of at most 10 MiB',
    description:
      'The file is checked by its content, stored under a random id for you, and read by the worker into your private space, with no pipeline run: the answer is `reading`, and the list shows `ready` once it is searchable. Audited without the file name. In lockdown it is refused for a person who may not use models.',
    request: {
      body: {
        content: {
          'multipart/form-data': {
            schema: z.object({ file: z.string().openapi({ format: 'binary' }) }),
          },
        },
      },
    },
    responses: {
      202: json(KeptDocument, 'Stored, and being read'),
      400: problem('`invalid_documents`: no file in the field `file`; or an empty file'),
      401: problem('Invalid or missing credentials'),
      403: problem(
        `${keptLoginsOnlyType}: not your own login; \`model_use_refused\` in lockdown; or ${guestEndedType}, code \`guest_ended\`: a guest removed or past its end date while the upload ran, its document deleted again`,
      ),
      409: guestCap,
      413: problem('`document_too_large`: over 10 MiB'),
      415: problem(
        '`unsupported_document_type`: not PDF, Word, HTML, text or Markdown by its content',
      ),
      422: problem(`${uploadEncryptedType}: \`document_encrypted\`, a Word file with a password`),
      503: unavailable,
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/kept-documents/{id}',
    summary: 'Read one of your kept documents',
    request: { params: idParam },
    responses: {
      200: json(KeptDocument, 'The document'),
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'get',
    path: '/api/kept-documents/{id}/file',
    summary: 'Open your kept document as it was uploaded, to show a cited page',
    description:
      'The bytes as stored, with x-content-type-options nosniff and a sandbox content security policy. HTML is sent as an attachment, so it is downloaded and never drawn; the rest inline. A client opens a PDF at the cited page with `#page=N`. Opening restarts the idle clock.',
    request: { params: idParam },
    responses: {
      200: {
        description: 'The file',
        content: Object.fromEntries(
          [
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'text/html',
            'application/xhtml+xml',
            'text/plain',
            'text/markdown',
          ].map((type) => [type, { schema: z.string().openapi({ format: 'binary' }) }]),
        ),
      },
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'delete',
    path: '/api/kept-documents/{id}',
    summary: 'Delete one of your kept documents',
    description:
      'It leaves your list at once. The worker then removes its chunks, then its files, then its row and the key its name was sealed with, and writes the audit entry. A delete stopped halfway is finished by its next try or the nightly retention.',
    request: { params: idParam },
    responses: {
      202: { description: 'Being deleted' },
      401: problem('Invalid or missing credentials'),
      403: noLogin,
      404: notFound,
      503: unavailable,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/kept-documents/erase',
    summary:
      "Delete every kept document of one person in the organisation (needs manage-services, a person's own login and a change reason; audited)",
    description:
      'For a person who has left: their documents are deleted in the same order as their own delete, without anyone reading them. The person is named by their login, as genki got it from the identity provider, or a guest of a hosted app by its app and guest id. An API key is refused, also one with manage-services.',
    request: {
      params: z.object({ tenant: z.string().openapi({ example: '991825827' }) }),
      headers: z.object({ 'change-reason': z.string() }),
      body: {
        content: {
          'application/json': {
            schema: z.union([
              z.object({ issuer: z.string(), subject: z.string() }),
              z.object({
                client: z.string().describe('The hosted app the guest belongs to'),
                guest: z.string().describe('The guest id from the app guest list'),
              }),
            ]),
          },
        },
      },
    },
    responses: {
      202: json(z.object({ deleting: z.number().int() }), 'How many documents are being deleted'),
      400: problem('No change reason, or neither issuer and subject nor client and guest'),
      401: problem('Invalid or missing credentials'),
      403: problem(`Missing the right manage-services; or ${keptLoginsOnlyType}`),
      404: problem('No such tenant for you, or no such guest of the app'),
      503: unavailable,
    },
  }),
];
