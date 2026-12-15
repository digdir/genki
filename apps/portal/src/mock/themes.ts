import type {
  ContrastPair,
  EffectiveTheme,
  ThemeColorName,
  ThemeEntry,
  ThemeLayer,
} from '../api/themes';
import type { MockHandler } from '../mock';

const names: readonly ThemeColorName[] = ['accent', 'neutral', 'brand1', 'brand2', 'brand3'];

const digdir: EffectiveTheme = {
  colors: {
    accent: '#0062BA',
    neutral: '#1E2B3C',
    brand1: '#F45F63',
    brand2: '#E5AA20',
    brand3: '#1E98F5',
  },
  borderRadius: 4,
  typography: { fontFamily: 'Inter' },
  colorScheme: 'auto',
  shell: {},
};

const merged = (below: EffectiveTheme, own: ThemeLayer | null): EffectiveTheme =>
  own
    ? {
        colors: Object.fromEntries(
          names.map((n) => [n, own.colors?.[n] ?? below.colors[n]]),
        ) as EffectiveTheme['colors'],
        borderRadius: own.borderRadius ?? below.borderRadius,
        typography: { fontFamily: 'Inter' },
        colorScheme: own.colorScheme ?? below.colorScheme,
        shell: { ...below.shell, ...own.shell },
        ...(own.decorations?.christmas ? { decorations: own.decorations } : {}),
      }
    : below;

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return Math.round(((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)) * 100) / 100;
};

const pairsOf = (theme: EffectiveTheme): ContrastPair[] =>
  (['light', 'dark'] as const).flatMap((scheme) => {
    const background = '#FFFFFF';
    return names.flatMap((color): ContrastPair[] => {
      const base = theme.colors[color];
      const text = ratio('#FFFFFF', base) >= ratio('#1E2B3C', base) ? '#FFFFFF' : '#1E2B3C';
      const required = color === 'accent' || color === 'neutral';
      const onBackground = ratio(base, background);
      const textOnBase = ratio(text, base);
      return [
        {
          color,
          scheme,
          pair: 'base-on-background',
          foreground: base,
          background,
          ratio: onBackground,
          minimum: 3,
          required,
          ok: onBackground >= 3,
        },
        {
          color,
          scheme,
          pair: 'text-on-base',
          foreground: text,
          background: base,
          ratio: textOnBase,
          minimum: 4.5,
          required: true,
          ok: textOnBase >= 4.5,
        },
      ];
    });
  });

const changed = (own: ThemeLayer | null) =>
  own
    ? Object.keys(own.colors ?? {}).length +
      (own.borderRadius === undefined ? 0 : 1) +
      (own.colorScheme === undefined ? 0 : 1)
    : 0;

const themeColors = ['accent', 'neutral', 'brand1', 'brand2', 'brand3'] as const;
type ThemeColor = (typeof themeColors)[number];

interface PastedTheme {
  colors?: Partial<Record<ThemeColor, string>>;
  borderRadius?: number;
  typography?: { fontFamily?: 'Inter' };
}

type PasteResult =
  | { ok: true; theme: PastedTheme }
  | { ok: false; problem: 'invalid' }
  | { ok: false; problem: 'unknown'; names: string[] }
  | { ok: false; problem: 'font'; font: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const flatColors = (colors: Record<string, unknown>) => {
  const flat: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(colors)) {
    if ((name === 'main' || name === 'support') && isObject(value)) Object.assign(flat, value);
    else flat[name] = value;
  }
  return flat;
};

const themeFromConfig = (parsed: unknown): PasteResult => {
  const themes = isObject(parsed) && isObject(parsed.themes) ? parsed.themes : undefined;
  const given = themes ? Object.values(themes)[0] : parsed;
  if (!isObject(given)) return { ok: false, problem: 'invalid' };
  const theme: PastedTheme = {};
  if (isObject(given.colors)) {
    const colors = flatColors(given.colors);
    const unknown = Object.keys(colors).filter((n) => !themeColors.includes(n as ThemeColor));
    if (unknown.length > 0) return { ok: false, problem: 'unknown', names: unknown };
    theme.colors = Object.fromEntries(
      Object.entries(colors).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  }
  if (typeof given.borderRadius === 'number') theme.borderRadius = given.borderRadius;
  const font = isObject(given.typography) ? given.typography.fontFamily : undefined;
  if (typeof font === 'string') {
    if (font !== 'Inter') return { ok: false, problem: 'font', font };
    theme.typography = { fontFamily: 'Inter' };
  }
  return { ok: true, theme };
};

const configProblem = (result: Exclude<PasteResult, { ok: true }>) =>
  result.problem === 'unknown'
    ? `Ukjent farge: ${result.names.join(', ')}. Bruk accent, neutral, brand1, brand2 og brand3.`
    : result.problem === 'font'
      ? `Skriften ${result.font} kan ikke brukes. Bruk Inter.`
      : 'Konfigurasjonen er ikke et tema fra Designsystemet.';

export const themesMock = (): MockHandler => {
  const history: { version: number; layer: ThemeLayer | null; at: string; reason: string }[] = [
    {
      version: 1,
      layer: { colors: { accent: '#1A6B3F', neutral: '#1C2A33' } },
      at: '2026-11-20T09:00:00Z',
      reason: 'Etatens farger',
    },
  ];
  let organisation = history[0]?.layer ?? null;
  let organisationVersion = 1;
  let inUseVersion = 1;
  const inUse = () => history.find((h) => h.version === inUseVersion)?.layer ?? null;
  const pending = () => JSON.stringify(inUse()) !== JSON.stringify(organisation);
  const apps: { service: string; name: string; own: ThemeLayer | null }[] = [
    {
      service: 'kunnskap',
      name: 'Kunnskapsassistenten',
      own: { colors: { ...digdir.colors }, borderRadius: 4 },
    },
    { service: 'rapport', name: 'Rapportassistenten', own: null },
  ];
  const list = (tenant: string): ThemeEntry[] => {
    const org = merged(digdir, organisation);
    return [
      {
        id: 'digdir',
        layer: 'default',
        name: 'Digdir',
        changed: 0,
        own: null,
        theme: digdir,
        css: null,
      },
      {
        id: 'organisation',
        layer: 'organisation',
        name: tenant,
        version: organisationVersion,
        pending: pending(),
        changed: changed(organisation),
        own: organisation,
        theme: org,
        css: organisation ? `/v1/themes/${'1'.repeat(64)}.css` : null,
      },
      ...apps.map((a): ThemeEntry => ({
        id: `service/${a.service}`,
        layer: 'service',
        name: a.name,
        service: a.service,
        version: 1,
        changed: changed(a.own),
        own: a.own,
        theme: merged(org, a.own),
        css: `/v1/themes/${'2'.repeat(64)}.css`,
      })),
    ];
  };
  return (req) => {
    if (/^\/v1\/themes\/(1{64}|2{64})\.css$/.test(req.path) && req.method === 'GET') {
      const theme = merged(digdir, organisation);
      const accent = theme.colors.accent;
      return new Response(
        `:root, [data-color-scheme] { --ds-color-accent-base-default: ${accent}; --ds-color-accent-base-hover: ${accent}; --ds-color-accent-base-active: ${accent}; --ds-color-accent-text-default: ${accent}; --ds-border-radius-md: ${theme.borderRadius}px; }`,
        { headers: { 'content-type': 'text/css; charset=utf-8' } },
      );
    }
    const found =
      /^\/tenants\/([^/]+)\/themes(?:\/(organisation|check|organisation\/promote|organisation\/rollback))?$/.exec(
        req.path,
      );
    if (!found) return undefined;
    const [, tenant = '', part] = found;
    if (!part && req.method === 'GET') return req.json({ data: list(tenant) });
    if (part === 'check' && req.method === 'POST') {
      const body = req.body<{ theme?: ThemeLayer; config?: unknown; layer?: string }>();
      const read = body.config === undefined ? undefined : themeFromConfig(body.config);
      if (read && !read.ok)
        return req.json(
          {
            title: 'Temaet kan ikke brukes',
            status: 422,
            errors: [{ path: 'config', message: configProblem(read) }],
          },
          422,
        );
      const layer: ThemeLayer = read?.ok ? read.theme : (body.theme ?? {});
      const below = body.layer === 'service' ? merged(digdir, organisation) : digdir;
      const theme = merged(below, layer);
      const pairs = pairsOf(theme);
      return req.json({
        valid: pairs.every((p) => !p.required || p.ok),
        errors: [],
        layer,
        theme,
        pairs,
      });
    }
    if (part === 'check' || part === undefined) return undefined;
    const shown = () => {
      const theme = merged(digdir, organisation);
      return req.json({
        own: organisation,
        theme,
        css: null,
        version: organisationVersion,
        inUseVersion,
        pending: pending(),
        pairs: pairsOf(theme),
        versions: history.map((h) => ({
          version: h.version,
          by: 'kari',
          at: h.at,
          reason: h.reason,
          removed: h.layer === null,
          inUse: h.version === inUseVersion,
        })),
      });
    };
    if (req.method === 'GET' && part === 'organisation') return shown();
    if (part === 'organisation/promote' && req.method === 'POST') {
      if (!req.reason) return req.reasonMissing();
      inUseVersion = organisationVersion;
      return shown();
    }
    if (part === 'organisation/rollback' && req.method === 'POST') {
      if (!req.reason) return req.reasonMissing();
      inUseVersion = req.body<{ version: number }>().version;
      return shown();
    }
    if (part !== 'organisation') return undefined;
    if (req.method !== 'PUT' && req.method !== 'DELETE') return undefined;
    if (!req.reason) return req.reasonMissing();
    organisation = req.method === 'PUT' ? req.body<{ theme: ThemeLayer }>().theme : null;
    organisationVersion += 1;
    history.push({
      version: organisationVersion,
      layer: organisation,
      at: '2026-11-29T09:00:00Z',
      reason: req.reason,
    });
    return shown();
  };
};
