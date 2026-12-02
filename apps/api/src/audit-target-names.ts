import { platformScope, type ConfigEntryStore } from './config-store.js';
import { demoKind, recordingKind } from './demos.js';
import { incidentKind } from './platform-status.js';

export type AuditTargetNames = (tenant: string, targets: string[]) => Promise<Map<string, string>>;

type Store = Pick<ConfigEntryStore, 'history'>;

const titleOf = async (store: Store, kind: string, id: string) => {
  const versions = await store.history(kind, platformScope, id);
  const title = versions
    .map((v) => (v.spec as { title?: unknown } | undefined)?.title)
    .findLast((t) => typeof t === 'string' && t.trim().length > 0);
  return typeof title === 'string' ? title : undefined;
};

const demoTitle = (store: Store, id: string) => titleOf(store, demoKind, id);

const namers: Record<string, (store: Store, id: string) => Promise<string | undefined>> = {
  demo: demoTitle,
  'demo-storyboard': demoTitle,
  'demo-director': demoTitle,
  'demo-recording': async (store, id) => {
    const demo = (await store.history(recordingKind, platformScope, id))
      .map((v) => (v.spec as { demo?: unknown } | undefined)?.demo)
      .findLast((d) => typeof d === 'string');
    return typeof demo === 'string' ? demoTitle(store, demo) : undefined;
  },
  incident: (store, id) => titleOf(store, incidentKind, id),
};

export const auditTargetNames =
  (store: Store, platformTenant: string): AuditTargetNames =>
  async (tenant, targets) => {
    if (tenant !== platformTenant) return new Map();
    const unique = [...new Set(targets)].flatMap((target) => {
      const found = /^([a-z-]+):(.+)$/.exec(target);
      const namer = found?.[1] ? namers[found[1]] : undefined;
      return namer && found?.[2] ? [{ target, namer, id: found[2] }] : [];
    });
    const named = await Promise.all(
      unique.map(async ({ target, namer, id }) => [target, await namer(store, id)] as const),
    );
    return new Map(named.flatMap(([target, name]) => (name ? [[target, name] as const] : [])));
  };
