import { describe, expect, it } from 'vitest';
import { translator } from './i18n';
import { labelOf, targetTextOf } from './screens/Audit';
import type { AuditEntry } from './types';

const apiSources = import.meta.glob<string>(
  ['../../api/src/**/*.ts', '!../../api/src/**/*.test.ts'],
  { query: '?raw', import: 'default', eager: true },
);

const apiActions = [
  ...new Set(
    Object.values(apiSources).flatMap((source) =>
      [...source.matchAll(/'(platform\.[a-z0-9.-]+)'/g)].map((m) => m[1] ?? ''),
    ),
  ),
].sort();

const entry = (action: string, target = ''): AuditEntry => ({
  task: 't1',
  tenant: '991825827',
  action,
  actor: 'operator',
  at: '2026-11-05T10:00:00Z',
  outcome: 'applied',
  target,
  reason: 'test',
});

const operationActions = [
  ['platform.operations.descriptor-upload', 'operation:sak-status'],
  ['platform.operations.descriptor-status', 'operation:sak-status'],
  ['platform.operations.descriptor-withdraw', 'operation:sak-status'],
  ['platform.operations.descriptor-fixture', 'operation:sak-status'],
  ['platform.operations.try', 'operation:sak-status'],
  ['platform.operations.maturity', 'operation-kind:lookup'],
  ['platform.operations.processor-record', 'model-endpoint:azure/processor-record'],
  ['platform.models.classify', 'model:azure/gpt'],
  ['platform.catalog.publish', 'catalog:model-endpoint/azure@1'],
  ['platform.catalog.publish', 'catalog:model-endpoint/azure@2'],
  ['platform.catalog.delete', 'catalog:model-endpoint/azure'],
  ['platform.catalog.publish', 'catalog:model/azure/gpt@1'],
  ['platform.catalog.publish', 'catalog:model/azure/gpt@3'],
  ['platform.catalog.delete', 'catalog:model/azure/gpt'],
  ['platform.catalog.publish', 'catalog:price/azure/gpt@1'],
  ['platform.models.refresh', 'models'],
  ['platform.platform-secret.set', 'secret:azure-key'],
] as const;

describe('audit labels', () => {
  it.each(['nb', 'en'] as const)(
    'every audit action the API can write has its own label in %s',
    (locale) => {
      const t = translator(locale);
      expect(apiActions.length).toBeGreaterThan(50);
      const unlabelled = apiActions.filter(
        (action) => labelOf(entry(action), t) === t('audit.otherAction'),
      );
      expect(unlabelled).toEqual([]);
      for (const action of apiActions)
        expect(labelOf(entry(action), t), action).not.toMatch(/platform\.|audit\./);
    },
  );

  it.each(['nb', 'en'] as const)(
    'Logg names every ADR 0047 and ADR 0048 action in plain words in %s',
    (locale) => {
      const t = translator(locale);
      const labels = operationActions.map(([action, target]) => labelOf(entry(action, target), t));
      for (const [i, [action]] of operationActions.entries())
        expect(labels[i], action).not.toBe(t('audit.otherAction'));
      expect(new Set(labels).size).toBe(labels.length);
    },
  );

  it('Logg names moving an organisation’s data in plain words in bokmål and English', () => {
    const moved = entry('platform.tenant.move', 'tenant:991825827');
    expect(labelOf(moved, translator('nb'))).toBe('Flyttet virksomhetens data hit');
    expect(labelOf(moved, translator('en'))).toBe("Moved the organisation's data here");
  });

  it.each(['nb', 'en'] as const)(
    'Logg names adding, removing, promoting and rolling back a service environment in %s',
    (locale) => {
      const t = translator(locale);
      const labels = ['add', 'remove', 'promote', 'rollback'].map((step) =>
        labelOf(entry(`platform.service.environments.${step}`, 'service:991825827/svar'), t),
      );
      for (const label of labels) expect(label).not.toBe(t('audit.otherAction'));
      expect(new Set(labels).size).toBe(4);
    },
  );

  it('says whether a connection or model was added or changed, by its catalogue version', () => {
    const t = translator('nb');
    expect(labelOf(entry('platform.catalog.publish', 'catalog:model-endpoint/foundry@1'), t)).toBe(
      'La til tilkobling',
    );
    expect(labelOf(entry('platform.catalog.publish', 'catalog:model-endpoint/foundry@2'), t)).toBe(
      'Endret tilkobling',
    );
    expect(labelOf(entry('platform.catalog.publish', 'catalog:model/foundry/gpt@2'), t)).toBe(
      'Endret modell i katalogen',
    );
    expect(labelOf(entry('platform.operations.descriptor-upload', 'x'), t)).toBe(
      'Lastet opp API-beskrivelse',
    );
  });

  it('names a connection change apart from other catalogue changes', () => {
    const t = translator('nb');
    expect(labelOf(entry('platform.catalog.delete', 'catalog:model-endpoint/azure'), t)).toBe(
      'Fjernet tilkobling',
    );
    expect(labelOf(entry('platform.catalog.publish', 'catalog:dataset/x@1'), t)).toBe(
      'Publiserte i katalogen',
    );
  });

  it.each(['nb', 'en'] as const)(
    'Logg names revoking an approved tool, apart from approving one, in %s',
    (locale) => {
      const t = translator(locale);
      const revoke = labelOf(entry('platform.tools.revoke', 'tool-connection:arkiv'), t);
      expect(revoke).not.toBe(t('audit.otherAction'));
      expect(revoke).not.toBe(labelOf(entry('platform.tools.approve'), t));
    },
  );
});

describe('feature flag audit rows', () => {
  const nb = translator('nb');
  const en = translator('en');
  const flagEntry = (action: string, flag?: AuditEntry['flag'], target = 'flag:blockStudio') => ({
    ...entry(action, target),
    ...(flag ? { flag } : {}),
  });

  it.each([
    [true, 'Slo på funksjon', 'Switched a feature on'],
    [false, 'Slo av funksjon', 'Switched a feature off'],
    [null, 'Fjernet valg for funksjon', 'Removed a feature choice'],
    [undefined, 'Endret funksjon', 'Changed a feature'],
  ] as const)('says what a flag change did when on is %s', (on, nbText, enText) => {
    const e = flagEntry(
      'platform.flag.tenant',
      on === undefined ? undefined : { key: 'blockStudio', on },
    );
    expect(labelOf(e, nb)).toBe(nbText);
    expect(labelOf(e, en)).toBe(enText);
  });

  it('shows the feature key and the person, never the raw entry id', () => {
    const target = 'flag:blockStudio:person:https://test.ansattporten.no:kari@digdir.no';
    const own = flagEntry(
      'platform.flag.person',
      { key: 'blockStudio', on: true, person: { self: true } },
      target,
    );
    const other = flagEntry(
      'platform.flag.person',
      { key: 'blockStudio', on: true, person: { self: false, name: 'Ingrid Berg' } },
      target,
    );
    const unnamed = flagEntry(
      'platform.flag.person',
      { key: 'blockStudio', on: true, person: { self: false } },
      target,
    );
    const old = flagEntry('platform.flag.person', undefined, target);

    expect(targetTextOf(own, nb)).toBe('blockStudio for seg selv');
    expect(targetTextOf(other, nb)).toBe('blockStudio for Ingrid Berg');
    expect(targetTextOf(unnamed, nb)).toBe('blockStudio');
    expect(targetTextOf(old, nb)).toBe('blockStudio');
  });
});
