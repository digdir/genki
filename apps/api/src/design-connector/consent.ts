import type { Principal } from '@genai/contracts';
import { isApiKeyPrincipal } from '@genai/identity';
import type { Context } from 'hono';
import { enterTenant } from '../access.js';
import { AdminRefused, refusedBy, routeOnlyActions } from '../admin.js';
import { requireFlag } from '../feature-flags.js';
import { changeReasonOf } from '../http.js';
import { t } from '../i18n/index.js';
import type { PlatformModuleFactory } from '../platform-modules.js';
import { connectorCaller } from './acting.js';
import { hash, randomToken } from './grants.js';
import { diffOf, pathProblem } from './patch.js';
import type { DesignConnector } from './oauth.js';
import type { DesignConnectorSettings } from './settings.js';

export const connectAction = 'platform.design-connector.connect';
export const disconnectAction = 'platform.design-connector.disconnect';
const disconnectReason = 'Koblet Claude fra Utforming';

const personKinds = new Set<Principal['kind']>(['employee', 'operator']);

const slug = /^[a-z0-9][a-z0-9-]{0,62}$/;
const pointer = /^(\/([^~/]|~[01])*)+$/;
export const handoffLimits = { selection: 20, pointer: 512, text: 4000 } as const;

export const handoffPrompt = (
  handoff: {
    id: string;
    element: string;
    publisher?: string | undefined;
    edition: number;
    selection: string[];
    text: string;
  },
  tenant: string,
  address: string,
) =>
  [
    handoff.text,
    `This is a request from genki's Utforming for organisation ${tenant}, about the design element ${
      handoff.publisher ? `${handoff.publisher}/` : ''
    }${handoff.element}, edition ${handoff.edition}${
      handoff.selection.length ? `, the parts at ${handoff.selection.join(', ')}` : ''
    }. Its request id is ${handoff.id}.`,
    'Use the genki design connector (the MCP server genki-design): read the request with get_design_request, change only what it asks with edit_design_element, or edit_design_look for a built-in element, and pass the request id so the change shows as «Nytt fra Claude».',
    `If the connector is not connected yet: in claude.ai, add a custom connector under Settings, Connectors, with the address ${address}. In Claude Code, run: claude mcp add --transport http genki-design ${address}`,
  ].join('\n\n');

const readHandoff = (body: unknown) => {
  const {
    element,
    publisher,
    edition,
    selection = [],
    text,
  } = (body ?? {}) as Record<string, unknown>;
  const errors: { path: string; message: string }[] = [];
  if (publisher !== undefined && (typeof publisher !== 'string' || !/^\d{9}$/.test(publisher)))
    errors.push({ path: 'publisher', message: t('problems.handoffPublisher') });
  if (typeof element !== 'string' || !slug.test(element))
    errors.push({ path: 'element', message: 'lowercase letters, digits and dashes' });
  if (typeof edition !== 'number' || !Number.isInteger(edition) || edition < 1)
    errors.push({ path: 'edition', message: t('problems.handoffEdition') });
  if (
    !Array.isArray(selection) ||
    selection.length > handoffLimits.selection ||
    selection.some(
      (p) =>
        typeof p !== 'string' ||
        p.length > handoffLimits.pointer ||
        !pointer.test(p) ||
        pathProblem(p) !== undefined,
    )
  )
    errors.push({
      path: 'selection',
      message: t('problems.handoffSelection', { max: String(handoffLimits.selection) }),
    });
  if (typeof text !== 'string' || text.trim() === '' || text.length > handoffLimits.text)
    errors.push({
      path: 'text',
      message: t('problems.handoffText', { max: String(handoffLimits.text) }),
    });
  return errors.length
    ? { errors }
    : {
        handoff: {
          element: element as string,
          ...(typeof publisher === 'string' ? { publisher } : {}),
          edition: edition as number,
          selection: selection as string[],
          text: (text as string).trim(),
        },
      };
};

const refused = (c: Context, status: 403 | 404, code: string, title: string) =>
  c.json({ type: `urn:genai:problem:${code}`, title, status }, status, {
    'content-type': 'application/problem+json',
  });

/** The person as the grant keeps them: one organisation, and never as an operator. */
export const grantPrincipal = (principal: Principal, tenant: string): Principal => {
  const kept = principal.authorizedFor?.filter((a) => a.org === tenant);
  const name = principal.orgNames?.[tenant];
  return {
    kind: principal.kind === 'operator' ? 'employee' : principal.kind,
    subject: principal.subject,
    issuer: principal.issuer,
    ...(principal.name ? { name: principal.name } : {}),
    ...(principal.email ? { email: principal.email } : {}),
    ...(principal.assurance ? { assurance: principal.assurance } : {}),
    ...(principal.client ? { client: principal.client } : {}),
    ...(principal.scopes ? { scopes: principal.scopes } : {}),
    ...(principal.roles ? { roles: principal.roles } : {}),
    ...(principal.tenant === tenant ? { tenant } : {}),
    ...(kept && kept.length > 0 ? { authorizedFor: kept } : {}),
    ...(name ? { orgNames: { [tenant]: name } } : {}),
  };
};

const isPerson = (principal: Principal) =>
  personKinds.has(principal.kind) &&
  !isApiKeyPrincipal(principal) &&
  !principal.confinedTo &&
  !connectorCaller();

const redirectHost = (uri: string) => {
  const url = new URL(uri);
  return url.protocol === 'https:' ? url.hostname : 'loopback';
};

/** Block Studio's side of the connector: a person approves a connection, and ends their own. */
export const designConnectorModule =
  (connector: DesignConnector, settings: DesignConnectorSettings): PlatformModuleFactory =>
  () => ({
    id: 'design-connector',
    handlers: routeOnlyActions([connectAction, disconnectAction]),
    mount: (app, mounted) => {
      const studio = requireFlag(mounted, 'blockStudio');

      const person = async (c: Context) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal || !isPerson(principal))
          return {
            response: refused(c, 404, 'design-connector-person-only', t('problems.status404')),
          };
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(
          c,
          mounted.access,
          grantPrincipal(principal, tenant),
          tenant,
          'manage-services',
        );
        return 'response' in entered ? entered : { principal: entered.principal, tenant };
      };

      app.get('/tenants/:tenant/design-connector', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const used = await connector.grants.lastUsed(found.principal, found.tenant);
        return c.json({
          url: settings.resource,
          ...(used === undefined ? {} : { lastUsedAt: new Date(used).toISOString() }),
        });
      });

      app.get('/tenants/:tenant/design-connector/status', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const [until, used] = await Promise.all([
          connector.grants.authorizedUntil(found.principal, found.tenant),
          connector.grants.lastUsed(found.principal, found.tenant),
        ]);
        const iso = (at: number) => new Date(at).toISOString();
        return c.json({
          authorized: until !== undefined,
          ...(until === undefined ? {} : { authorizedUntil: iso(until) }),
          ...(used === undefined ? {} : { lastUsedAt: iso(used) }),
        });
      });

      app.get('/tenants/:tenant/design-connector/requests/:request', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const pending = await connector.grants.request(c.req.param('request') ?? '');
        if (!pending)
          return refused(c, 404, 'design-connector-request-gone', t('designConnector.requestGone'));
        return c.json({
          client: pending.clientName,
          redirect: redirectHost(pending.redirectUri),
          scope: pending.scope,
          startedAt: new Date(pending.startedAt).toISOString(),
        });
      });

      app.post('/tenants/:tenant/design-connector/requests/:request', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const body = (await c.req.json().catch(() => undefined)) as
          { decision?: unknown } | undefined;
        if (body?.decision !== 'allow' && body?.decision !== 'deny')
          return c.json(
            {
              type: 'urn:genai:problem:invalid-request',
              title: t('problems.invalidRequest'),
              status: 400,
              errors: [{ path: 'decision', message: t('designConnector.decisionInvalid') }],
            },
            400,
            { 'content-type': 'application/problem+json' },
          );
        const id = c.req.param('request') ?? '';
        const pending = await connector.grants.request(id);
        if (!pending || (await connector.grants.approval(id)))
          return refused(c, 404, 'design-connector-request-gone', t('designConnector.requestGone'));
        if (body.decision === 'deny') {
          await connector.grants.takeRequest(id);
          const target = new URL(pending.redirectUri);
          target.searchParams.set('error', 'access_denied');
          if (pending.state !== undefined) target.searchParams.set('state', pending.state);
          target.searchParams.set('iss', settings.issuer);
          return c.json({ redirect: target.toString() });
        }
        const finish = randomToken();
        const approved = await connector.grants.approve(
          id,
          { tenant: found.tenant, principal: found.principal, clientId: pending.clientId },
          hash('finish', finish),
        );
        if (!approved)
          return refused(c, 404, 'design-connector-request-gone', t('designConnector.requestGone'));
        try {
          const done = await mounted.admin.within(
            found.principal,
            connectAction,
            { tenant: found.tenant, client: pending.clientName, reason: changeReasonOf(c) ?? '' },
            async () => ({ value: true, target: `design-connector:${found.tenant}` }),
          );
          c.header('genai-task', done.task);
          return c.json({
            redirect: `${settings.issuer}/finish/${encodeURIComponent(id)}?f=${encodeURIComponent(finish)}`,
          });
        } catch (error) {
          await connector.grants.withdrawApproval(id);
          if (error instanceof AdminRefused) return refusedBy(c, error);
          throw error;
        }
      });

      app.put('/tenants/:tenant/design-connector/request', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const read = readHandoff(await c.req.json().catch(() => undefined));
        if ('errors' in read)
          return c.json(
            {
              type: 'urn:genai:problem:invalid-request',
              title: t('problems.invalidRequest'),
              status: 400,
              errors: read.errors,
            },
            400,
            { 'content-type': 'application/problem+json' },
          );
        const handoff = { id: randomToken(), ...read.handoff };
        await connector.grants.putHandoff(found.principal, found.tenant, handoff);
        return c.json({
          id: handoff.id,
          prompt: handoffPrompt(handoff, found.tenant, settings.resource),
        });
      });

      app.get('/tenants/:tenant/design-connector/request', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const handoff = await connector.grants.handoff(found.principal, found.tenant);
        if (!handoff)
          return refused(c, 404, 'design-connector-request-gone', t('problems.status404'));
        return c.json({
          id: handoff.id,
          element: handoff.element,
          ...(handoff.publisher ? { publisher: handoff.publisher } : {}),
          edition: handoff.edition,
          selection: handoff.selection,
          text: handoff.text,
          createdAt: new Date(handoff.createdAt).toISOString(),
          ...(handoff.readAt === undefined
            ? {}
            : { readAt: new Date(handoff.readAt).toISOString() }),
          ...(handoff.answered
            ? {
                answered: {
                  edition: handoff.answered.edition,
                  at: new Date(handoff.answered.at).toISOString(),
                },
              }
            : {}),
        });
      });

      app.delete('/tenants/:tenant/design-connector/request', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        await connector.grants.dropHandoff(found.principal, found.tenant);
        return c.body(null, 204);
      });

      app.get('/tenants/:tenant/design-connector/changes/:element', studio, async (c) => {
        const found = await person(c);
        if ('response' in found) return found.response;
        const element = c.req.param('element') ?? '';
        const versions = slug.test(element)
          ? await mounted.definitions.versions('Block', found.tenant, element)
          : [];
        const wanted = (name: string) => {
          const value = c.req.query(name);
          return value === undefined ? undefined : Number(value);
        };
        const to = versions.find((v) => v.version === (wanted('to') ?? versions.at(-1)?.version));
        const from = to
          ? versions.find((v) => v.version === (wanted('from') ?? to.version - 1))
          : undefined;
        if (!to || !from || from.version >= to.version)
          return refused(c, 404, 'design-connector-changes-gone', t('problems.status404'));
        const strip = (definition: unknown) => {
          const copy = structuredClone(definition) as { metadata?: Record<string, unknown> };
          if (copy.metadata) delete copy.metadata.version;
          return copy;
        };
        return c.json({
          element,
          from: from.version,
          to: to.version,
          author: to.author ?? 'person',
          changes: diffOf(strip(from.definition), strip(to.definition)),
        });
      });

      app.get('/tenants/:tenant/design-connector/grant-check', studio, async (c) => {
        const principal = connectorCaller(c.req.raw)?.principal;
        if (!principal)
          return refused(c, 404, 'design-connector-person-only', t('problems.status404'));
        const entered = enterTenant(
          c,
          mounted.access,
          principal,
          c.req.param('tenant') ?? '',
          'manage-services',
        );
        return 'response' in entered ? entered.response : c.body(null, 204);
      });

      app.delete('/tenants/:tenant/design-connector/grants', studio, async (c) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal || !isPerson(principal))
          return refused(c, 404, 'design-connector-person-only', t('problems.status404'));
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant);
        if ('response' in entered) return entered.response;
        try {
          const done = await mounted.admin.within(
            entered.principal,
            disconnectAction,
            { tenant, reason: changeReasonOf(c) ?? disconnectReason },
            async () => ({
              value: await connector.grants.endFor(principal),
              target: `design-connector:${tenant}`,
            }),
          );
          c.header('genai-task', done.task);
          return c.json({ ended: done.value });
        } catch (error) {
          if (error instanceof AdminRefused) return refusedBy(c, error);
          throw error;
        }
      });
    },
  });
