import type { Principal } from '@genai/contracts';
import type { ServiceDefinition } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import {
  InMemoryResearchSpend,
  researchMonth,
  researchPerson,
  researchPersonOfTask,
  modeServiceOf,
  modeSpendKey,
  modeTurn,
  researchServiceOf,
  type ModeSource,
} from './research-turns.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };
const ola: Principal = { ...kari, subject: 'ola' };
const now = new Date('2026-12-05T10:00:00Z');

const definitionWith = (research?: Record<string, unknown>, modes?: Record<string, unknown>[]) =>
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
            main: [
              { block: 'chat', ...(research ? { research } : {}), ...(modes ? { modes } : {}) },
            ],
            secondary: [],
          },
        },
      },
    },
  }) as unknown as ServiceDefinition;

const setup = (research?: Record<string, unknown>, modes?: Record<string, unknown>[]) => {
  const spend = new InMemoryResearchSpend();
  const registered: { source: ModeSource; base: string; mode: string }[] = [];
  const run = modeTurn({
    definition: async (tenant, service, version) =>
      tenant === TENANT && service === 'ka'
        ? { definition: definitionWith(research, modes), version: version ?? 7 }
        : undefined,
    register: async (source, base, mode) => {
      registered.push({ source, base, mode });
      return `${base}.${mode}@${source.version}`;
    },
    spend,
    now: () => now,
  });
  const turn = (principal: Principal, entry: { capability: string; version?: number }) =>
    run(principal, entry, 'research');
  return { turn, run, spend, registered };
};

const summary = {
  id: 'summary',
  label: { nb: 'Sammendrag', en: 'Summary' },
  technique: 'summary@1',
  monthlyKr: 5,
};

const research = { technique: 'deep-research@1', preset: 'standard', monthlyKr: 10 };

describe('a deep research turn', () => {
  it('runs the research capability of the version the caller is on, bound to its base capability', async () => {
    const { turn, registered } = setup(research);
    expect(await turn(kari, { capability: `${TENANT}/ka/default@3`, version: 3 })).toEqual({
      capability: `${TENANT}/ka/default.research@3`,
    });
    expect(registered[0]?.base).toBe(`${TENANT}/ka/default`);
    expect(registered[0]?.mode).toBe('research');
  });

  it('is refused on a service whose chat block has no research', async () => {
    const { turn, registered } = setup();
    expect(await turn(kari, { capability: `${TENANT}/ka/default` })).toMatchObject({
      refused: 'mode_off',
    });
    expect(registered).toEqual([]);
  });

  it("is refused once the login has spent the owner's monthly cap on this service, and others still may", async () => {
    const { turn, spend } = setup(research);
    await spend.add(TENANT, 'ka', researchPerson(kari), researchMonth(now), 10_000_000);

    expect(await turn(kari, { capability: `${TENANT}/ka/default` })).toMatchObject({
      refused: 'mode_limit_reached',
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

  it('knows a run of any mode by its capability', () => {
    expect(modeServiceOf(`${TENANT}/ka/default.mode.summary@3`)).toEqual({
      tenant: TENANT,
      service: 'ka',
      mode: 'summary',
    });
    expect(modeServiceOf(`${TENANT}/ka/default.research@3`)?.mode).toBe('research');
    expect(researchServiceOf(`${TENANT}/ka/default.mode.summary@3`)).toBeUndefined();
  });
});

describe('a mode turn', () => {
  it("runs the mode's own technique, registered under its id", async () => {
    const { run, registered } = setup(research, [summary]);
    expect(await run(kari, { capability: `${TENANT}/ka/default` }, 'summary')).toEqual({
      capability: `${TENANT}/ka/default.summary@7`,
    });
    expect(registered[0]?.mode).toBe('summary');
  });

  it('a mode is refused as mode_limit_reached once that person has spent its monthly cap, and other modes are unaffected', async () => {
    const { run, spend } = setup(research, [summary]);
    await spend.add(
      TENANT,
      modeSpendKey('ka', 'summary'),
      researchPerson(kari),
      researchMonth(now),
      5_000_000,
    );

    expect(await run(kari, { capability: `${TENANT}/ka/default` }, 'summary')).toMatchObject({
      refused: 'mode_limit_reached',
    });
    expect(await run(kari, { capability: `${TENANT}/ka/default` }, 'research')).toHaveProperty(
      'capability',
    );
    expect(await run(ola, { capability: `${TENANT}/ka/default` }, 'summary')).toHaveProperty(
      'capability',
    );
  });

  it('research spend recorded before the change still counts against the research mode', async () => {
    const { run, spend } = setup(undefined, [{ ...summary, id: 'research', monthlyKr: 10 }]);
    await spend.add(TENANT, 'ka', researchPerson(kari), researchMonth(now), 10_000_000);
    expect(await run(kari, { capability: `${TENANT}/ka/default` }, 'research')).toMatchObject({
      refused: 'mode_limit_reached',
    });
  });

  it('a mode the service does not offer is refused', async () => {
    const { run, registered } = setup(research, [summary]);
    expect(await run(kari, { capability: `${TENANT}/ka/default` }, 'translate')).toMatchObject({
      refused: 'mode_off',
    });
    expect(registered).toEqual([]);
  });
});
