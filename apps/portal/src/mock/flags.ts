import { flagKeys, flags, isFlagKey, type FlagKey, type FlagState } from '@genai/contracts/flags';
import type { MockHandler } from '../mock';

export interface FlagsMockOptions {
  person?: Partial<Record<FlagKey, boolean>>;
  tenant?: Partial<Record<FlagKey, boolean>>;
}

export const flagsFromSetting = (setting: string | undefined): Partial<Record<FlagKey, boolean>> =>
  Object.fromEntries(
    (setting ?? '')
      .split(',')
      .map((key) => key.trim())
      .filter(isFlagKey)
      .map((key) => [key, true]),
  );

export const flagsMock = (options: FlagsMockOptions = {}): MockHandler => {
  const known = (level: FlagsMockOptions['person']) =>
    new Map(Object.entries(level ?? {}).filter(([key]) => isFlagKey(key)) as [FlagKey, boolean][]);
  const person = known(options.person);
  const tenant = known(options.tenant);
  const stateOf = (key: FlagKey): FlagState => {
    const mine = person.get(key);
    const theirs = tenant.get(key);
    return {
      key,
      on: mine ?? theirs ?? false,
      source: mine !== undefined ? 'person' : theirs !== undefined ? 'tenant' : 'default',
      selfService: flags[key].selfService,
      person: mine ?? null,
      tenant: theirs ?? null,
    };
  };
  return (req) => {
    if (/^\/tenants\/[^/]+\/me\/flags$/.test(req.path) && req.method === 'GET')
      return req.json({ data: flagKeys.map(stateOf) });
    const change = /^\/tenants\/[^/]+\/(me\/)?flags\/([^/]+)$/.exec(req.path);
    if (!change || req.method !== 'PUT') return undefined;
    const key = decodeURIComponent(change[2] ?? '');
    if (!isFlagKey(key)) return req.notFound();
    const own = change[1] !== undefined;
    if (!own && !req.reason) return req.reasonMissing();
    const { on } = req.body<{ on: boolean | null }>();
    const level = own ? person : tenant;
    if (on === null) level.delete(key);
    else level.set(key, on);
    return req.json(stateOf(key));
  };
};
