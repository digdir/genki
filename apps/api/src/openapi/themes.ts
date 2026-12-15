import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import {
  themeColorNames,
  themeColorSchemes,
  themeFonts,
  themeRadius,
  themeShellBounds,
  themeShellNames,
} from '@genai/definitions';
import { problemContent } from '../http.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });
const body = <T extends z.ZodType>(schema: T) => ({
  required: true,
  content: { 'application/json': { schema } },
});
const tenant = z.string().openapi({ param: { name: 'tenant', in: 'path' }, example: '991825827' });
const reason = z.object({
  'change-reason': z
    .string()
    .min(10)
    .openapi({
      param: { name: 'change-reason', in: 'header' },
      description: 'Why the change is made, at least 10 characters. Stored in the audit log.',
      example: 'Virksomheten får egne farger',
    }),
});

const hex = z.string().openapi({ example: '#0062BA' });

const shellOf = (bounded: boolean) =>
  z
    .object(
      Object.fromEntries(
        themeShellNames.map((name) => [
          name,
          bounded
            ? z
                .number()
                .int()
                .min(themeShellBounds[name].min)
                .max(themeShellBounds[name].max)
                .optional()
            : z.number().int().optional(),
        ]),
      ),
    )
    .describe(
      "The assistant shell's sizes in CSS pixels: the side panels' widths and the main column's floor and reading width, which move where the shell folds its panels",
    );

const Decorations = z
  .object({
    christmas: z.boolean().describe('Christmas decorations, shown from 1 December to 6 January'),
    until: z.iso.date().optional().describe('The last day they are shown'),
  })
  .describe("Seasonal decorations on the assistant's built-in blocks; a service's own layer only");

const ThemeLayer = z
  .object({
    colors: z
      .object(Object.fromEntries(themeColorNames.map((n) => [n, hex.optional()])))
      .optional(),
    borderRadius: z.number().int().min(themeRadius.min).max(themeRadius.max).optional(),
    typography: z.object({ fontFamily: z.enum(themeFonts).optional() }).optional(),
    colorScheme: z.enum(themeColorSchemes).optional(),
    shell: shellOf(true).optional(),
  })
  .describe(
    "One theme layer, the theme of Designsystemet's configuration narrowed by ADR 0063; what it leaves out comes from the layer below",
  );

const ServiceThemeLayer = ThemeLayer.extend({ decorations: Decorations.optional() }).describe(
  "A service's own theme layer, which alone may turn on seasonal decorations",
);

const EffectiveTheme = z
  .object({
    colors: z.object(Object.fromEntries(themeColorNames.map((n) => [n, hex]))),
    borderRadius: z.number().int(),
    typography: z.object({ fontFamily: z.enum(themeFonts) }),
    colorScheme: z.enum(themeColorSchemes),
    shell: shellOf(false),
    decorations: Decorations.optional().describe('Only when a layer turns them on'),
  })
  .describe('The theme after Digdir default, organisation and service layers');

const ContrastPair = z.object({
  color: z.enum(themeColorNames),
  scheme: z.enum(['light', 'dark']),
  pair: z
    .enum(['base-on-background', 'text-on-base'])
    .describe("The colour's base on the neutral background, or its text colour on its base"),
  foreground: hex,
  background: hex,
  ratio: z.number(),
  minimum: z.number(),
  required: z.boolean().describe('A required pair below its minimum refuses the theme'),
  ok: z.boolean(),
});

const PastedConfig = z
  .unknown()
  .describe(
    'A theme-builder configuration, whole (its first theme) or one theme, with flat or main and support colours; used instead of theme',
  );

const css = z
  .string()
  .nullable()
  .describe(
    "The stylesheet's path under the API, /v1/themes/{hash}.css, or null for Designsystemet's default",
  );

const EffectiveLayer = z.object({
  id: z.string().describe('digdir, organisation or service/{id}'),
  layer: z.enum(['default', 'organisation', 'service']),
  name: z.string(),
  service: z.string().optional(),
  version: z.number().int().optional(),
  changed: z.number().int().describe('How many values the layer sets itself'),
  draft: z.boolean().optional().describe("own is read from the service's draft"),
  pending: z
    .boolean()
    .optional()
    .describe("The organisation's Testutgave differs from the version I bruk"),
  own: ServiceThemeLayer.nullable(),
  theme: EffectiveTheme,
  css,
});

const OrganisationTheme = z.object({
  own: ThemeLayer.nullable(),
  theme: EffectiveTheme,
  css,
  version: z.number().int().describe('The Testutgave, which saves write'),
  inUseVersion: z
    .number()
    .int()
    .describe('The Testutgave version I bruk, which hosts in prod read; 0 before the first'),
  pending: z.boolean().describe('The Testutgave differs from the version I bruk'),
  pairs: z.array(ContrastPair),
  versions: z.array(
    z.object({
      version: z.number().int(),
      by: z.string(),
      at: z.string(),
      reason: z.string(),
      removed: z.boolean(),
      inUse: z.boolean().describe('This version is I bruk'),
    }),
  ),
});

const notFound = problem('Not found, or the blockStudio flag is off for the organisation');

const themeRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/v1/themes/{file}',
    summary:
      'A theme stylesheet by the SHA-256 of its configuration and library version (public, immutable, cached a year)',
    request: {
      params: z.object({
        file: z
          .string()
          .openapi({ param: { name: 'file', in: 'path' }, example: `${'0'.repeat(64)}.css` }),
      }),
    },
    responses: {
      200: { description: 'The stylesheet', content: { 'text/css': { schema: z.string() } } },
      404: problem('No stylesheet has that hash'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/themes',
    summary:
      "Every theme the organisation's apps can look like: Digdir default, the organisation's, and each service with an interface layout with its own layer or none, with their stylesheets",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(z.object({ data: z.array(EffectiveLayer) }), 'The themes'),
      401: problem('Not authenticated'),
      404: notFound,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/themes/organisation',
    summary: "The organisation's theme layer, its contrast pairs and its versions",
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(OrganisationTheme, 'The organisation theme'),
      401: problem('Not authenticated'),
      404: notFound,
    },
  }),
  createRoute({
    method: 'put',
    path: '/tenants/{tenant}/themes/organisation',
    summary:
      "Save a new version of the organisation's theme layer to its Testutgave, from theme or a pasted config; contrast checked and built first (manage-services, audited)",
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(
        z.object({
          theme: ThemeLayer.optional(),
          config: PastedConfig.optional(),
          ifVersion: z
            .number()
            .int()
            .optional()
            .describe('The Testutgave the caller saw; 0 for none'),
        }),
      ),
    },
    responses: {
      200: json(OrganisationTheme, 'Saved'),
      400: problem('No change reason, or an ifVersion that is not a whole number'),
      401: problem('Not authenticated'),
      403: problem('Lacks manage-services'),
      404: notFound,
      409: problem('ifVersion is not the current version'),
      422: problem(
        'urn:genai:problem:theme-invalid or urn:genai:problem:theme-contrast: the theme is refused, with the pairs below their minimum',
      ),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/tenants/{tenant}/themes/organisation',
    summary:
      "Go back to Digdir's default as the organisation's theme; saved as a new version (manage-services, audited)",
    request: { params: z.object({ tenant }), headers: reason },
    responses: {
      200: json(OrganisationTheme, 'Removed'),
      400: problem('No change reason'),
      401: problem('Not authenticated'),
      403: problem('Lacks manage-services'),
      404: notFound,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/themes/organisation/promote',
    summary:
      "«Ta i bruk»: put the organisation theme's Testutgave I bruk, which hosts in prod read (manage-services, audited)",
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: {
        required: false,
        content: {
          'application/json': {
            schema: z.object({
              ifVersion: z.number().int().optional().describe('The test edition the caller saw'),
            }),
          },
        },
      },
    },
    responses: {
      200: json(OrganisationTheme, 'Taken into use, or already in use'),
      400: problem('No change reason, or an ifVersion that is not a whole number'),
      401: problem('Not authenticated'),
      403: problem('Lacks manage-services'),
      404: notFound,
      409: problem('ifVersion is not the current Testutgave'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/themes/organisation/rollback',
    summary:
      '«Gå tilbake»: put an earlier Testutgave version I bruk; the Testutgave stays as it is (manage-services, audited)',
    request: {
      params: z.object({ tenant }),
      headers: reason,
      body: body(z.object({ version: z.number().int().describe('A Testutgave version') })),
    },
    responses: {
      200: json(OrganisationTheme, 'That version is I bruk'),
      400: problem('No change reason, or no whole version number'),
      401: problem('Not authenticated'),
      403: problem('Lacks manage-services'),
      404: problem('No such version, or the blockStudio flag is off for the organisation'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/themes/check',
    summary:
      'Check a theme layer on top of the layers below it and give its contrast pairs, without saving or building it',
    request: {
      params: z.object({ tenant }),
      body: body(
        z.object({
          theme: ServiceThemeLayer.optional(),
          config: PastedConfig.optional(),
          layer: z
            .enum(['organisation', 'service'])
            .optional()
            .describe('service checks it on top of the organisation theme'),
        }),
      ),
    },
    responses: {
      200: json(
        z.object({
          valid: z.boolean(),
          errors: z.array(z.object({ path: z.string(), message: z.string() })),
          layer: ServiceThemeLayer.describe(
            'The layer as given, or as read from the pasted config',
          ),
          theme: EffectiveTheme,
          pairs: z.array(ContrastPair),
        }),
        'The check',
      ),
      401: problem('Not authenticated'),
      403: problem('Lacks manage-services'),
      404: notFound,
      422: problem('urn:genai:problem:theme-invalid: the layer does not have the shape'),
    },
  }),
];

type DocumentedApp = { openAPIRegistry?: { registerPath(route: RouteConfig): void } };

export const documentThemeRoutes = (app: unknown) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const route of themeRoutes) registry.registerPath(route);
};
