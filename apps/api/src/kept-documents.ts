import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { checkContent, docxType, pdfType, uploadLimits } from '@genai/adapter-openai';
import type { Principal } from '@genai/contracts';
import {
  keptFolder,
  keptReadingMs,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptJob,
  type KeptLogin,
} from '@genai/jobs';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { enterTenant } from './access.js';
import { routeOnlyActions } from './admin.js';
import { uploadName } from './dataset-uploads.js';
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

/** The types a kept document may have: what the one intake reads (ADR 0077). */
export const keptTypes: Record<string, string> = {
  '.pdf': pdfType,
  '.docx': docxType,
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};

/**
 * The login a person's kept documents belong to, or undefined. Only an employee or citizen genki
 * verified from their own login has kept documents: never an API key (also one that names a user in
 * `x-user-id`), a Maskinporten client, or an operator acting in an organisation (ADR 0077, #1168 Q9).
 */
export const keptLoginOf = (principal: Principal | undefined): KeptLogin | undefined => {
  if (!principal) return undefined;
  if (principal.kind !== 'employee' && principal.kind !== 'citizen') return undefined;
  if (principal.actor || principal.confinedTo || !principal.tenant) return undefined;
  return { tenant: principal.tenant, issuer: principal.issuer, subject: principal.subject };
};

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
  status: 400 | 401 | 403 | 404 | 413 | 415 | 422 | 503,
  title: string,
  extra: Record<string, unknown> = {},
) =>
  c.json({ type: 'about:blank', title, status, ...extra }, status, {
    'content-type': 'application/problem+json',
  });

const attachment = (name: string) => {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_');
  return `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

/** The upload's request may hold one file of the intake's size, and the form around it. */
const maxRequestBytes = uploadLimits.maxBytes + 64 * 1024;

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

      const receive = async (
        c: Context,
        g: { principal: Principal; login: KeptLogin; kept: KeptDocumentsService },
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
        const user = await g.kept.store.userOf(g.login, true);
        if (!user)
          return problem(c, 503, t('problems.keptUnavailable'), { type: keptUnavailableType });
        const id = randomUUID();
        const tenant = g.login.tenant;
        // The file first, then its row, then the job: a job never finds a row without its file.
        await deps.blobs.put({ tenant, path: `${keptFolder(user, id)}/${name}` }, body, mediaType);
        const document = await g.kept.store.add(tenant, {
          id,
          user,
          name: file.name.normalize('NFC').slice(0, 200),
          mediaType,
          size: body.byteLength,
        });
        try {
          await g.kept.sendRead({ tenant, document: id });
        } catch (error) {
          // Without its job it would stay `reading`: its files and row go again at once.
          await g.kept.store.markDeleting(tenant, user, id);
          await g.kept.sendDelete({ tenant, document: id }).catch(() => undefined);
          throw error;
        }
        // Never the file's name: a name can name a person (ADR 0077).
        await mounted.admin.recordOwnChange(
          g.principal,
          'platform.kept-document.add',
          tenant,
          `kept-document:${id}`,
          `user:${user}, ${mediaType}, ${body.byteLength} bytes`,
        );
        return c.json(keptView(document, now()), 202);
      };

      app.post('/api/kept-documents', async (c) => {
        if (Number(c.req.header('content-length')) > maxRequestBytes) return tooLarge(c);
        const g = await own(c, false);
        if ('response' in g) return g.response;
        // In lockdown a person who may not use models gets no document embedded for them.
        if (deps.modelAdmission && !deps.modelAdmission(g.principal))
          return problem(c, 403, t('problems.keptLockdown'), { code: 'model_use_refused' });
        let answer: Response | undefined;
        const refused = await limitBody(c, async () => {
          answer = await receive(c, g);
        });
        return refused ?? answer ?? problem(c, 400, t('problems.keptOneFile'));
      });

      app.get('/api/kept-documents/:id', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const found = g.user
          ? await g.kept.store.get(g.login.tenant, g.user, (c.req.param('id') ?? ''))
          : undefined;
        if (!found) return problem(c, 404, 'Not found');
        return c.json(keptView(found, now()));
      });

      /** The original file, for the client to open at a cited page (`#page=N`); opening restarts its clock. */
      app.get('/api/kept-documents/:id/file', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const id = (c.req.param('id') ?? '');
        const found = g.user ? await g.kept.store.get(g.login.tenant, g.user, id) : undefined;
        if (!found || !g.user) return problem(c, 404, 'Not found');
        const folder = `${keptFolder(g.user, found.id)}/`;
        const upload = (await deps.blobs.list(g.login.tenant, folder)).find(
          (b) => !b.path.slice(folder.length).includes('/'),
        );
        const stored =
          upload && (await deps.blobs.get({ tenant: g.login.tenant, path: upload.path }));
        if (!stored) return problem(c, 404, 'Not found');
        await g.kept.store.touch(g.login.tenant, g.user, [found.id], now().toISOString());
        return c.body(stored.body.slice().buffer, 200, {
          'content-type': found.mediaType,
          'content-length': String(stored.body.byteLength),
          'content-disposition': attachment(found.name || 'dokument'),
          'x-content-type-options': 'nosniff',
          'content-security-policy': "sandbox; default-src 'none'",
          'cache-control': 'private, no-store',
        });
      });

      app.delete('/api/kept-documents/:id', async (c) => {
        const g = await own(c, false);
        if ('response' in g) return g.response;
        const id = (c.req.param('id') ?? '');
        const marked =
          g.user !== undefined &&
          (await g.kept.store.get(g.login.tenant, g.user, id)) !== undefined &&
          (await g.kept.store.markDeleting(g.login.tenant, g.user, id));
        if (!marked) return problem(c, 404, 'Not found');
        // A job lost here is sent again by the nightly retention, which finds the `deleting` row.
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
          { issuer?: unknown; subject?: unknown } | undefined;
        if (typeof body?.issuer !== 'string' || typeof body.subject !== 'string')
          return problem(c, 400, t('problems.keptErasePerson'));
        const login = { tenant, issuer: body.issuer, subject: body.subject };
        const done = await mounted.admin.within(
          entered.principal,
          'platform.kept-document.erase',
          { tenant, reason },
          async () => {
            const user = await kept.store.userOf(login, false);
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
