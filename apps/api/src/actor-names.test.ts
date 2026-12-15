import type { Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import {
  actorNameKind,
  actorNames,
  personNameOf,
  withNameViewer,
  withoutOperatorNames,
} from './actor-names.js';
import { appendVersion, InMemoryConfigEntryStore } from './config-store.js';

const kari: Principal = {
  kind: 'employee',
  issuer: 'https://login.example',
  subject: 'kari',
  name: 'kari.nordmann@example.no',
  email: 'kari.nordmann@example.no',
  tenant: '312521172',
};

describe('actor names', () => {
  it('a name from the token beats the sign-in name', () => {
    expect(personNameOf({ ...kari, name: 'Kari Nordmann' }, 'Someone Else')).toBe('Kari Nordmann');
  });

  it('an email standing in for the name gives way to the sign-in name', () => {
    expect(personNameOf(kari, 'Kari Nordmann')).toBe('Kari Nordmann');
  });

  it('an email is never a name, from the token or the sign-in', () => {
    expect(personNameOf(kari, 'kari.nordmann@example.no')).toBeUndefined();
    expect(personNameOf(kari, undefined)).toBeUndefined();
  });

  it('never stores an email as a name, so it cannot replace a real one', async () => {
    const names = actorNames(new InMemoryConfigEntryStore());
    await names.remember(kari, 'Kari Nordmann');
    await names.remember(kari, 'kari.nordmann@example.no');
    expect(await names.nameOf('employee:https://login.example:kari')).toBe('Kari Nordmann');
  });

  it('reads an email stored as a name before as no name', async () => {
    const store = new InMemoryConfigEntryStore();
    await appendVersion(store, {
      kind: actorNameKind,
      scope: 'platform',
      id: 'employee:https://login.example:kari',
      spec: { name: 'kari.nordmann@example.no' },
      deleted: false,
      by: 'employee:https://login.example:kari',
      reason: 'test',
    });
    expect(await actorNames(store).nameOf('employee:https://login.example:kari')).toBeUndefined();
  });

  it('asks the store again for a person without a name only after a while', async () => {
    const store = new InMemoryConfigEntryStore();
    let asked = 0;
    const history = store.history.bind(store);
    store.history = async (...args: Parameters<typeof history>) => {
      if (args[2] === 'employee:x:ola') asked += 1;
      return history(...args);
    };
    let clock = 0;
    const names = actorNames(store, () => clock);

    await names.namesOf(['employee:x:ola', 'employee:x:ola']);
    await names.nameOf('employee:x:ola');
    clock = 5 * 60 * 1000 + 1;
    await names.nameOf('employee:x:ola');

    expect(asked).toBe(2);
  });

  it("hides an operator's stored name from a viewer who is not an operator, and shows an employee's", async () => {
    const names = actorNames(new InMemoryConfigEntryStore());
    const drift: Principal = { kind: 'operator', issuer: 'test', subject: 'drift' };
    await names.remember(drift, 'Ola Drift');
    await names.remember({ ...kari, name: 'Kari Nordmann' }, 'Kari Nordmann');
    const actors = ['operator:test:drift', 'employee:https://login.example:kari'];

    const asTenant = await withNameViewer(
      async () => false,
      () => names.namesOf(actors),
    );
    const asOperator = await withNameViewer(
      async () => true,
      () => names.namesOf(actors),
    );

    expect([...asTenant.values()]).toEqual(['Kari Nordmann']);
    expect([...asOperator.values()]).toEqual(['Ola Drift', 'Kari Nordmann']);
    expect(
      await withNameViewer(
        async () => false,
        () => names.nameOf(actors[0] ?? ''),
      ),
    ).toBeUndefined();
  });

  it('names a person acting as a member by the name they signed in with as an operator, to anyone', async () => {
    const names = actorNames(new InMemoryConfigEntryStore());
    const member = 'employee:test:drift';
    expect(
      await withNameViewer(
        async () => false,
        () => names.nameOf(member),
      ),
    ).toBeUndefined();

    await names.remember({ kind: 'operator', issuer: 'test', subject: 'drift' }, 'Ola Drift');

    expect(
      await withNameViewer(
        async () => false,
        () => names.namesOf([member]),
      ),
    ).toEqual(new Map([[member, 'Ola Drift']]));
  });

  it('drops a name stored beside an operator and keeps one beside an employee', () => {
    expect(
      withoutOperatorNames({
        data: [
          { by: 'operator:test:drift', byName: 'Ola Drift', reason: 'ok' },
          { publishedBy: 'employee:test:kari', publishedByName: 'Kari Nordmann' },
          { operator: 'operator:test:drift', operatorName: 'Ola Drift' },
        ],
      }),
    ).toEqual({
      data: [
        { by: 'operator:test:drift', reason: 'ok' },
        { publishedBy: 'employee:test:kari', publishedByName: 'Kari Nordmann' },
        { operator: 'operator:test:drift' },
      ],
    });
  });
});
