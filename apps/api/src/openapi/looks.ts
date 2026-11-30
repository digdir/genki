import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { problemContent } from '../http.js';

const lookRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/v1/looks/{file}',
    summary:
      "The stylesheet of a service's look editions by the SHA-256 of its bytes (public, immutable, cached a year)",
    request: {
      params: z.object({
        file: z
          .string()
          .openapi({ param: { name: 'file', in: 'path' }, example: `${'0'.repeat(64)}.css` }),
      }),
    },
    responses: {
      200: { description: 'The stylesheet', content: { 'text/css': { schema: z.string() } } },
      404: { description: 'No stylesheet has that hash', content: problemContent },
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentLookRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of lookRoutes) registry.registerPath(route);
};
