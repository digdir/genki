import { platformTools } from '@genai/composition';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { t } from './i18n/index.js';
import type { PlatformModuleFactory } from './platform-modules.js';

const notSignedIn = (c: Context) =>
  c.json({ type: 'about:blank', title: t('problems.notSignedIn'), status: 401 }, 401, {
    'content-type': 'application/problem+json',
  });

/**
 * The tools the platform itself runs, which a service adds by ref in spec.tools (#669). The same
 * list seeds the definition check, so the builder offers exactly what a definition accepts. It
 * holds no connection tool: those come per organisation from /integrations.
 */
export const toolCatalogueModule: PlatformModuleFactory = () => ({
  id: 'tool-catalogue',
  mount: (app, deps) => {
    app.get('/tenants/:tenant/definitions/tools', async (c) => {
      const principal = await deps.authenticate(c.req.raw);
      if (!principal) return notSignedIn(c);
      const entered = enterTenant(c, deps.access, principal, c.req.param('tenant') ?? '');
      if ('response' in entered) return entered.response;
      return c.json({ data: platformTools });
    });
  },
});
