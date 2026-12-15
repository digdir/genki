import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Principal } from '@genai/contracts';
import { digdirTheme, effectiveTheme, type EffectiveTheme } from '@genai/definitions';
import { describe, expect, it, vi } from 'vitest';
import apiPackage from '../package.json' with { type: 'json' };
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import { bootPlatform, digdir, files, other, testService } from './testkit.js';
import {
  buildThemeCss,
  contrastPairs,
  hostThemeOf,
  organisationThemeId,
  organisationThemeKind,
  organisationThemeOf,
  themeHash,
  themeLibraryVersion,
  themeProblems,
  themeStylesheetKind,
  themeStylesheets,
  stylesheetsOf,
} from './themes.js';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['read', 'use-services'] }],
  },
};

const reason = 'Virksomheten får egne farger';
const green = { colors: { accent: '#1A6B3F', neutral: '#1E2B3C' }, borderRadius: 8 };

const themed = (theme: unknown, id = 'klarsprak') => {
  const d = testService(id);
  return {
    ...d,
    spec: {
      ...d.spec,
      interface: {
        layout: { version: 1, zones: { primary: [], main: [{ block: 'chat' }], secondary: [] } },
        theme,
      },
    },
  };
};

const boot = () => bootPlatform({ people, envFlags: ['blockStudio'] });

const hostDeps = (configEntries: InMemoryConfigEntryStore) => ({
  configEntries,
  stylesheets: themeStylesheets(configEntries, async () => ':root{}'),
});

const errorsOf = async (res: Response) =>
  ((await res.json()) as { errors: { path: string; message: string }[] }).errors;

describe('service themes in a definition', () => {
  it('accepts a theme pasted from the theme builder as it is', async () => {
    const { send } = await boot();
    const pasted = {
      colors: {
        accent: '#0062BA',
        neutral: '#1E2B3C',
        brand1: '#F45F63',
        brand2: '#E5AA20',
        brand3: '#1E98F5',
      },
      borderRadius: 4,
      typography: { fontFamily: 'Inter' },
    };
    const res = await send('/definitions/validate', 'kari', {
      body: { definition: themed(pasted), files },
    });
    expect(res.status).toBe(200);
  });

  it.each([
    ['a colour name outside the five', { colors: { primary: '#0062BA' } }],
    ['a font family outside the allowlist', { typography: { fontFamily: 'Comic Sans' } }],
    ['overrides', { overrides: { colors: {} } }],
    ['a colour that is not #rrggbb', { colors: { accent: 'red' } }],
    ['a radius above 24', { borderRadius: 25 }],
    ['a side panel wider than 480', { shell: { primaryWidth: 481 } }],
  ])('refuses %s', async (_, theme) => {
    const { send } = await boot();
    const res = await send('/definitions/validate', 'kari', {
      body: { definition: themed(theme), files },
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await errorsOf(res))).toContain('spec.interface.theme');
  });

  it('refuses a reading width narrower than the main column’s floor at validation', async () => {
    const { send } = await boot();
    const res = await send('/definitions/validate', 'kari', {
      body: {
        definition: themed({ shell: { mainMinWidth: 900, mainMaxWidth: 800 } }),
        files,
      },
    });
    expect(res.status).toBe(422);
    expect((await errorsOf(res)).map((e) => e.path)).toContain(
      'spec.interface.theme.shell.mainMaxWidth',
    );
  });

  it('keeps the stylesheet of a theme whose shell sizes alone differ', () => {
    expect(themeHash(effectiveTheme(green, { shell: { primaryWidth: 300 } }))).toBe(
      themeHash(effectiveTheme(green)),
    );
  });

  it('refuses a colour below 3:1 against the surface with the pair, at validation and publish', async () => {
    const { send } = await boot();
    const pale = themed({ colors: { accent: '#FFE680' } });
    for (const path of ['/definitions/validate', '/definitions']) {
      const res = await send(path, 'kari', { body: { definition: pale, files }, reason });
      expect(res.status).toBe(422);
      expect(await errorsOf(res)).toContainEqual({
        path: 'spec.interface.theme.colors.accent',
        message: expect.stringMatching(/^theme-contrast: .*3:1/),
      });
    }
  });

  it('builds the stylesheet when the theme is validated, so the host never waits for it', async () => {
    const { send, configEntries } = await boot();
    const res = await send('/definitions/validate', 'kari', {
      body: { definition: themed(green), files },
    });
    expect(res.status).toBe(200);
    const hash = themeHash(effectiveTheme(green));
    expect(await configEntries.history(themeStylesheetKind, platformScope, hash)).toHaveLength(1);
  });
});

describe('the organisation theme', () => {
  it('saves versions with who, when and why, and goes back to Digdir’s default on removal', async () => {
    const { send } = await boot();
    const saved = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    expect(saved.status).toBe(200);
    expect(saved.headers.get('genai-task')).toBeTruthy();
    const removed = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'DELETE',
      reason: 'Tilbake til Digdirs standard',
    });
    const view = (await removed.json()) as {
      own: unknown;
      css: string | null;
      versions: { version: number; reason: string; removed: boolean }[];
    };
    expect(view.own).toBeNull();
    expect(view.css).toBeNull();
    expect(view.versions).toMatchObject([
      { version: 1, reason, removed: false },
      { version: 2, reason: 'Tilbake til Digdirs standard', removed: true },
    ]);
  });

  it('refuses a save without a reason, without manage-services, or from another organisation', async () => {
    const { send } = await boot();
    const put = (as: string, why?: string) =>
      send(`/tenants/${digdir}/themes/organisation`, as, {
        method: 'PUT',
        body: { theme: green },
        ...(why ? { reason: why } : {}),
      });
    expect((await put('kari')).status).toBe(400);
    expect((await put('erik', reason)).status).toBe(403);
    expect((await put('ola', reason)).status).toBe(404);
    expect((await send(`/tenants/${digdir}/themes/organisation`, 'ola')).status).toBe(404);
  });

  it('refuses a theme below the contrast minimum with theme-contrast and the pair', async () => {
    const { send } = await boot();
    const res = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: { colors: { neutral: '#F2F2F2' } } },
      reason,
    });
    expect(res.status).toBe(422);
    const problem = (await res.json()) as {
      type: string;
      title: string;
      errors: { path: string }[];
    };
    expect(problem.type).toBe('urn:genai:problem:theme-contrast');
    expect(problem.title).toMatch(/kontrast|contrast/);
    expect(problem.errors.map((e) => e.path)).toContain('theme.colors.neutral');
  });

  it('refuses a layer of the wrong shape with theme-invalid and its own title', async () => {
    const { send } = await boot();
    const res = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: { borderRadius: 99 } },
      reason,
    });
    expect(res.status).toBe(422);
    const problem = (await res.json()) as { type: string; title: string };
    expect(problem.type).toBe('urn:genai:problem:theme-invalid');
    expect(problem.title).toMatch(/ugyldig|invalid/);
  });

  it('takes Christmas decorations only on a service’s own layer, never the organisation’s', async () => {
    const { send } = await boot();
    const decorations = { christmas: true, until: '2027-01-06' };
    const organisation = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: { decorations } },
      reason,
    });
    expect(organisation.status).toBe(422);
    const check = await send(`/tenants/${digdir}/themes/check`, 'kari', {
      body: { theme: { decorations }, layer: 'service' },
    });
    expect(
      ((await check.json()) as { theme: { decorations?: unknown } }).theme.decorations,
    ).toEqual(decorations);
  });

  it('saves to the Testutgave, which «Ta i bruk» puts I bruk for hosts in prod', async () => {
    const { send, configEntries } = await boot();
    const saved = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    expect(await saved.json()).toMatchObject({ version: 1, inUseVersion: 0, pending: true });
    const host = (environment: string) =>
      hostThemeOf(hostDeps(configEntries), digdir, undefined, environment);
    expect((await host('test'))?.css).toBe(`/v1/themes/${themeHash(effectiveTheme(green))}.css`);
    expect(await host('prod')).toBeNull();

    const promoted = await send(`/tenants/${digdir}/themes/organisation/promote`, 'kari', {
      method: 'POST',
      body: { ifVersion: 1 },
      reason: 'Virksomhetens farger tas i bruk',
    });
    expect(promoted.status).toBe(200);
    expect(promoted.headers.get('genai-task')).toBeTruthy();
    expect(await promoted.json()).toMatchObject({ version: 1, inUseVersion: 1, pending: false });
    expect((await host('prod'))?.css).toBe((await host('test'))?.css);
  });

  it('takes a removal into use like any other save, and leaves prod alone until then', async () => {
    const { send, configEntries } = await boot();
    const write = (method: string, path = '') =>
      send(`/tenants/${digdir}/themes/organisation${path}`, 'kari', {
        method,
        ...(method === 'PUT' ? { body: { theme: green } } : {}),
        reason,
      });
    await write('PUT');
    await write('POST', '/promote');
    await write('DELETE');
    const host = (environment: string) =>
      hostThemeOf(hostDeps(configEntries), digdir, undefined, environment);
    expect(await host('test')).toBeNull();
    expect(await host('prod')).not.toBeNull();
    await write('POST', '/promote');
    expect(await host('prod')).toBeNull();
  });

  it('refuses to take a theme into use without a reason, without manage-services, or over a newer save', async () => {
    const { send } = await boot();
    await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    const promote = (who: string, body: object, why?: string) =>
      send(`/tenants/${digdir}/themes/organisation/promote`, who, {
        method: 'POST',
        body,
        ...(why === undefined ? {} : { reason: why }),
      });
    expect((await promote('kari', {})).status).toBe(400);
    expect((await promote('erik', {}, reason)).status).toBe(403);
    expect((await promote('kari', { ifVersion: 0 }, reason)).status).toBe(409);
  });

  it('goes back to any earlier version with «Gå tilbake», on the edition I bruk only', async () => {
    const { send, configEntries } = await boot();
    const act = (path: string, body: object) =>
      send(`/tenants/${digdir}/themes/organisation${path}`, 'kari', {
        method: path === '' ? 'PUT' : 'POST',
        body,
        reason,
      });
    const second = { colors: { accent: '#7A2E8E', neutral: '#1E2B3C' } };
    await act('', { theme: green });
    await act('/promote', {});
    await act('', { theme: second });
    await act('/promote', {});
    const back = await act('/rollback', { version: 1 });
    expect(back.status).toBe(200);
    expect(back.headers.get('genai-task')).toBeTruthy();
    const shown = (await back.json()) as {
      version: number;
      inUseVersion: number;
      pending: boolean;
      versions: { version: number; inUse: boolean }[];
    };
    expect(shown).toMatchObject({ version: 2, inUseVersion: 1, pending: true });
    expect(shown.versions.filter((v) => v.inUse).map((v) => v.version)).toEqual([1]);
    expect(await organisationThemeOf(configEntries, digdir, 'inUse')).toEqual(green);
    expect(await organisationThemeOf(configEntries, digdir, 'test')).toEqual(second);
  });

  it('refuses «Gå tilbake» without a whole version number, or to a version the theme never had', async () => {
    const { send } = await boot();
    await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    const back = (body: object) =>
      send(`/tenants/${digdir}/themes/organisation/rollback`, 'kari', {
        method: 'POST',
        body,
        reason,
      });
    expect((await back({})).status).toBe(400);
    expect((await back({ version: 1.5 })).status).toBe(400);
    expect((await back({ version: 7 })).status).toBe(404);
  });

  it('takes a pasted theme-builder config as the layer, its main and support colours flattened', async () => {
    const { send } = await boot();
    const config = {
      outDir: './design-tokens',
      themes: {
        etaten: {
          colors: {
            main: { accent: '#1A6B3F' },
            neutral: '#1E2B3C',
            support: { brand1: '#7A2E8E' },
          },
          borderRadius: 8,
          typography: { fontFamily: 'Inter' },
        },
      },
    };
    const res = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { config },
      reason,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { own: unknown }).own).toEqual({
      colors: { accent: '#1A6B3F', neutral: '#1E2B3C', brand1: '#7A2E8E' },
      borderRadius: 8,
      typography: { fontFamily: 'Inter' },
    });
  });

  it.each([
    ['a colour name outside the five', { colors: { main: { primary: '#0062BA' } } }, 'primary'],
    ['a font outside the allowlist', { typography: { fontFamily: 'Arial' } }, 'Arial'],
    ['something that is not a theme', [1, 2], 'Designsystemet'],
  ])('refuses a pasted config with %s, and says why', async (_, config, said) => {
    const { send } = await boot();
    const res = await send(`/tenants/${digdir}/themes/check`, 'kari', {
      method: 'POST',
      body: { config },
    });
    expect(res.status).toBe(422);
    const { errors } = (await res.json()) as { errors: { path: string; message: string }[] };
    expect(errors[0]?.path).toBe('config');
    expect(errors[0]?.message).toContain(said);
  });

  it('refuses an ifVersion that is not a whole number instead of saving without it', async () => {
    const { send } = await boot();
    const res = await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green, ifVersion: '1' },
      reason,
    });
    expect(res.status).toBe(400);
  });

  it('refuses a save over a version someone else saved first', async () => {
    const { send } = await boot();
    const put = (ifVersion: number) =>
      send(`/tenants/${digdir}/themes/organisation`, 'kari', {
        method: 'PUT',
        body: { theme: green, ifVersion },
        reason,
      });
    expect((await put(0)).status).toBe(200);
    expect((await put(0)).status).toBe(409);
  });

  it('is behind the blockStudio flag', async () => {
    const { send } = await bootPlatform({ people });
    expect((await send(`/tenants/${digdir}/themes`, 'kari')).status).toBe(404);
  });
});

describe('the theme picker', () => {
  it('lists Digdir, the organisation and each service with its own theme, with their stylesheets', async () => {
    const { send, platform } = await boot();
    await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    const own = { colors: { brand1: '#7A2E8E' } };
    expect((await platform.definitions.publish(themed(own), 'test', 'test', files)).ok).toBe(true);

    const res = await send(`/tenants/${digdir}/themes`, 'erik');
    const { data } = (await res.json()) as {
      data: { id: string; css: string | null; theme: EffectiveTheme }[];
    };
    expect(data.map((d) => d.id)).toEqual(['digdir', 'organisation', 'service/klarsprak']);
    expect((data[1] as { version?: number }).version).toBe(1);
    expect(data[0]?.css).toBeNull();
    const app = data[2];
    expect(app?.theme.colors).toMatchObject({ accent: '#1A6B3F', brand1: '#7A2E8E' });
    expect(app?.css).toBe(`/v1/themes/${themeHash(effectiveTheme(green, own))}.css`);
    const css = await send(app?.css ?? '', 'nobody');
    expect(css.status).toBe(200);
  });

  it('lists a service with a layout and no theme of its own as inheriting the organisation’s', async () => {
    const { send, platform } = await boot();
    await send(`/tenants/${digdir}/themes/organisation`, 'kari', {
      method: 'PUT',
      body: { theme: green },
      reason,
    });
    expect((await platform.definitions.publish(themed(undefined), 'test', 'test', files)).ok).toBe(
      true,
    );
    const { data } = (await (await send(`/tenants/${digdir}/themes`, 'erik')).json()) as {
      data: { id: string; own: unknown; changed: number; css: string | null }[];
    };
    const app = data.find((d) => d.id === 'service/klarsprak');
    expect(app).toMatchObject({ own: null, changed: 0 });
    expect(app?.css).toBe(data.find((d) => d.id === 'organisation')?.css);
  });

  it('lists an app’s layer from its draft when it has one, so an edit shows before it is published', async () => {
    const { send, platform } = await boot();
    expect((await platform.definitions.publish(themed(undefined), 'test', 'test', files)).ok).toBe(
      true,
    );
    const own = { colors: { brand3: '#2B5B84' }, decorations: { christmas: true } };
    const saved = await send(`/tenants/${digdir}/services/klarsprak/draft`, 'kari', {
      method: 'PUT',
      body: { definition: themed(own), files, revision: 0 },
      reason,
    });
    expect(saved.status).toBe(200);
    const { data } = (await (await send(`/tenants/${digdir}/themes`, 'erik')).json()) as {
      data: { id: string; own: unknown; draft?: boolean }[];
    };
    expect(data.find((d) => d.id === 'service/klarsprak')).toMatchObject({ own, draft: true });
  });

  it('checks a layer on top of the organisation theme without saving it', async () => {
    const { send, configEntries } = await boot();
    const res = await send(`/tenants/${digdir}/themes/check`, 'kari', {
      body: { theme: { colors: { accent: '#FFE680' } }, layer: 'service' },
    });
    const check = (await res.json()) as { valid: boolean; pairs: unknown[] };
    expect(check.valid).toBe(false);
    expect(check.pairs).toHaveLength(20);
    expect(await configEntries.latest({ kind: themeStylesheetKind })).toEqual([]);
  });
});

describe('theme stylesheets', () => {
  it('serves a stylesheet by its hash as immutable text/css to anyone, and nothing else', async () => {
    const { send } = await boot();
    await send('/definitions/validate', 'kari', { body: { definition: themed(green), files } });
    const hash = themeHash(effectiveTheme(green));
    const res = await send(`/v1/themes/${hash}.css`, 'nobody');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await send(`/v1/themes/${'0'.repeat(64)}.css`, 'nobody')).status).toBe(404);
    expect((await send(`/v1/themes/${hash.toUpperCase()}.css`, 'nobody')).status).toBe(404);
    expect((await send(`/v1/themes/${hash}`, 'nobody')).status).toBe(404);
  });

  it('holds only custom properties, color-scheme and Designsystemet’s layers', async () => {
    const css = await buildThemeCss(effectiveTheme(green));
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(body).not.toMatch(/url\(|@import|@font-face|expression\(/i);
    const properties = [...body.matchAll(/(?:^|[{;\s])([a-z-]+)\s*:(?!:)/gm)]
      .map((m) => m[1] ?? '')
      .filter((p) => !p.startsWith('--'));
    expect(new Set(properties)).toEqual(new Set(['color-scheme']));
    const layers = [...body.matchAll(/@layer\s+([^{;]+)/g)].flatMap((m) =>
      (m[1] ?? '').split(',').map((l) => l.trim()),
    );
    expect(layers.every((l) => l.startsWith('ds.theme.'))).toBe(true);
  });

  it('matches what the pinned CLI builds from the same config', async () => {
    const theme = effectiveTheme({ colors: { accent: '#7A2E8E' }, borderRadius: 0 });
    const dir = mkdtempSync(join(tmpdir(), 'theme-cli-'));
    try {
      const config = join(dir, 'designsystemet.config.json');
      writeFileSync(
        config,
        JSON.stringify({
          output: [{ type: 'css', dir: 'out' }],
          themes: {
            service: {
              colors: theme.colors,
              borderRadius: theme.borderRadius,
              typography: theme.typography,
            },
          },
        }),
      );
      const require = createRequire(import.meta.url);
      const root = dirname(require.resolve('@digdir/designsystemet/package.json'));
      execFileSync(
        process.execPath,
        [join(root, 'dist/bin/designsystemet.js'), '-c', config, '--skip-check'],
        { stdio: 'ignore' },
      );
      expect(await buildThemeCss(theme)).toBe(readFileSync(join(dir, 'out/service.css'), 'utf8'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('stores the config and the stylesheet, never token JSON', async () => {
    const entries = new InMemoryConfigEntryStore();
    const hash = await themeStylesheets(entries).ensure(effectiveTheme(green));
    const [stored] = await entries.history(themeStylesheetKind, platformScope, hash ?? '');
    expect(Object.keys(stored?.spec as object).sort()).toEqual(['css', 'theme', 'version']);
  });

  it('builds a theme once however many ask for it at the same time', async () => {
    const build = vi.fn(async () => ':root{--ds-x:1}');
    const stylesheets = themeStylesheets(new InMemoryConfigEntryStore(), build);
    const theme = effectiveTheme(green);
    await Promise.all([1, 2, 3].map(() => stylesheets.ensure(theme)));
    expect(build).toHaveBeenCalledTimes(1);
  });

  it('shares one stylesheet store per config store, and never writes a stylesheet twice', async () => {
    const entries = new InMemoryConfigEntryStore();
    expect(stylesheetsOf(entries)).toBe(stylesheetsOf(entries));
    const theme = effectiveTheme(green);
    const build = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return ':root{--ds-x:1}';
    };
    await Promise.all([
      themeStylesheets(entries, build).ensure(theme),
      themeStylesheets(entries, build).ensure(theme),
    ]);
    expect(
      await entries.history(themeStylesheetKind, platformScope, themeHash(theme)),
    ).toHaveLength(1);
  });

  it('refuses to build a stylesheet for a theme outside genki’s own input', async () => {
    const injected = { ...digdirTheme, typography: { fontFamily: 'x;}body{' } };
    await expect(buildThemeCss(injected as unknown as EffectiveTheme)).rejects.toThrow(
      /theme refused/,
    );
  });

  it('logs nothing while it builds a stylesheet', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await buildThemeCss(effectiveTheme({ borderRadius: 2 }));
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('hashes with the library version genki pins exactly', () => {
    expect(apiPackage.devDependencies['@digdir/designsystemet']).toBe(themeLibraryVersion);
  });
});

describe('contrast', () => {
  it('passes Digdir’s default theme, whose brand colours are below 3:1 only as fills', () => {
    expect(themeProblems(digdirTheme, 'theme')).toEqual([]);
    expect(contrastPairs(digdirTheme).some((p) => !p.required && !p.ok)).toBe(true);
  });

  it.each([
    [
      'a colour that is not #rrggbb',
      { colors: { ...digdirTheme.colors, accent: 'nope' } },
      'colors.accent',
    ],
    ['a radius above 24', { borderRadius: 25 }, 'borderRadius'],
    ['a radius that is not whole', { borderRadius: 2.5 }, 'borderRadius'],
    [
      'a font outside the allowlist',
      { typography: { fontFamily: 'Comic Sans' } },
      'typography.fontFamily',
    ],
  ])('refuses a stored theme with %s before measuring contrast', (_, change, path) => {
    const broken = { ...digdirTheme, ...change } as EffectiveTheme;
    expect(themeProblems(broken, 'theme').map((p) => p.path)).toEqual([`theme.${path}`]);
  });
});

describe('the host theme', () => {
  it('gives no theme when neither the organisation nor the service has one', async () => {
    const entries = new InMemoryConfigEntryStore();
    const stylesheets = themeStylesheets(entries);
    expect(
      await hostThemeOf({ configEntries: entries, stylesheets }, digdir, undefined, 'prod'),
    ).toBeNull();
  });

  it('lays the service’s own theme over the organisation’s', async () => {
    const entries = new InMemoryConfigEntryStore();
    await entries.append({
      kind: organisationThemeKind,
      scope: digdir,
      id: organisationThemeId,
      version: 1,
      spec: { ...green, colorScheme: 'dark' },
      deleted: false,
      by: 'kari',
      at: '2026-11-28T10:00:00Z',
      reason,
    });
    const stylesheets = themeStylesheets(entries, async () => ':root{}');
    const own = { colors: { brand2: '#7A2E8E' }, shell: { secondaryWidth: 520 } };
    expect(await hostThemeOf({ configEntries: entries, stylesheets }, digdir, own, 'test')).toEqual(
      {
        css: `/v1/themes/${themeHash(effectiveTheme(green, own))}.css`,
        colorScheme: 'dark',
        shell: { secondaryWidth: 520 },
      },
    );
  });
});
