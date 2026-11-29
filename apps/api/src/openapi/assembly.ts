import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { problemContent } from '../http.js';

const assemblyRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/v1/assembly/{file}',
    summary:
      "A file of this deploy's assistant assembly, or an earlier deploy's, by the SHA-256 of its bytes (public, immutable, cached a year)",
    request: {
      params: z.object({
        file: z
          .string()
          .openapi({ param: { name: 'file', in: 'path' }, example: `${'0'.repeat(64)}.js` }),
      }),
    },
    responses: {
      200: {
        description:
          'The ES module that exports `contract` and `mountAssistant`, or its stylesheet',
        content: {
          'text/javascript': { schema: z.string() },
          'text/css': { schema: z.string() },
        },
      },
      404: {
        description: 'No assembly file has that name: `urn:genai:problem:assembly-not-found`',
        content: problemContent,
      },
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentAssemblyRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of assemblyRoutes) registry.registerPath(route);
};
