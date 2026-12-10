import { lookStylesheet, type BuiltInLooks } from '@genai/contracts/block-looks';
import { hasher } from '@genai/crypto-policy/node';
import {
  appendVersion,
  platformScope,
  serialized,
  VersionConflict,
  type ConfigEntryStore,
} from './config-store.js';
import { t } from './i18n/index.js';
import { documentLookRoutes } from './openapi/looks.js';
import type { PlatformModuleFactory } from './platform-modules.js';

export const lookStylesheetKind = 'look-stylesheet';

export const lookStylesheetPath = (hash: string) => `/v1/looks/${hash}.css`;

export interface InterfaceLooks {
  css: string | null;
  blocks: BuiltInLooks;
}

interface StoredLook {
  css: string;
}

export interface LookStylesheets {
  css(hash: string): Promise<string | undefined>;
  ensure(css: string): Promise<string>;
}

const shared = new WeakMap<ConfigEntryStore, LookStylesheets>();

export const lookStylesheetsOf = (entries: ConfigEntryStore): LookStylesheets => {
  const known = shared.get(entries);
  if (known) return known;
  const writes = serialized();
  const stored = async (hash: string) =>
    (
      (await entries.history(lookStylesheetKind, platformScope, hash)).at(-1)?.spec as
        StoredLook | undefined
    )?.css;
  const made: LookStylesheets = {
    css: stored,
    ensure: async (css) => {
      const hash = hasher('content').update(css, 'utf8').digest('hex');
      if (await stored(hash)) return hash;
      return writes(async () => {
        if (await stored(hash)) return hash;
        try {
          await appendVersion<StoredLook>(entries, {
            kind: lookStylesheetKind,
            scope: platformScope,
            id: hash,
            spec: { css },
            deleted: false,
            by: 'platform:looks',
            reason: 'Built from the look editions a service pins',
            ifVersion: 0,
          });
        } catch (error) {
          if (!(error instanceof VersionConflict)) throw error;
        }
        return hash;
      });
    },
  };
  shared.set(entries, made);
  return made;
};

export const interfaceLooksOf = async (
  stylesheets: LookStylesheets,
  blocks: BuiltInLooks,
): Promise<InterfaceLooks | null> => {
  if (Object.keys(blocks).length === 0) return null;
  const css = lookStylesheet(blocks);
  return { css: css ? lookStylesheetPath(await stylesheets.ensure(css)) : null, blocks };
};

export const lookStylesheetsModule: PlatformModuleFactory = (deps) => {
  const stylesheets = lookStylesheetsOf(deps.configEntries);
  return {
    id: 'look-stylesheets',
    mount: (app) => {
      documentLookRoutes(app);
      app.get('/v1/looks/:file', async (c) => {
        const hash = /^([0-9a-f]{64})\.css$/.exec(c.req.param('file') ?? '')?.[1];
        const css = hash ? await stylesheets.css(hash) : undefined;
        if (!css)
          return c.json({ type: 'about:blank', title: t('problems.status404'), status: 404 }, 404, {
            'content-type': 'application/problem+json',
            'cache-control': 'no-store',
          });
        return c.body(css, 200, {
          'content-type': 'text/css; charset=utf-8',
          'cache-control': 'public, max-age=31536000, immutable',
        });
      });
    },
  };
};
