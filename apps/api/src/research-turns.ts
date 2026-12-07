import type { Principal } from '@genai/contracts';
import {
  chatModeOf,
  modeOfCapability,
  researchModeId,
  type PromptFiles,
  type ServiceDefinition,
} from '@genai/definitions';
import { translatorFor } from './i18n/index.js';

export interface ResearchSpendStore {
  spent(tenant: string, service: string, person: string, month: string): Promise<number>;
  add(
    tenant: string,
    service: string,
    person: string,
    month: string,
    costMicroNok: number,
  ): Promise<void>;
}

export class InMemoryResearchSpend implements ResearchSpendStore {
  #spent = new Map<string, number>();

  async spent(tenant: string, service: string, person: string, month: string) {
    return this.#spent.get(JSON.stringify([tenant, service, person, month])) ?? 0;
  }

  async add(tenant: string, service: string, person: string, month: string, cost: number) {
    const key = JSON.stringify([tenant, service, person, month]);
    this.#spent.set(key, (this.#spent.get(key) ?? 0) + cost);
  }
}

export const researchMonth = (at: Date) => `${at.toISOString().slice(0, 7)}-01`;

export const researchPerson = (principal: Pick<Principal, 'kind' | 'issuer' | 'subject'>) =>
  JSON.stringify([principal.kind, principal.issuer, principal.subject]);

export const researchPersonOfTask = (ref: { kind: string; id: string }) => {
  try {
    const [issuer, subject] = JSON.parse(ref.id) as [unknown, unknown];
    return typeof issuer === 'string' && typeof subject === 'string'
      ? JSON.stringify([ref.kind, issuer, subject])
      : undefined;
  } catch {
    return undefined;
  }
};

const pinned = /@\d+$/;

export const modeSpendKey = (service: string, mode: string) =>
  mode === researchModeId ? service : `${service}/${mode}`;

export const modeServiceOf = (capability: string) => {
  const found = modeOfCapability(capability);
  if (!found) return undefined;
  const [tenant, service] = found.base.split('/');
  return tenant && service ? { tenant, service, mode: found.mode } : undefined;
};

export const researchServiceOf = (capability: string) => {
  const found = modeServiceOf(capability);
  return found?.mode === researchModeId
    ? { tenant: found.tenant, service: found.service }
    : undefined;
};

export const researchLimitReached = translatorFor('en')('adapterErrors.researchLimitReached');

export const researchOff = translatorFor('en')('adapterErrors.researchOff');

export const modeLimitReached = translatorFor('en')('adapterErrors.modeLimitReached');

export const modeOff = translatorFor('en')('adapterErrors.modeOff');

export type ModeTurn =
  { capability: string } | { refused: 'mode_off' | 'mode_limit_reached'; message: string };

export interface ModeSource {
  definition: ServiceDefinition;
  version: number;
  files?: PromptFiles;
}

export interface ModeTurnDeps {
  definition: (
    tenant: string,
    service: string,
    version: number | undefined,
  ) => Promise<ModeSource | undefined>;
  register: (found: ModeSource, base: string, mode: string) => Promise<string | undefined>;
  spend: ResearchSpendStore;
  now?: () => Date;
}

export const modeTurn =
  (deps: ModeTurnDeps) =>
  async (
    principal: Principal,
    entry: { capability: string; version?: number },
    mode: string,
  ): Promise<ModeTurn> => {
    const research = mode === researchModeId;
    const off = { refused: 'mode_off', message: research ? researchOff : modeOff } as const;
    const base = entry.capability.replace(pinned, '');
    const [tenant, service] = base.split('/');
    if (!tenant || !service) return off;
    const found = await deps.definition(tenant, service, entry.version);
    const offered = chatModeOf(found?.definition.spec.interface?.layout, mode);
    if (!found || !offered) return off;
    const month = researchMonth((deps.now ?? (() => new Date()))());
    const spent = await deps.spend.spent(
      tenant,
      modeSpendKey(service, offered.id),
      researchPerson(principal),
      month,
    );
    if (spent >= Math.round(offered.monthlyKr * 1_000_000))
      return {
        refused: 'mode_limit_reached',
        message: research ? researchLimitReached : modeLimitReached,
      };
    const capability = await deps.register(found, base, offered.id);
    return capability ? { capability } : off;
  };
