import { hasher } from '@genai/crypto-policy/node';
import {
  digdirTheme,
  effectiveTheme,
  isDefaultTheme,
  isShellMainInverted,
  serviceThemeLayer,
  themeColorNames,
  themeFonts,
  themeLayer,
  themeLayerFromConfig,
  type EffectiveTheme,
  type ServiceThemeLayer,
  type ThemeConfigResult,
  type ThemeColorName,
  type ThemeLayer,
  type ValidationError,
} from '@genai/definitions';
import type { Context } from 'hono';
import { z } from 'zod';
import { enterTenant } from './access.js';
import { actorOf, AdminRefused, refusedBy, routeOnlyActions } from './admin.js';
import {
  appendVersion,
  platformScope,
  serialized,
  VersionConflict,
  type ConfigEntryStore,
} from './config-store.js';
import { requireFlag } from './feature-flags.js';
import { generateColorScale, getContrastFromHex } from './color-scale.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { t } from './i18n/index.js';
import { documentThemeRoutes } from './openapi/themes.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { productionEnvironment } from './service-environments.js';
import { serviceDrafts } from './service-drafts.js';
import { themeCss } from './theme-css.js';
import { themeTemplateVersion } from './theme-template.js';

export const themeLibraryVersion = themeTemplateVersion;
export const organisationThemeKind = 'theme';
export const organisationThemeId = 'organisation';
export const organisationInUseThemeId = 'organisation-in-use';
export const themeStylesheetKind = 'theme-stylesheet';
export const themeContrastType = 'urn:genai:problem:theme-contrast';
export const themeInvalidType = 'urn:genai:problem:theme-invalid';
export const themeSetAction = 'platform.theme.organisation.set';
export const themeRemoveAction = 'platform.theme.organisation.remove';
export const themePromoteAction = 'platform.theme.organisation.promote';
export const themeRollbackAction = 'platform.theme.organisation.rollback';

export type ThemeEdition = 'test' | 'inUse';
export const editionFor = (environment: string): ThemeEdition =>
  environment === productionEnvironment ? 'inUse' : 'test';
const editionId = (edition: ThemeEdition) =>
  edition === 'inUse' ? organisationInUseThemeId : organisationThemeId;

interface InUseTheme {
  layer: ThemeLayer | null;
  from: number;
}

export const contrastMinimum = { 'base-on-background': 3, 'text-on-base': 4.5 } as const;
export type ContrastPairName = keyof typeof contrastMinimum;

export interface ContrastPair {
  color: ThemeColorName;
  scheme: 'light' | 'dark';
  pair: ContrastPairName;
  foreground: string;
  background: string;
  ratio: number;
  minimum: number;
  required: boolean;
  ok: boolean;
}

const requiredOnBackground: readonly ThemeColorName[] = ['accent', 'neutral'];

export const contrastPairs = (theme: EffectiveTheme): ContrastPair[] =>
  (['light', 'dark'] as const).flatMap((scheme) => {
    const surface = generateColorScale(theme.colors.neutral, scheme)['background-default'];
    return themeColorNames.flatMap((color) => {
      const scale = generateColorScale(theme.colors[color], scheme);
      const base = scale['base-default'];
      const pairs: [ContrastPairName, string, string, boolean][] = [
        ['base-on-background', base, surface, requiredOnBackground.includes(color)],
        ['text-on-base', scale['base-contrast-default'], base, true],
      ];
      return pairs.map(([pair, foreground, background, required]): ContrastPair => {
        const ratio = getContrastFromHex(foreground, background);
        const minimum = contrastMinimum[pair];
        return {
          color,
          scheme,
          pair,
          foreground,
          background,
          ratio: Math.round(ratio * 100) / 100,
          minimum,
          required,
          ok: ratio >= minimum,
        };
      });
    });
  });

const configOf = (theme: EffectiveTheme) => ({
  colors: Object.fromEntries(themeColorNames.map((name) => [name, theme.colors[name]])),
  borderRadius: theme.borderRadius,
  typography: { fontFamily: theme.typography.fontFamily },
});

const layerColors = themeLayer.shape.colors.unwrap().shape;

export const themeInput = z.strictObject({
  colors: z.strictObject({
    accent: layerColors.accent.unwrap(),
    neutral: layerColors.neutral.unwrap(),
    brand1: layerColors.brand1.unwrap(),
    brand2: layerColors.brand2.unwrap(),
    brand3: layerColors.brand3.unwrap(),
  }),
  borderRadius: themeLayer.shape.borderRadius.unwrap(),
  typography: z.strictObject({ fontFamily: z.enum(themeFonts) }),
});

const inputProblems = (theme: EffectiveTheme, path: string): ValidationError[] => {
  const parsed = themeInput.safeParse(configOf(theme));
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        path: [path, ...issue.path.map(String)].join('.'),
        message: issue.message,
      }));
};

const contrastPrefix = 'theme-contrast: ';

const contrastProblems = (theme: EffectiveTheme, path: string): ValidationError[] =>
  contrastPairs(theme)
    .filter((p) => p.required && !p.ok)
    .map((p) => ({
      path: `${path}.colors.${p.color}`,
      message:
        contrastPrefix +
        t(p.pair === 'text-on-base' ? 'problems.themeContrastText' : 'problems.themeContrastBase', {
          color: p.color,
          scheme: t(p.scheme === 'dark' ? 'problems.themeSchemeDark' : 'problems.themeSchemeLight'),
          ratio: p.ratio.toFixed(2),
          minimum: String(p.minimum),
        }),
    }));

export const layerProblems = (
  layer: unknown,
  path: string,
  schema: typeof themeLayer | typeof serviceThemeLayer = themeLayer,
): ValidationError[] => {
  const parsed = schema.safeParse(layer);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        path: [path, ...issue.path.map(String)].join('.'),
        message: issue.message,
      }));
};

const configProblem = (result: Exclude<ThemeConfigResult, { ok: true }>): ValidationError => ({
  path: 'config',
  message:
    result.problem === 'unknown'
      ? t('problems.themeConfigUnknown', { names: result.names.join(', ') })
      : result.problem === 'font'
        ? t('problems.themeConfigFont', { font: result.font })
        : t('problems.themeConfigInvalid'),
});

export const givenLayer = (
  body: { theme?: unknown; config?: unknown },
  schema: typeof themeLayer | typeof serviceThemeLayer = themeLayer,
): { layer: ServiceThemeLayer } | { errors: ValidationError[] } => {
  if (body.config !== undefined) {
    const result = themeLayerFromConfig(body.config);
    return result.ok ? { layer: result.layer } : { errors: [configProblem(result)] };
  }
  const shape = layerProblems(body.theme, 'theme', schema);
  return shape.length > 0 ? { errors: shape } : { layer: schema.parse(body.theme) };
};

export const themeProblems = (theme: EffectiveTheme, path: string): ValidationError[] => {
  const refused = inputProblems(theme, path);
  const shell = isShellMainInverted(theme.shell)
    ? [{ path: `${path}.shell.mainMaxWidth`, message: t('problems.themeShellMain') }]
    : [];
  return [...(refused.length > 0 ? refused : contrastProblems(theme, path)), ...shell];
};

export const themeHash = (theme: EffectiveTheme) =>
  hasher('content')
    .update(JSON.stringify({ version: themeLibraryVersion, ...configOf(theme) }))
    .digest('hex');

export const stylesheetPath = (hash: string) => `/v1/themes/${hash}.css`;

export const buildThemeCss = async (theme: EffectiveTheme): Promise<string> => {
  const problems = inputProblems(theme, 'theme');
  if (problems.length > 0) throw new Error(`theme refused: ${JSON.stringify(problems)}`);
  return themeCss(theme);
};

interface StoredStylesheet {
  version: string;
  theme: ReturnType<typeof configOf>;
  css: string;
}

export interface ThemeStylesheets {
  css(hash: string): Promise<string | undefined>;
  ensure(theme: EffectiveTheme): Promise<string | null>;
}

const sharedStylesheets = new WeakMap<ConfigEntryStore, ThemeStylesheets>();

export const stylesheetsOf = (entries: ConfigEntryStore): ThemeStylesheets => {
  const known = sharedStylesheets.get(entries);
  if (known) return known;
  const made = themeStylesheets(entries);
  sharedStylesheets.set(entries, made);
  return made;
};

export const themeStylesheets = (
  entries: ConfigEntryStore,
  build: (theme: EffectiveTheme) => Promise<string> = buildThemeCss,
): ThemeStylesheets => {
  const writes = serialized();
  const stored = async (hash: string) =>
    (await entries.history(themeStylesheetKind, platformScope, hash)).at(-1)?.spec as
      StoredStylesheet | undefined;
  return {
    css: async (hash) => (await stored(hash))?.css,
    ensure: async (theme) => {
      if (isDefaultTheme(theme)) return null;
      const hash = themeHash(theme);
      if (await stored(hash)) return hash;
      return writes(async () => {
        if (await stored(hash)) return hash;
        const css = await build(theme);
        try {
          await appendVersion<StoredStylesheet>(entries, {
            kind: themeStylesheetKind,
            scope: platformScope,
            id: hash,
            spec: { version: themeLibraryVersion, theme: configOf(theme), css },
            deleted: false,
            by: 'platform:themes',
            reason: 'Built from the theme with the pinned Designsystemet library',
            ifVersion: 0,
          });
        } catch (error) {
          if (!(error instanceof VersionConflict)) throw error;
        }
        return hash;
      });
    },
  };
};

const latestEdition = async (
  entries: Pick<ConfigEntryStore, 'history'>,
  tenant: string,
  edition: ThemeEdition,
) => (await entries.history(organisationThemeKind, tenant, editionId(edition))).at(-1);

const layerOfEntry = (entry: { spec: unknown; deleted: boolean } | undefined) =>
  entry && !entry.deleted ? (entry.spec as ThemeLayer) : null;

const inUseOfEntry = (entry: { spec: unknown } | undefined): InUseTheme | undefined =>
  entry ? (entry.spec as InUseTheme) : undefined;

export const organisationThemeOf = async (
  entries: Pick<ConfigEntryStore, 'history'>,
  tenant: string,
  edition: ThemeEdition = 'test',
): Promise<ThemeLayer | null> => {
  const latest = await latestEdition(entries, tenant, edition);
  return edition === 'inUse' ? (inUseOfEntry(latest)?.layer ?? null) : layerOfEntry(latest);
};

const editionsDiffer = async (entries: Pick<ConfigEntryStore, 'history'>, tenant: string) => {
  const [test, inUse] = await Promise.all([
    latestEdition(entries, tenant, 'test'),
    organisationThemeOf(entries, tenant, 'inUse'),
  ]);
  return test !== undefined && JSON.stringify(layerOfEntry(test)) !== JSON.stringify(inUse);
};

export interface HostTheme {
  css: string | null;
  colorScheme: EffectiveTheme['colorScheme'];
  shell: EffectiveTheme['shell'];
  decorations?: EffectiveTheme['decorations'];
}

export const hostThemeOf = async (
  deps: { configEntries: ConfigEntryStore; stylesheets: ThemeStylesheets },
  tenant: string,
  own: ServiceThemeLayer | undefined,
  environment: string,
): Promise<HostTheme | null> => {
  const organisation = await organisationThemeOf(
    deps.configEntries,
    tenant,
    editionFor(environment),
  );
  if (!organisation && !own) return null;
  const theme = effectiveTheme(organisation, own);
  const hash = await deps.stylesheets.ensure(theme);
  return {
    css: hash ? stylesheetPath(hash) : null,
    colorScheme: theme.colorScheme,
    shell: theme.shell,
    ...(theme.decorations ? { decorations: theme.decorations } : {}),
  };
};

type Tree = Record<string, unknown>;
const isRecord = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ownThemeOf = (definition: unknown): ServiceThemeLayer | undefined => {
  const spec = isRecord(definition) && isRecord(definition.spec) ? definition.spec : undefined;
  const shown = spec && isRecord(spec.interface) ? spec.interface : undefined;
  return shown && isRecord(shown.theme) ? (shown.theme as ServiceThemeLayer) : undefined;
};

const hasLayout = (definition: unknown) => {
  const spec = isRecord(definition) && isRecord(definition.spec) ? definition.spec : undefined;
  return spec !== undefined && isRecord(spec.interface) && isRecord(spec.interface.layout);
};

const problemOf = (
  c: Context,
  status: 400 | 401 | 404 | 409 | 422,
  title: string,
  errors: ValidationError[] = [],
  type = 'about:blank',
) =>
  c.json({ type, title, status, errors }, status, { 'content-type': 'application/problem+json' });

const changed = (layer: ServiceThemeLayer) =>
  Object.keys(layer.colors ?? {}).length +
  (layer.borderRadius === undefined ? 0 : 1) +
  (layer.typography?.fontFamily === undefined ? 0 : 1) +
  (layer.colorScheme === undefined ? 0 : 1) +
  Object.keys(layer.shell ?? {}).length +
  (layer.decorations?.christmas ? 1 : 0);

export const themesModule: PlatformModuleFactory = (deps) => {
  const stylesheets = stylesheetsOf(deps.configEntries);
  const drafts = serviceDrafts(deps.configEntries, deps.definitions);
  const writes = serialized();

  const serviceThemeProblems = async (definition: unknown) => {
    const d = definition as { kind?: unknown; metadata?: { tenant?: unknown } };
    const own = ownThemeOf(definition);
    if (d?.kind !== 'Service' || !own || typeof d.metadata?.tenant !== 'string') return [];
    const path = 'spec.interface.theme';
    const shape = layerProblems(own, path, serviceThemeLayer);
    if (shape.length > 0) return shape;
    const theme = effectiveTheme(
      await organisationThemeOf(deps.configEntries, d.metadata.tenant),
      own,
    );
    const problems = themeProblems(theme, path);
    if (problems.length === 0) await stylesheets.ensure(theme);
    return problems;
  };

  const view = async (
    layer: ServiceThemeLayer | null,
    below: (ServiceThemeLayer | null)[] = [],
  ) => {
    const theme = effectiveTheme(...below, layer);
    const hash = await stylesheets.ensure(theme);
    return { own: layer, theme, css: hash ? stylesheetPath(hash) : null };
  };

  return {
    id: 'themes',
    handlers: routeOnlyActions([
      themeSetAction,
      themeRemoveAction,
      themePromoteAction,
      themeRollbackAction,
    ]),
    checkPublish: serviceThemeProblems,
    mount: (app, mounted) => {
      const studio = requireFlag(mounted, 'blockStudio');

      app.get('/v1/themes/:file', async (c) => {
        const file = c.req.param('file') ?? '';
        const hash = /^([0-9a-f]{64})\.css$/.exec(file)?.[1];
        const css = hash ? await stylesheets.css(hash) : undefined;
        if (!css)
          return c.json({ type: 'about:blank', title: 'Not found', status: 404 }, 404, {
            'content-type': 'application/problem+json',
            'cache-control': 'no-store',
          });
        return c.body(css, 200, {
          'content-type': 'text/css; charset=utf-8',
          'cache-control': 'public, max-age=31536000, immutable',
        });
      });

      const enter = async (c: Context, right?: 'manage-services') => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return { response: problemOf(c, 401, 'Unauthorized') };
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant, right);
        return 'response' in entered ? entered : { tenant, principal: entered.principal };
      };

      app.get('/tenants/:tenant/themes', studio, async (c) => {
        const entered = await enter(c);
        if ('response' in entered) return entered.response;
        const { tenant } = entered;
        const organisation = await organisationThemeOf(deps.configEntries, tenant);
        const organisationVersion = (
          await deps.configEntries.history(organisationThemeKind, tenant, organisationThemeId)
        ).at(-1)?.version;
        const services = [];
        for (const summary of await deps.definitions.list(tenant)) {
          if (summary.kind !== 'Service') continue;
          const found = await deps.definitions.get('Service', tenant, summary.id);
          if (!found || !hasLayout(found.definition)) continue;
          const draft = (await drafts.draftOf(tenant, summary.id))?.spec.definition;
          const given = ownThemeOf(draft ?? found.definition);
          const own =
            given && layerProblems(given, 'theme', serviceThemeLayer).length === 0 ? given : null;
          const name = (found.definition as { metadata?: { name?: string } }).metadata?.name;
          services.push({
            id: `service/${summary.id}`,
            layer: 'service' as const,
            service: summary.id,
            name: name ?? summary.id,
            version: found.version,
            draft: draft !== undefined,
            changed: own ? changed(own) : 0,
            ...(await view(own, [organisation])),
          });
        }
        return c.json({
          data: [
            {
              id: 'digdir',
              layer: 'default' as const,
              name: 'Digdir',
              own: null,
              theme: digdirTheme,
              css: null,
              changed: 0,
            },
            {
              id: 'organisation',
              layer: 'organisation' as const,
              name: tenant,
              ...(organisationVersion === undefined ? {} : { version: organisationVersion }),
              pending: await editionsDiffer(deps.configEntries, tenant),
              changed: organisation ? changed(organisation) : 0,
              ...(await view(organisation)),
            },
            ...services,
          ],
        });
      });

      const organisationView = async (tenant: string) => {
        const history = await deps.configEntries.history(
          organisationThemeKind,
          tenant,
          organisationThemeId,
        );
        const latest = history.at(-1);
        const own = layerOfEntry(latest);
        const shown = await view(own);
        const inUse = inUseOfEntry(await latestEdition(deps.configEntries, tenant, 'inUse'));
        return {
          ...shown,
          version: latest?.version ?? 0,
          inUseVersion: inUse?.from ?? 0,
          pending: await editionsDiffer(deps.configEntries, tenant),
          pairs: contrastPairs(shown.theme),
          versions: history.map((e) => ({
            version: e.version,
            by: e.by,
            at: e.at,
            reason: e.reason,
            removed: e.deleted,
            inUse: e.version === inUse?.from,
          })),
        };
      };

      app.get('/tenants/:tenant/themes/organisation', studio, async (c) => {
        const entered = await enter(c);
        if ('response' in entered) return entered.response;
        return c.json(await organisationView(entered.tenant));
      });

      app.post('/tenants/:tenant/themes/check', studio, async (c) => {
        const entered = await enter(c, 'manage-services');
        if ('response' in entered) return entered.response;
        const body = (await c.req.json().catch(() => undefined)) as
          { theme?: unknown; config?: unknown; layer?: unknown } | undefined;
        const layer = body?.layer === 'service' ? 'service' : 'organisation';
        const given = givenLayer(
          { theme: body?.theme ?? {}, config: body?.config },
          layer === 'service' ? serviceThemeLayer : themeLayer,
        );
        if ('errors' in given)
          return problemOf(c, 422, t('problems.themeInvalidTitle'), given.errors, themeInvalidType);
        const own = given.layer;
        const below =
          layer === 'service'
            ? [await organisationThemeOf(deps.configEntries, entered.tenant)]
            : [];
        const theme = effectiveTheme(...below, own);
        const problems = themeProblems(theme, 'theme');
        return c.json({
          valid: problems.length === 0,
          errors: problems,
          layer: own,
          theme,
          pairs: contrastPairs(theme),
        });
      });

      const write = async (c: Context, remove: boolean) => {
        const entered = await enter(c, 'manage-services');
        if ('response' in entered) return entered.response;
        const { tenant, principal } = entered;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problemOf(c, 400, 'Invalid request', [
            { path: 'change-reason', message: reasonTooShort },
          ]);
        const body = remove
          ? {}
          : ((await c.req.json().catch(() => undefined)) as
              { theme?: unknown; config?: unknown; ifVersion?: unknown } | undefined);
        if (
          body?.ifVersion !== undefined &&
          !(typeof body.ifVersion === 'number' && Number.isInteger(body.ifVersion))
        )
          return problemOf(c, 400, 'Invalid request', [
            { path: 'ifVersion', message: t('problems.themeVersionNumber') },
          ]);
        let own: ThemeLayer | null = null;
        if (!remove) {
          const given = givenLayer({ theme: body?.theme, config: body?.config });
          if ('errors' in given)
            return problemOf(
              c,
              422,
              t('problems.themeInvalidTitle'),
              given.errors,
              themeInvalidType,
            );
          own = given.layer;
          const problems = themeProblems(effectiveTheme(own), 'theme');
          if (problems.length > 0)
            return problems.some((p) => p.message.startsWith(contrastPrefix))
              ? problemOf(c, 422, t('problems.themeContrastTitle'), problems, themeContrastType)
              : problemOf(c, 422, t('problems.themeInvalidTitle'), problems, themeInvalidType);
          await stylesheets.ensure(effectiveTheme(own));
        }
        const ifVersion = typeof body?.ifVersion === 'number' ? body.ifVersion : undefined;
        return writes(async () => {
          try {
            const done = await mounted.admin.within(
              principal,
              remove ? themeRemoveAction : themeSetAction,
              { tenant, reason },
              async () => {
                const saved = await appendVersion<ThemeLayer | null>(deps.configEntries, {
                  kind: organisationThemeKind,
                  scope: tenant,
                  id: organisationThemeId,
                  spec: own,
                  deleted: remove,
                  by: actorOf(principal.actor ?? principal),
                  reason,
                  ...(ifVersion === undefined ? {} : { ifVersion }),
                });
                return {
                  value: saved.version,
                  target: `theme:${organisationThemeId}`,
                  audit: { version: saved.version },
                };
              },
            );
            c.header('genai-task', done.task);
            return c.json(await organisationView(tenant));
          } catch (error) {
            if (error instanceof VersionConflict)
              return problemOf(c, 409, t('problems.themeConflictTitle'));
            if (error instanceof AdminRefused) {
              c.header('genai-task', error.task);
              return refusedBy(c, error);
            }
            throw error;
          }
        });
      };

      app.put('/tenants/:tenant/themes/organisation', studio, (c) => write(c, false));
      app.delete('/tenants/:tenant/themes/organisation', studio, (c) => write(c, true));

      const takeIntoUse = async (
        c: Context,
        action: typeof themePromoteAction | typeof themeRollbackAction,
      ) => {
        const entered = await enter(c, 'manage-services');
        if ('response' in entered) return entered.response;
        const { tenant, principal } = entered;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problemOf(c, 400, 'Invalid request', [
            { path: 'change-reason', message: reasonTooShort },
          ]);
        const body = (await c.req.json().catch(() => undefined)) as
          { ifVersion?: unknown; version?: unknown } | undefined;
        const wanted = action === themeRollbackAction ? body?.version : body?.ifVersion;
        if (
          (action === themeRollbackAction || wanted !== undefined) &&
          !(typeof wanted === 'number' && Number.isInteger(wanted))
        )
          return problemOf(c, 400, 'Invalid request', [
            {
              path: action === themeRollbackAction ? 'version' : 'ifVersion',
              message: t('problems.themeVersionNumber'),
            },
          ]);
        return writes(async () => {
          const history = await deps.configEntries.history(
            organisationThemeKind,
            tenant,
            organisationThemeId,
          );
          const latest = history.at(-1);
          if (
            action === themePromoteAction &&
            wanted !== undefined &&
            wanted !== (latest?.version ?? 0)
          )
            return problemOf(c, 409, t('problems.themeConflictTitle'));
          const source =
            action === themeRollbackAction ? history.find((e) => e.version === wanted) : latest;
          if (!source)
            return action === themeRollbackAction
              ? problemOf(c, 404, t('problems.themeVersionMissing'))
              : c.json(await organisationView(tenant));
          const inUse = inUseOfEntry(await latestEdition(deps.configEntries, tenant, 'inUse'));
          if (inUse?.from === source.version) return c.json(await organisationView(tenant));
          try {
            const done = await mounted.admin.within(
              principal,
              action,
              { tenant, reason },
              async () => {
                const saved = await appendVersion<InUseTheme>(deps.configEntries, {
                  kind: organisationThemeKind,
                  scope: tenant,
                  id: organisationInUseThemeId,
                  spec: { layer: layerOfEntry(source), from: source.version },
                  deleted: false,
                  by: actorOf(principal.actor ?? principal),
                  reason,
                });
                return {
                  value: saved.version,
                  target: `theme:${organisationInUseThemeId}`,
                  audit: { version: saved.version, from: source.version },
                };
              },
            );
            c.header('genai-task', done.task);
            return c.json(await organisationView(tenant));
          } catch (error) {
            if (error instanceof AdminRefused) {
              c.header('genai-task', error.task);
              return refusedBy(c, error);
            }
            throw error;
          }
        });
      };

      app.post('/tenants/:tenant/themes/organisation/promote', studio, (c) =>
        takeIntoUse(c, themePromoteAction),
      );
      app.post('/tenants/:tenant/themes/organisation/rollback', studio, (c) =>
        takeIntoUse(c, themeRollbackAction),
      );

      documentThemeRoutes(app);
    },
  };
};

export const themeChecks = (configEntries: ConfigEntryStore) => {
  const stylesheets = stylesheetsOf(configEntries);
  return {
    stylesheets,
    hostTheme: (tenant: string, own: ServiceThemeLayer | undefined, environment: string) =>
      hostThemeOf({ configEntries, stylesheets }, tenant, own, environment),
  };
};
