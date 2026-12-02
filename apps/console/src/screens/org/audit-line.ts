import type { T } from '../../i18n';
import type { AuditEntry } from '../../types';
import { labelOf } from '../Audit';
import { personOf } from '../queue/lanes';

export const fromDigdir = (e: AuditEntry) => e.actor.startsWith('operator:');

export const auditLine = (e: AuditEntry, t: T) => {
  const label = e.actionLabel ?? labelOf(e, t);
  const what = e.target && !/^[a-z][a-z-]*:\S/.test(e.target) ? `${label}: ${e.target}` : label;
  const digdir = fromDigdir(e);
  const person = digdir ? e.actorName : (e.actorName ?? personOf(e.actor, t));
  const who =
    person && e.via === 'design-connector' ? t('auditLog.viaClaude', { who: person }) : person;
  return {
    sentence: digdir || !who ? what : `${who} ${what.charAt(0).toLowerCase()}${what.slice(1)}`,
    who: digdir ? who : undefined,
    reason: e.reason || undefined,
    systemReason: e.systemReason === true,
    reasonText: !e.reason ? undefined : e.systemReason ? e.reason : `«${e.reason}»`,
  };
};
