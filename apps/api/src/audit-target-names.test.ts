import { describe, expect, it } from 'vitest';
import { auditTargetNames } from './audit-target-names.js';
import { appendVersion, InMemoryConfigEntryStore, platformScope } from './config-store.js';
import { demoKind, recordingKind } from './demos.js';
import { incidentKind } from './platform-status.js';

const platformTenant = '991825827';

const stored = async () => {
  const store = new InMemoryConfigEntryStore();
  const put = (kind: string, id: string, spec: Record<string, unknown>) =>
    appendVersion(store, {
      kind,
      scope: platformScope,
      id,
      spec,
      deleted: false,
      by: 'employee:test:kari',
      reason: 'testdata',
    });
  await put(demoKind, 'new-studio', { title: 'Testing the new studio' });
  await put(recordingKind, '6b206e0a', { demo: 'new-studio', status: 'failed' });
  await put(incidentKind, 'i-1', { id: 'i-1', title: 'Treg innlogging' });
  return store;
};

describe('the names of audit targets', () => {
  it("names a demo, its storyboard, director chat and recording by the demo's title, and an incident by its title", async () => {
    const names = auditTargetNames(await stored(), platformTenant);

    const found = await names(platformTenant, [
      'demo:new-studio',
      'demo-storyboard:new-studio',
      'demo-director:new-studio',
      'demo-recording:6b206e0a',
      'incident:i-1',
      'Service:klarsprak@1',
      'demo-recording:gone',
    ]);

    expect(Object.fromEntries(found)).toEqual({
      'demo:new-studio': 'Testing the new studio',
      'demo-storyboard:new-studio': 'Testing the new studio',
      'demo-director:new-studio': 'Testing the new studio',
      'demo-recording:6b206e0a': 'Testing the new studio',
      'incident:i-1': 'Treg innlogging',
    });
  });

  it("never names a platform target in another organisation's log", async () => {
    const names = auditTargetNames(await stored(), platformTenant);

    expect((await names('312521172', ['demo-recording:6b206e0a'])).size).toBe(0);
  });
});
