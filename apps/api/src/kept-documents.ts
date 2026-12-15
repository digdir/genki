import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import {
  checkContent,
  docxType,
  htmlType,
  pdfType,
  uploadLimits,
  xhtmlType,
} from '@genai/adapter-openai';
import type { Principal } from '@genai/contracts';
import { guestKeptCap } from '@genai/identity';
import {
  guestKeptLogin,
  keptFolderOf,
  keptLoginOf,
  KeptProjectGoneError,
  keptReadingMs,
  keptScopeOf,
  storeKeptUpload,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptJob,
  type KeptLogin,
  type KeptUpload,
} from '@genai/jobs';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  answerDocumentOf,
  answerFileName,
  answerMarkdown,
  answerTitleMax,
} from './answer-document.js';
import { answerWords } from './answer-documents.js';
import { enterTenant } from './access.js';
import { routeOnlyActions } from './admin.js';
import { uploadName } from './dataset-uploads.js';
import { guestEndedType } from './app-guests.js';
import { changeReasonOf } from './http.js';
import { t } from './i18n/index.js';
import type { PlatformModule, PlatformModuleFactory } from './platform-modules.js';

/** What the kept-document routes need beyond the module deps: the rows, and the worker's two queues. */
export interface KeptDocumentsService {
  store: KeptDocumentStore;
  sendRead(job: KeptJob): Promise<unknown>;
  sendDelete(job: KeptJob): Promise<unknown>;
  now?: () => Date;
}

export const keptLoginsOnlyType = 'urn:genai:problem:kept-documents-logins-only';
export const uploadEncryptedType = 'urn:genai:problem:upload-encrypted';
export const keptUnavailableType = 'urn:genai:problem:kept-documents-unavailable';
export const keptCapType = 'urn:genai:problem:kept-documents-cap';
/** Every other error of the kept-document routes; its `code` says which. */
export const keptProblemType = 'urn:genai:problem:kept-documents';

/** The types a kept document may have: what the one intake reads (ADR 0077). */
export const keptTypes: Record<string, string> = {
  '.pdf': pdfType,
  '.docx': docxType,
  '.html': htmlType,
  '.htm': htmlType,
  '.xhtml': xhtmlType,
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};

export { keptLoginOf };

/** A kept document as its owner's list shows it; `deleting` ones are not listed. */
export const keptView = (document: KeptDocument, now: Date) => {
  const timedOut =
    document.status === 'reading' && now.getTime() - Date.parse(document.createdAt) > keptReadingMs;
  return {
    id: document.id,
    name: document.name,
    mediaType: document.mediaType,
    size: document.size,
    status: timedOut ? ('refused' as const) : document.status,
    ...(timedOut
      ? { reason: 'document_conversion_timeout' as const }
      : document.reason
        ? { reason: document.reason }
        : {}),
    createdAt: document.createdAt,
    lastUsed: document.lastUsed,
  };
};

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 503,
  title: string,
  extra: Record<string, unknown> = {},
) =>
  c.json({ type: keptProblemType, title, status, ...extra }, status, {
    'content-type': 'application/problem+json',
  });

/** Types a browser would run if it drew them: their original is only ever downloaded (#1527). */
const downloadOnlyTypes = new Set([htmlType, xhtmlType]);

/** HTML is sent as an attachment, never run in genki's origin; the rest inline for `#page=N` (#1527). */
const disposition = (mediaType: string, name: string) => {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_');
  const how = downloadOnlyTypes.has(mediaType) ? 'attachment' : 'inline';
  return `${how}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

/** The upload's request may hold one file of the intake's size, and the form around it. */
const maxRequestBytes = uploadLimits.maxBytes + 64 * 1024;

const answerRequestMaxKb = 16;

export const keptDocumentsModule: PlatformModuleFactory = (deps): PlatformModule => {
  const kept = deps.kept;
  return {
    id: 'kept-documents',
    handlers: routeOnlyActions(['platform.kept-document.erase']),
    mount: (app, mounted) => {
      const now = () => kept?.now?.() ?? new Date();

      /** The caller's own login and user id; never a tenant or user from the request. */
      const own = async (
        c: Context,
        create: boolean,
      ): Promise<
        | { response: Response }
        | {
            principal: Principal;
            login: KeptLogin;
            user: string | undefined;
            kept: KeptDocumentsService;
          }
      > => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return { response: problem(c, 401, 'Unauthorized') };
        const login = keptLoginOf(principal);
        if (!login)
          return {
            response: problem(c, 403, t('problems.keptLoginsOnly'), { type: keptLoginsOnlyType }),
          };
        if (!kept)
          return {
            response: problem(c, 503, t('problems.keptUnavailable'), { type: keptUnavailableType }),
          };
        return { principal, login, user: await kept.store.userOf(login, create), kept };
      };

      app.get('/api/kept-documents', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const documents = g.user ? await g.kept.store.list(g.login.tenant, g.user) : [];
        const at = now();
        return c.json({ data: documents.map((d) => keptView(d, at)) });
      });

      const tooLarge = (c: Context) =>
        problem(c, 413, t('problems.status413'), {
          code: 'document_too_large',
          detail: t('problems.keptTooLarge', { size: uploadLimits.maxBytes / (1024 * 1024) }),
        });
      const limitBody = bodyLimit({ maxSize: maxRequestBytes, onError: tooLarge });

      const projectGone = (c: Context) =>
        problem(c, 404, t('problems.keptProjectNotFound'), { code: 'project_not_found' });

      /**
       * The caller's own project named in the path, or a 404 answer: another user's project answers the
       * same as a missing one. Only after this does a route read, write or delete in its scope (#1188).
       */
      const ownProject = async (
        c: Context,
        g: { principal: Principal },
      ): Promise<{ project: string } | { response: Response }> => {
        const project = c.req.param('project') ?? '';
        const owned = deps.ownProject ? await deps.ownProject(g.principal, project) : false;
        return owned ? { project } : { response: projectGone(c) };
      };

      const receive = async (
        c: Context,
        g: { principal: Principal; login: KeptLogin; kept: KeptDocumentsService },
        project?: string,
      ) => {
        const form = await c.req.parseBody().catch(() => undefined);
        const file = form?.file;
        if (!(file instanceof File))
          return problem(c, 400, t('problems.keptOneFile'), { code: 'invalid_documents' });
        const name = uploadName(file.name);
        const mediaType = name ? keptTypes[extname(name).toLowerCase()] : undefined;
        if (!name || !mediaType)
          return problem(c, 415, t('problems.keptUnsupportedType'), {
            code: 'unsupported_document_type',
          });
        if (file.size > uploadLimits.maxBytes) return tooLarge(c);
        if (file.size === 0)
          return problem(c, 400, t('problems.keptEmpty'), { code: 'document_no_text' });
        const body = new Uint8Array(await file.arrayBuffer());
        const wrong = checkContent(name, mediaType, body);
        if (wrong?.code === 'document_encrypted')
          return problem(c, 422, t('problems.keptEncrypted'), {
            type: uploadEncryptedType,
            code: 'document_encrypted',
          });
        if (wrong) return problem(c, 415, t('problems.keptUnsupportedType'), { code: wrong.code });
        return keep(c, g, project, { shown: file.name, name, mediaType, body });
      };

      const overGuestCap = async (
        principal: Principal,
        store: KeptDocumentStore,
        tenant: string,
        user: string,
        adding: number,
      ) => {
        if (principal.kind !== 'guest') return false;
        const app = principal.confinedTo?.client;
        if (!app) return true;
        const cap = guestKeptCap(await deps.guestLimitOf?.(tenant, app));
        const projects = Object.keys(await store.countProjects(tenant, user));
        const held = [
          ...(await store.list(tenant, user)),
          ...(
            await Promise.all(projects.map((project) => store.listProject(tenant, user, project)))
          ).flat(),
        ];
        const bytes = held.reduce((sum, d) => sum + d.size, 0);
        return held.length + 1 > cap.documents || bytes + adding > cap.bytes;
      };

      const keep = async (
        c: Context,
        g: { principal: Principal; login: KeptLogin; kept: KeptDocumentsService },
        project: string | undefined,
        file: { shown: string; name: string; mediaType: string; body: Uint8Array },
      ) => {
        const { name, mediaType, body } = file;
        const user = await g.kept.store.userOf(g.login, true);
        if (!user)
          return problem(c, 503, t('problems.keptUnavailable'), { type: keptUnavailableType });
        const tenant = g.login.tenant;
        if (await overGuestCap(g.principal, g.kept.store, tenant, user, body.byteLength))
          return problem(c, 409, t('problems.keptGuestCap'), {
            type: keptCapType,
            code: 'kept_cap_reached',
          });
        const id = randomUUID();
        const owner = { user, id, ...(project === undefined ? {} : { project }) };
        let ended = false;
        const store = g.kept.store;
        let stored: KeptUpload;
        try {
          stored = await storeKeptUpload(
            {
              store: {
                find: (...args) => store.find(...args),
                markDeleting: (...args) => store.markDeleting(...args),
                add: async (tenantOf, document) => {
                  const added = await store.add(tenantOf, document);
                  if (await deps.guestEnded?.(g.principal)) {
                    ended = true;
                    await store.markDeleting(tenantOf, user, id);
                  }
                  return added;
                },
              },
              blobs: deps.blobs,
              sendRead: g.kept.sendRead,
              sendDelete: g.kept.sendDelete,
            },
            tenant,
            {
              ...owner,
              name: file.shown.normalize('NFC').slice(0, 200),
              mediaType,
              size: body.byteLength,
            },
            { name, body, mediaType },
          );
        } catch (error) {
          // The project was deleted after the route found it: the upload answers as for a missing one.
          if (error instanceof KeptProjectGoneError) return projectGone(c);
          throw error;
        }
        // Deleted while its file was stored (a project delete, an erase, another tab): gone, as asked.
        if (ended)
          return problem(c, 403, t('problems.guestEnded'), {
            type: guestEndedType,
            code: 'guest_ended',
          });
        if ('gone' in stored)
          return project === undefined ? problem(c, 404, 'Not found') : projectGone(c);
        const document = stored.document;
        // Never the file's name: a name can name a person (ADR 0077).
        await mounted.admin.recordOwnChange(
          g.principal,
          'platform.kept-document.add',
          tenant,
          `kept-document:${id}`,
          `${keptScopeOf(owner)}, ${mediaType}, ${body.byteLength} bytes`,
        );
        return c.json(keptView(document, now()), 202);
      };

      const upload = async (c: Context, inProject: boolean) => {
        if (Number(c.req.header('content-length')) > maxRequestBytes) return tooLarge(c);
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const scope = inProject ? await ownProject(c, g) : undefined;
        if (scope && 'response' in scope) return scope.response;
        // In lockdown a person who may not use models gets no document embedded for them.
        if (deps.modelAdmission && !deps.modelAdmission(g.principal))
          return problem(c, 403, t('problems.keptLockdown'), { code: 'model_use_refused' });
        let answer: Response | undefined;
        const refused = await limitBody(c, async () => {
          answer = await receive(c, g, scope?.project);
        });
        return refused ?? answer ?? problem(c, 400, t('problems.keptOneFile'));
      };

      app.post('/api/kept-documents', (c) => upload(c, false));

      app.get('/api/kept-documents/:id', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const found = g.user
          ? await g.kept.store.get(g.login.tenant, g.user, c.req.param('id') ?? '')
          : undefined;
        if (!found) return problem(c, 404, 'Not found');
        return c.json(keptView(found, now()));
      });

      /** A document's original file; opening it restarts its idle clock. */
      const original = async (
        c: Context,
        tenant: string,
        user: string,
        found: KeptDocument,
        store: KeptDocumentsService,
      ) => {
        const folder = `${keptFolderOf(found)}/`;
        const upload = (await deps.blobs.list(tenant, folder)).find(
          (b) => !b.path.slice(folder.length).includes('/'),
        );
        const stored = upload && (await deps.blobs.get({ tenant, path: upload.path }));
        if (!stored) return problem(c, 404, 'Not found');
        await store.store.touch(tenant, user, [found.id], now().toISOString());
        return c.body(new Uint8Array(stored.body), 200, {
          'content-type': found.mediaType,
          'content-length': String(stored.body.byteLength),
          'content-disposition': disposition(found.mediaType, found.name || 'dokument'),
          'x-content-type-options': 'nosniff',
          'content-security-policy': "sandbox; default-src 'none'",
          'cache-control': 'private, no-store',
        });
      };

      /** The original file, for the client to open at a cited page (`#page=N`); opening restarts its clock. */
      app.get('/api/kept-documents/:id/file', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const id = c.req.param('id') ?? '';
        const found = g.user ? await g.kept.store.get(g.login.tenant, g.user, id) : undefined;
        if (!found || !g.user) return problem(c, 404, 'Not found');
        return original(c, g.login.tenant, g.user, found, g.kept);
      });

      app.delete('/api/kept-documents/:id', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const id = c.req.param('id') ?? '';
        const marked =
          g.user !== undefined &&
          (await g.kept.store.get(g.login.tenant, g.user, id)) !== undefined &&
          (await g.kept.store.markDeleting(g.login.tenant, g.user, id));
        if (!marked) return problem(c, 404, 'Not found');
        // A job lost here is sent again by the nightly retention, which finds the `deleting` row.
        await g.kept.sendDelete({ tenant: g.login.tenant, document: id }).catch(() => undefined);
        return c.body(null, 202);
      });

      /** The caller's login, and their own project named in the path; else the answer. */
      const inProject = async (c: Context) => {
        const g = await own(c, false);
        if ('response' in g) return g;
        const scope = await ownProject(c, g);
        if ('response' in scope) return scope;
        return { ...g, project: scope.project };
      };

      /** A project's own documents (#1188): «Egne dokumenter» on the project's page. */
      app.get('/api/projects/:project/documents', async (c) => {
        const g = await inProject(c);
        if ('response' in g) return g.response;
        const documents = g.user
          ? await g.kept.store.listProject(g.login.tenant, g.user, g.project)
          : [];
        const at = now();
        return c.json({ data: documents.map((d) => keptView(d, at)) });
      });

      app.post('/api/projects/:project/documents', (c) => upload(c, true));

      app.post(
        '/api/projects/:project/documents/answers',
        bodyLimit({
          maxSize: answerRequestMaxKb * 1024,
          onError: (c) =>
            problem(c, 413, t('problems.status413'), {
              code: 'request_too_large',
              detail: t('problems.answerRequestTooLarge', { size: answerRequestMaxKb }),
            }),
        }),
        async (c) => {
          const g = await inProject(c);
          if ('response' in g) return g.response;
          if (deps.modelAdmission && !deps.modelAdmission(g.principal))
            return problem(c, 403, t('problems.keptLockdown'), { code: 'model_use_refused' });
          const asked = (await c.req.json().catch(() => undefined)) as
            { conversation?: unknown; task?: unknown; title?: unknown } | undefined;
          const { conversation, task, title } = asked ?? {};
          if (
            typeof conversation !== 'string' ||
            typeof task !== 'string' ||
            !conversation ||
            !task ||
            conversation.length > 200 ||
            task.length > 200 ||
            (title !== undefined && (typeof title !== 'string' || title.length > answerTitleMax))
          )
            return problem(c, 400, t('problems.answerRequest'), { code: 'invalid_request' });
          const found = await deps.answerOf?.(g.principal, conversation, task);
          if (!found)
            return problem(c, 404, t('problems.answerNotFound'), { code: 'answer_not_found' });
          const words = answerWords();
          const document = answerDocumentOf(found, words, title);
          const body = new TextEncoder().encode(answerMarkdown(document, words));
          if (body.byteLength > uploadLimits.maxBytes) return tooLarge(c);
          const shown = answerFileName(document.title, 'md');
          return keep(c, g, g.project, {
            shown,
            name: uploadName(shown) ?? 'svar.md',
            mediaType: 'text/markdown',
            body,
          });
        },
      );

      app.get('/api/projects/:project/documents/:id', async (c) => {
        const g = await inProject(c);
        if ('response' in g) return g.response;
        const found = g.user
          ? await g.kept.store.getProject(
              g.login.tenant,
              g.user,
              g.project,
              c.req.param('id') ?? '',
            )
          : undefined;
        if (!found) return problem(c, 404, 'Not found');
        return c.json(keptView(found, now()));
      });

      app.get('/api/projects/:project/documents/:id/file', async (c) => {
        const g = await inProject(c);
        if ('response' in g) return g.response;
        const found = g.user
          ? await g.kept.store.getProject(
              g.login.tenant,
              g.user,
              g.project,
              c.req.param('id') ?? '',
            )
          : undefined;
        if (!found || !g.user) return problem(c, 404, 'Not found');
        return original(c, g.login.tenant, g.user, found, g.kept);
      });

      app.delete('/api/projects/:project/documents/:id', async (c) => {
        const g = await inProject(c);
        if ('response' in g) return g.response;
        const id = c.req.param('id') ?? '';
        const marked =
          g.user !== undefined &&
          (await g.kept.store.getProject(g.login.tenant, g.user, g.project, id)) !== undefined &&
          (await g.kept.store.markDeleting(g.login.tenant, g.user, id));
        if (!marked) return problem(c, 404, 'Not found');
        await g.kept.sendDelete({ tenant: g.login.tenant, document: id }).catch(() => undefined);
        return c.body(null, 202);
      });

      /**
       * An admin with Administrere tjenester deletes every kept document of one person in the
       * organisation, with a change reason and from their own login, without reading them (ADR 0077).
       */
      app.post('/tenants/:tenant/kept-documents/erase', async (c) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return problem(c, 401, 'Unauthorized');
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
        if ('response' in entered) return entered.response;
        const actor = entered.principal.actor ?? entered.principal;
        if (actor.kind !== 'employee' && actor.kind !== 'operator')
          return problem(c, 403, t('problems.keptLoginsOnly'), { type: keptLoginsOnlyType });
        if (!kept)
          return problem(c, 503, t('problems.keptUnavailable'), { type: keptUnavailableType });
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!reason) return problem(c, 400, t('problems.aReasonIsRequired'));
        const body = (await c.req.json().catch(() => undefined)) as
          { issuer?: unknown; subject?: unknown; client?: unknown; guest?: unknown } | undefined;
        let login: KeptLogin | undefined;
        if (typeof body?.client === 'string' && typeof body.guest === 'string') {
          const { client, guest } = body;
          const found = (await deps.appGuests?.guests(tenant, client))?.find((g) => g.id === guest);
          if (!found) return problem(c, 404, 'Not found');
          login = guestKeptLogin(tenant, client, found.issuer, found.personKey);
        } else if (typeof body?.issuer === 'string' && typeof body.subject === 'string')
          login = { tenant, issuer: body.issuer, subject: body.subject };
        if (!login) return problem(c, 400, t('problems.keptErasePerson'));
        const person = login;
        const done = await mounted.admin.within(
          entered.principal,
          'platform.kept-document.erase',
          { tenant, reason },
          async () => {
            const user = await kept.store.userOf(person, false);
            const ids = user ? await kept.store.markUserDeleting(tenant, user) : [];
            for (const document of ids)
              await kept.sendDelete({ tenant, document }).catch(() => undefined);
            return {
              value: ids.length,
              target: user ? `kept-user:${user}` : 'kept-user:none',
              audit: { documents: ids.length },
            };
          },
        );
        c.header('genai-task', done.task);
        return c.json({ deleting: done.value }, 202);
      });
    },
  };
};
