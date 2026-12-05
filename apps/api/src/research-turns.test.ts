import type { Principal } from '@genai/contracts';
import type { ServiceDefinition } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import {
  InMemoryResearchSpend,
  researchMonth,
  researchPerson,
  researchPersonOfTask,
  researchServiceOf,
  researchTurn,
  type ResearchSource,
} from './research-turns.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };
const ola: Principal = { ...kari, subject: 'ola' };
const now = new Date('2026-12-05T10:00:00Z');

const definitionWith = (research?: Record<string, unknown>) =>
  ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: TENANT, id: 'ka' },
    spec: {
      interface: {
        layout: {
          version: 1,
          zones: {
            primary: [],
            main: [{ block: 'chat', ...(research ? { research } : {}) }],
            secondary: [],
          },
        },
      },
    },
  }) as unknown as ServiceDefinition;

const setup = (research?: Record<string, unknown>) => {
  const spend = new InMemoryResearchSpend();
  const registered: { source: ResearchSource; base: string }[] = [];
  const turn = researchTurn({
    definition: async (tenant, service, version) =>
      tenant === TENANT && service === 'ka'
        ? { definition: definitionWith(research), version: version ?? 7 }
        : undefined,
    register: async (source, base) => {
      registered.push({ source, base });
      return `${base}.research@${source.version}`;
    },
    spend,
    now: () => now,
  });
  return { turn, spend, registered };
};

const research = { technique: 'deep-research@1', preset: 'standard', monthlyKr: 10 };

describe('a deep research turn', () => {
  it('runs the research capability of the version the caller is on, bound to its base capability', async () => {
    const { turn, registered } = setup(research);
    expect(await turn(kari, { capability: `${TENANT}/ka/default@3`, version: 3 })).toEqual({
      capability: `${TENANT}/ka/default.research@3`,
    });
    expect(registered[0]?.base).toBe(`${TENANT}/ka/default`);
  });

  it('is refused on a service whose chat block has no research', async () => {
    const { turn, registered } = setup();
    expect(await turn(kari, { capability: `${TENANT}/ka/default` })).toMatchObject({
      refused: 'research_off',
    });
    expect(registered).toEqual([]);
  });

  it("is refused once the login has spent the owner's monthly cap on this service, and others still may", async () => {
    const { turn, spend } = setup(research);
    await spend.add(TENANT, 'ka', researchPerson(kari), researchMonth(now), 10_000_000);

    expect(await turn(kari, { capability: `${TENANT}/ka/default` })).toMatchObject({
      refused: 'research_limit_reached',
    });
    expect(await turn(ola, { capability: `${TENANT}/ka/default` })).toHaveProperty('capability');
  });

  it('starts each month with nothing spent', async () => {
    const { turn, spend } = setup(research);
    await spend.add(TENANT, 'ka', researchPerson(kari), '2026-11-01', 50_000_000);
    expect(await turn(kari, { capability: `${TENANT}/ka/default` })).toHaveProperty('capability');
  });

  it('counts spend under the same login key from a run as from the caller', () => {
    expect(researchPersonOfTask({ kind: 'employee', id: JSON.stringify(['test', 'kari']) })).toBe(
      researchPerson(kari),
    );
    expect(researchPersonOfTask({ kind: 'employee', id: 'not json' })).toBeUndefined();
  });

  it("keys a guest's research spend as guest removal deletes it", () => {
    expect(
      researchPerson({ kind: 'guest', issuer: 'https://ansattporten.no', subject: 'person-1' }),
    ).toBe(JSON.stringify(['guest', 'https://ansattporten.no', 'person-1']));
  });

  it('knows a research run by its capability, and no other run', () => {
    expect(researchServiceOf(`${TENANT}/ka/default.research@3`)).toEqual({
      tenant: TENANT,
      service: 'ka',
    });
    expect(researchServiceOf(`${TENANT}/ka/default@3`)).toBeUndefined();
    expect(researchServiceOf(`${TENANT}/ka/default.batch`)).toBeUndefined();
  });
});
