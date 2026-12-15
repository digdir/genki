import { describe, expect, it } from 'vitest';
import { translator } from '../../i18n';
import type { AuditEntry } from '../../types';
import { auditLine } from './audit-line';

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  task: 't1',
  tenant: '991825827',
  action: 'platform.service.draft.save',
  actor: 'operator:https://ansattporten.no:kari.nordmann@digdir.example',
  at: '2026-11-30T10:00:00Z',
  outcome: 'applied',
  target: 'service-draft:svar',
  reason: 'Draft saved from the builder',
  ...over,
});

describe('a line in the organisation log', () => {
  it.each(['nb', 'en'] as const)(
    'labels saving, updating and deleting a draft from the builder in %s',
    (locale) => {
      const t = translator(locale);
      const labels = ['save', 'rebase', 'delete'].map(
        (step) => auditLine(entry({ action: `platform.service.draft.${step}` }), t).sentence,
      );
      for (const label of labels) expect(label).not.toBe(t('audit.otherAction'));
      expect(new Set(labels).size).toBe(3);
    },
  );

  it('marks a person who acted through Claude in Utforming', () => {
    const line = auditLine(
      entry({ actor: 'employee:test:kari', actorName: 'Kari Nordmann', via: 'design-connector' }),
      translator('nb'),
    );

    expect(line.sentence).toMatch(/^Kari Nordmann via Claude /);
  });

  it('names an operator by the name the API gives, never by the stored id', () => {
    const t = translator('en');
    const named = auditLine(entry({ actorName: 'Kari Nordmann' }), t);
    const unnamed = auditLine(entry({}), t);

    expect(named.who).toBe('Kari Nordmann');
    expect(unnamed.who).toBeUndefined();
    expect(JSON.stringify(unnamed)).not.toMatch(/ansattporten|@/);
  });

  it('calls a person without a known name a person in the organisation, never by the stored id', () => {
    const t = translator('en');
    const line = auditLine(
      entry({ actor: 'employee:https://ansattporten.no:ola.nordmann@etat.example' }),
      t,
    );

    expect(line.sentence).toBe('A person in the organisation saved service draft');
    expect(JSON.stringify(line)).not.toMatch(/ansattporten|@/);
  });

  it('shows a reason the platform wrote without quotes, and a typed reason quoted', () => {
    const t = translator('en');

    expect(auditLine(entry({ systemReason: true }), t).reasonText).toBe(
      'Draft saved from the builder',
    );
    expect(auditLine(entry({ reason: 'fixed a typo' }), t).reasonText).toBe('«fixed a typo»');
  });
});
