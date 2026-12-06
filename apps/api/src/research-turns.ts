import type { Principal } from '@genai/contracts';
import {
  chatResearchOf,
  researchSuffix,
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

export const researchServiceOf = (capability: string) => {
  const base = capability.replace(pinned, '');
  if (!base.endsWith(researchSuffix)) return undefined;
  const [tenant, service] = base.split('/');
  return tenant && service ? { tenant, service } : undefined;
};

export const researchLimitReached = translatorFor('en')('adapterErrors.researchLimitReached');

export const researchOff = translatorFor('en')('adapterErrors.researchOff');

export type ResearchTurn =
  { capability: string } | { refused: 'research_off' | 'research_limit_reached'; message: string };

export interface ResearchSource {
  definition: ServiceDefinition;
  version: number;
  files?: PromptFiles;
}

export interface ResearchTurnDeps {
  definition: (
    tenant: string,
    service: string,
    version: number | undefined,
  ) => Promise<ResearchSource | undefined>;
  register: (found: ResearchSource, base: string) => Promise<string | undefined>;
  spend: ResearchSpendStore;
  now?: () => Date;
}

export const researchTurn =
  (deps: ResearchTurnDeps) =>
  async (
    principal: Principal,
    entry: { capability: string; version?: number },
  ): Promise<ResearchTurn> => {
    const off = { refused: 'research_off', message: researchOff } as const;
    const base = entry.capability.replace(pinned, '');
    const [tenant, service] = base.split('/');
    if (!tenant || !service) return off;
    const found = await deps.definition(tenant, service, entry.version);
    const research = chatResearchOf(found?.definition.spec.interface?.layout);
    if (!found || !research) return off;
    const month = researchMonth((deps.now ?? (() => new Date()))());
    const spent = await deps.spend.spent(tenant, service, researchPerson(principal), month);
    if (spent >= Math.round(research.monthlyKr * 1_000_000))
      return { refused: 'research_limit_reached', message: researchLimitReached };
    const capability = await deps.register(found, base);
    return capability ? { capability } : off;
  };
