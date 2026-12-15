import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import type { AuditEntry } from './admin.js';
import { appendVersion, InMemoryConfigEntryStore } from './config-store.js';
import {
  costCapReached,
  costCapRefusedAction,
  serviceCostCapKind,
  serviceCostCapQuota,
} from './service-cost-cap.js';

const tenant = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant };
const start = {
  tenant,
  capability: `${tenant}/klarsprak/default`,
  principal: kari,
  run: true,
  task: 'task-1',
};

const capped = async (krPerMonth: number | null, spentKr: number) => {
  const entries = new InMemoryConfigEntryStore();
  await appendVersion(entries, {
    kind: serviceCostCapKind,
    scope: tenant,
    id: 'klarsprak',
    spec: { krPerMonth },
    deleted: false,
    by: 'kari',
    reason: 'Holder kostnaden nede',
  });
  const audits: AuditEntry[] = [];
  const logged: string[] = [];
  const asked: string[] = [];
  const check = serviceCostCapQuota(undefined, {
    entries,
    spentMicroNok: async (_tenant, _service, since) => {
      asked.push(since);
      return spentKr * 1_000_000;
    },
    audit: async (entry) => {
      audits.push(entry);
    },
    logger: (message) => logged.push(message),
    now: () => new Date('2026-12-06T10:00:00Z'),
  });
  return { check, audits, logged, asked, entries };
};

describe('the cost cap of a service', () => {
  it('refuses a run once the service has spent its cap this month, with the cap in the audit entry and not in the error', async () => {
    const { check, audits, asked } = await capped(100, 100);

    expect(await check(start)).toBe(costCapReached);
    expect(asked).toEqual(['2026-12-01T00:00:00.000Z']);
    expect(audits).toEqual([
      {
        task: 'task-1',
        tenant,
        action: costCapRefusedAction,
        actor: expect.any(String) as unknown,
        at: '2026-12-06T10:00:00.000Z',
        outcome: 'rejected',
        target: `service:${tenant}/klarsprak`,
        reason: 'spent 100.00 kr of the cap of 100 kr since 2026-12-01',
      },
    ]);
  });

  it('lets a run start while the service has spent less than its cap', async () => {
    const { check, audits } = await capped(100, 99.99);

    expect(await check(start)).toBeUndefined();
    expect(audits).toEqual([]);
  });

  it('lets a run of a service without a cap start, whatever it has spent', async () => {
    const { check } = await capped(null, 1_000_000);

    expect(await check(start)).toBeUndefined();
    expect(await check({ ...start, capability: `${tenant}/annen/default` })).toBeUndefined();
  });

  it('does not stop a model call inside a run that already started', async () => {
    const { check } = await capped(100, 500);

    expect(
      await check({ tenant, capability: start.capability, model: 'fake/gpt' }),
    ).toBeUndefined();
  });

  it('logs a refusal whose audit entry cannot be written, and still refuses', async () => {
    const { entries, logged } = await capped(100, 100);
    const check = serviceCostCapQuota(undefined, {
      entries,
      spentMicroNok: async () => 100_000_000,
      audit: async () => {
        throw new Error('audit store down');
      },
      logger: (message) => logged.push(message),
    });

    expect(await check(start)).toBe(costCapReached);
    expect(logged).toEqual(['cost cap refusal audit not written']);
  });

  it('reads the spend again once a run of the organisation has ended', async () => {
    const { entries } = await capped(100, 0);
    let spent = 0;
    const check = serviceCostCapQuota(undefined, {
      entries,
      spentMicroNok: async () => spent,
      now: () => new Date('2026-12-06T10:00:00Z'),
    });
    expect(await check(start)).toBeUndefined();
    spent = 100_000_000;

    expect(await check(start)).toBeUndefined();
    check.forget(tenant);
    expect(await check(start)).toBe(costCapReached);
  });

  it('gives the platform quota its say once the cap lets a run start', async () => {
    const { entries } = await capped(100, 0);
    const check = serviceCostCapQuota(async () => 'quota used', {
      entries,
      spentMicroNok: async () => 0,
    });

    expect(await check(start)).toBe('quota used');
  });

  it('refuses at the cap before the inner quota counts the run, so a guest keeps the question and the slot', async () => {
    const { entries } = await capped(100, 100);
    let asked = 0;
    const check = serviceCostCapQuota(
      async () => {
        asked += 1;
        return undefined;
      },
      { entries, spentMicroNok: async () => 100_000_000 },
    );

    expect(await check(start)).toBe(costCapReached);
    expect(asked).toBe(0);
  });

  it('writes the organisation, not the person, of a caller from another organisation into the refusal audit', async () => {
    const { check, audits } = await capped(100, 100);

    await check({ ...start, principal: { ...kari, tenant: '123456789' } });

    expect(audits[0]?.actor).toBe('organisation:123456789');
  });
});
