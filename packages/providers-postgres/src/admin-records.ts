import type { Pool } from 'pg';
import { withPlatformAccess, withTenant } from './tenancy.js';

export interface PostgresContentReason {
  id: string;
  operator: string;
  operatorName?: string;
  tenant: string;
  reason: string;
  openedAt: string;
  expiresAt: string;
  endedAt?: string;
}

export interface PostgresAuditEntry {
  task: string;
  tenant: string;
  action: string;
  actor: string;
  onBehalfOf?: string;
  via?: 'design-connector';
  at: string;
  outcome: 'applied' | 'rejected';
  target: string;
  reason: string;
}

interface SessionRow {
  id: string;
  tenant: string;
  operator: string;
  operator_name: string | null;
  reason: string;
  opened_at: Date;
  expires_at: Date;
  ended_at: Date | null;
}

interface AuditRow {
  task: string;
  tenant: string;
  action: string;
  actor: string;
  on_behalf_of: string | null;
  via?: string | null;
  at: Date;
  outcome: 'applied' | 'rejected';
  target: string;
  reason: string;
}

const toSession = (row: SessionRow): PostgresContentReason => ({
  id: row.id,
  operator: row.operator,
  ...(row.operator_name ? { operatorName: row.operator_name } : {}),
  tenant: row.tenant,
  reason: row.reason,
  openedAt: row.opened_at.toISOString(),
  expiresAt: row.expires_at.toISOString(),
  ...(row.ended_at === null ? {} : { endedAt: row.ended_at.toISOString() }),
});

const toAudit = (row: AuditRow): PostgresAuditEntry => ({
  task: row.task,
  tenant: row.tenant,
  action: row.action,
  actor: row.actor,
  ...(row.on_behalf_of === null ? {} : { onBehalfOf: row.on_behalf_of }),
  ...(row.via === 'design-connector' ? { via: row.via } : {}),
  at: row.at.toISOString(),
  outcome: row.outcome,
  target: row.target,
  reason: row.reason,
});

const auditValues = (entry: PostgresAuditEntry) => [
  entry.task,
  entry.tenant,
  entry.action,
  entry.actor,
  entry.onBehalfOf ?? null,
  entry.at,
  entry.outcome,
  entry.target,
  entry.reason,
  entry.via ?? null,
];

export class PostgresAdminRecords {
  readonly #reasons = new Map<string, PostgresContentReason>();

  private constructor(private readonly pool: Pool) {}

  static async open(pool: Pool): Promise<PostgresAdminRecords> {
    const records = new PostgresAdminRecords(pool);
    await records.reload();
    return records;
  }

  async reload(): Promise<void> {
    const sessions = await withPlatformAccess(this.pool, 'support-sessions', (client) =>
      client.query<SessionRow>('select * from platform_support_sessions()'),
    );
    this.#reasons.clear();
    for (const row of sessions.rows) this.#reasons.set(row.id, toSession(row));
  }

  contentReasons(): PostgresContentReason[] {
    return [...this.#reasons.values()].map((s) => structuredClone(s));
  }

  async saveContentReason(session: PostgresContentReason): Promise<void> {
    await withTenant(this.pool, session.tenant, (client) =>
      client.query(
        `insert into support_sessions (id, tenant, operator, reason, opened_at, expires_at, ended_at, operator_name)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (id) do update set ended_at = excluded.ended_at`,
        [
          session.id,
          session.tenant,
          session.operator,
          session.reason,
          session.openedAt,
          session.expiresAt,
          session.endedAt ?? null,
          session.operatorName ?? null,
        ],
      ),
    );
    this.#reasons.set(session.id, structuredClone(session));
  }

  async audit(tenant?: string): Promise<PostgresAuditEntry[]> {
    const rows =
      tenant === undefined
        ? await withPlatformAccess(this.pool, 'operator-audit', async (client) => {
            const found = await client.query<AuditRow>('select * from platform_admin_audit()');
            return found.rows;
          })
        : await withTenant(this.pool, tenant, async (client) => {
            const found = await client.query<AuditRow>(
              'select * from admin_audit where tenant = $1 order by seq',
              [tenant],
            );
            return found.rows;
          });
    return rows.map(toAudit);
  }

  async appendAudit(entry: PostgresAuditEntry): Promise<void> {
    await withTenant(this.pool, entry.tenant, (client) =>
      client.query(
        `insert into admin_audit (task, tenant, action, actor, on_behalf_of, at, outcome, target, reason, via)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        auditValues(entry),
      ),
    );
  }

  /** Appends unless the actor has the same action on the same target since `since`. */
  async appendAuditOnce(entry: PostgresAuditEntry, since: string): Promise<void> {
    await withTenant(this.pool, entry.tenant, async (client) => {
      // Two reads at once, also in two replicas, take turns, so the second sees the first one's line.
      await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        JSON.stringify([entry.tenant, entry.actor, entry.action, entry.target]),
      ]);
      await client.query(
        `insert into admin_audit (task, tenant, action, actor, on_behalf_of, at, outcome, target, reason, via)
         select $1, $2::text, $3::text, $4::text, $5, $6::timestamptz, $7, $8::text, $9, $10
          where not exists (select 1 from admin_audit a
            where a.tenant = $2 and a.target = $8 and a.action = $3 and a.actor = $4 and a.at >= $11::timestamptz)`,
        [...auditValues(entry), since],
      );
    });
  }
}
