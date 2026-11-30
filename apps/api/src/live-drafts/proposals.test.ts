import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from '../config-store.js';
import { platformSecretUses, secretUses } from '../secret-uses.js';
import { blockProposals } from './proposals.js';

const digdir = '991825827';

describe('block proposals', () => {
  it('closes a proposal once when two people close it at the same moment, with the reason given', async () => {
    const store = new InMemoryConfigEntryStore();
    const proposals = blockProposals(store);
    await proposals.create({
      tenant: digdir,
      block: 'kort',
      id: 'proposal-1',
      baseRevision: 0,
      ops: [{ op: 'remove', node: 'card-1' }],
      kind: 'claude',
      by: 'kari',
      reason: 'Foreslår et roligere kort',
    });
    const close = (by: string) =>
      proposals.close({
        tenant: digdir,
        block: 'kort',
        id: 'proposal-1',
        outcome: 'dismissed',
        by,
        reason: 'Passer ikke her nå',
      });
    expect((await Promise.all([close('kari'), close('per')])).sort()).toEqual([false, true]);
    const history = await store.history('block-proposal', digdir, 'kort/proposal-1');
    expect(history.at(-1)).toMatchObject({ deleted: true, reason: 'Passer ikke her nå' });
    expect(await proposals.open(digdir, 'kort')).toEqual([]);
  });

  it('lets a proposal expire after 24 hours, so it is neither shown nor closed', async () => {
    let clock = Date.now();
    const proposals = blockProposals(new InMemoryConfigEntryStore(), () => clock);
    await proposals.create({
      tenant: digdir,
      block: 'kort',
      id: 'proposal-1',
      baseRevision: 0,
      ops: [{ op: 'remove', node: 'card-1' }],
      kind: 'claude',
      by: 'kari',
      reason: 'Foreslår et roligere kort',
    });
    clock += 23 * 60 * 60 * 1000;
    expect(await proposals.open(digdir, 'kort')).toHaveLength(1);
    clock += 2 * 60 * 60 * 1000;
    expect(await proposals.open(digdir, 'kort')).toEqual([]);
    expect(
      await proposals.close({
        tenant: digdir,
        block: 'kort',
        id: 'proposal-1',
        outcome: 'accepted',
        by: 'per',
        reason: 'Tok forslaget fra Claude',
      }),
    ).toBe(false);
  });

  it('never lets a proposal hold a secret in use, so it cannot block removing the secret', async () => {
    const configEntries = new InMemoryConfigEntryStore();
    await blockProposals(configEntries).create({
      tenant: digdir,
      block: 'kort',
      id: 'proposal-1',
      baseRevision: 0,
      ops: [
        { op: 'set', node: 'card-1', value: 'secret://platform/gateway' },
        { op: 'set', node: 'card-2', value: `secret://tenant/${digdir}/gateway` },
      ],
      kind: 'person',
      by: 'kari',
      reason: 'Foreslår et roligere kort',
    });
    const none = { list: () => [] } as never;
    const tenantUses = secretUses({
      configEntries,
      catalog: none,
      connections: { list: async () => [] } as never,
      definitions: { list: async () => [], get: async () => undefined } as never,
    });
    const platformUses = platformSecretUses({
      configEntries,
      catalog: none,
      definitions: {
        list: async () => [],
        get: async () => undefined,
        capabilities: async () => [],
      } as never,
      platformTenant: digdir,
      platformScope: 'platform',
    });
    expect(await tenantUses(digdir, 'gateway')).toEqual([]);
    expect(await platformUses('gateway')).toEqual([]);
  });
});
