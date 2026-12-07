import type { Pool } from 'pg';
import { withPlatformAccess, withTenant } from './tenancy.js';

export interface AppGuestRow {
  id: string;
  tenant: string;
  client: string;
  personKey: string;
  issuer: string;
  name?: string;
  assurance?: string;
  invite?: string;
  addedAt: string;
  addedBy: string;
  endsAt?: string;
  removedAt?: string;
  erasedAt?: string;
}

export interface AppInviteRow {
  id: string;
  tenant: string;
  client: string;
  codeHash: string;
  name?: string;
  reason: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  guestEndsAt?: string;
  usedAt?: string;
  guest?: string;
}

export type AppRedeemed =
  { bound: AppGuestRow } | { refused: 'unknown' | 'used' | 'expired' | 'not-erased' };

interface GuestDbRow {
  tenant: string;
  client: string;
  id: string;
  person_key: string;
  issuer: string;
  name: string | null;
  assurance: string | null;
  invite: string | null;
  added_at: Date;
  added_by: string;
  ends_at: Date | null;
  removed_at: Date | null;
  erased_at: Date | null;
}

interface InviteDbRow {
  tenant: string;
  client: string;
  id: string;
  code_hash: string;
  name: string | null;
  reason: string;
  created_by: string;
  created_at: Date;
  expires_at: Date;
  guest_ends_at: Date | null;
  used_at: Date | null;
  guest: string | null;
}

const guestOf = (r: GuestDbRow): AppGuestRow => ({
  id: r.id,
  tenant: r.tenant,
  client: r.client,
  personKey: r.person_key,
  issuer: r.issuer,
  ...(r.name ? { name: r.name } : {}),
  ...(r.assurance ? { assurance: r.assurance } : {}),
  ...(r.invite ? { invite: r.invite } : {}),
  addedAt: r.added_at.toISOString(),
  addedBy: r.added_by,
  ...(r.ends_at ? { endsAt: r.ends_at.toISOString() } : {}),
  ...(r.removed_at ? { removedAt: r.removed_at.toISOString() } : {}),
  ...(r.erased_at ? { erasedAt: r.erased_at.toISOString() } : {}),
});

const inviteOf = (r: InviteDbRow): AppInviteRow => ({
  id: r.id,
  tenant: r.tenant,
  client: r.client,
  codeHash: r.code_hash,
  ...(r.name ? { name: r.name } : {}),
  reason: r.reason,
  createdBy: r.created_by,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
  ...(r.guest_ends_at ? { guestEndsAt: r.guest_ends_at.toISOString() } : {}),
  ...(r.used_at ? { usedAt: r.used_at.toISOString() } : {}),
  ...(r.guest ? { guest: r.guest } : {}),
});

/** Guests of hosted apps, their invites and their daily usage (ADR 0086), per tenant. */
const guestResearchKey = (row: { issuer: string; person_key: string }) =>
  JSON.stringify(['guest', row.issuer, row.person_key]);

export class PostgresAppGuests {
  constructor(private readonly pool: Pool) {}

  async guest(tenant: string, client: string, personKey: string) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<GuestDbRow>(
        'select * from app_guests where tenant = $1 and client = $2 and person_key = $3',
        [tenant, client, personKey],
      );
      return rows[0] && guestOf(rows[0]);
    });
  }

  async guests(tenant: string, client: string) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<GuestDbRow>(
        `select * from app_guests where tenant = $1 and client = $2 and removed_at is null
         order by added_at`,
        [tenant, client],
      );
      return rows.map(guestOf);
    });
  }

  async invites(tenant: string, client: string) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<InviteDbRow>(
        'select * from app_invites where tenant = $1 and client = $2 order by created_at',
        [tenant, client],
      );
      return rows.map(inviteOf);
    });
  }

  async addInvite(invite: AppInviteRow) {
    await withTenant(this.pool, invite.tenant, (db) =>
      db.query(
        `insert into app_invites
           (tenant, client, id, code_hash, name, reason, created_by, created_at, expires_at,
            guest_ends_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          invite.tenant,
          invite.client,
          invite.id,
          invite.codeHash,
          invite.name ?? null,
          invite.reason,
          invite.createdBy,
          invite.createdAt,
          invite.expiresAt,
          invite.guestEndsAt ?? null,
        ],
      ),
    );
  }

  async removeInvite(tenant: string, client: string, id: string) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rowCount } = await db.query(
        `delete from app_invites
         where tenant = $1 and client = $2 and id = $3 and used_at is null`,
        [tenant, client, id],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async redeem(codeHash: string, guest: AppGuestRow, at: Date): Promise<AppRedeemed> {
    return withTenant(this.pool, guest.tenant, async (db) => {
      const { rows } = await db.query<InviteDbRow>(
        `select * from app_invites
         where tenant = $1 and client = $2 and code_hash = $3 for update`,
        [guest.tenant, guest.client, codeHash],
      );
      const invite = rows[0];
      if (!invite) return { refused: 'unknown' as const };
      if (invite.used_at) return { refused: 'used' as const };
      if (invite.expires_at <= at) return { refused: 'expired' as const };
      const earlier = await db.query<{ id: string; erased_at: Date | null }>(
        `select id, erased_at from app_guests
         where tenant = $1 and client = $2 and person_key = $3 for update`,
        [guest.tenant, guest.client, guest.personKey],
      );
      if (earlier.rows.some((row) => row.erased_at === null))
        return { refused: 'not-erased' as const };
      await db.query(
        `update app_invites set used_at = $4, guest = $5, name = null
         where tenant = $1 and client = $2 and id = $3 and used_at is null`,
        [guest.tenant, guest.client, invite.id, at, guest.id],
      );
      await db.query(
        `delete from app_guests
         where tenant = $1 and client = $2 and person_key = $3 and erased_at is not null`,
        [guest.tenant, guest.client, guest.personKey],
      );
      const inserted = await db.query<GuestDbRow>(
        `insert into app_guests
           (tenant, client, id, person_key, issuer, name, assurance, invite, added_at, added_by, ends_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`,
        [
          guest.tenant,
          guest.client,
          guest.id,
          guest.personKey,
          guest.issuer,
          guest.name ?? null,
          guest.assurance ?? null,
          invite.id,
          guest.addedAt,
          guest.addedBy,
          invite.guest_ends_at,
        ],
      );
      return { bound: guestOf(inserted.rows[0] as GuestDbRow) };
    });
  }

  async setEnd(tenant: string, client: string, id: string, endsAt: string | undefined) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<GuestDbRow>(
        `update app_guests set ends_at = $4
         where tenant = $1 and client = $2 and id = $3 and removed_at is null returning *`,
        [tenant, client, id, endsAt ?? null],
      );
      return rows[0] && guestOf(rows[0]);
    });
  }

  async join(guest: AppGuestRow) {
    return withTenant(this.pool, guest.tenant, async (db) => {
      await db.query(
        `insert into app_guests
           (tenant, client, id, person_key, issuer, name, assurance, added_at, added_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         on conflict (tenant, client, person_key) do nothing`,
        [
          guest.tenant,
          guest.client,
          guest.id,
          guest.personKey,
          guest.issuer,
          guest.name ?? null,
          guest.assurance ?? null,
          guest.addedAt,
          guest.addedBy,
        ],
      );
      const { rows } = await db.query<GuestDbRow>(
        'select * from app_guests where tenant = $1 and client = $2 and person_key = $3',
        [guest.tenant, guest.client, guest.personKey],
      );
      return guestOf(rows[0] as GuestDbRow);
    });
  }

  async removeGuest(tenant: string, client: string, id: string, at: Date) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<GuestDbRow>(
        `select * from app_guests
         where tenant = $1 and client = $2 and id = $3 and erased_at is null for update`,
        [tenant, client, id],
      );
      const found = rows[0];
      if (!found) return undefined;
      if (found.removed_at) return guestOf(found);
      await db.query(
        `update app_guests set name = null, assurance = null, invite = null, ends_at = null,
           removed_at = $4
         where tenant = $1 and client = $2 and id = $3`,
        [tenant, client, id, at],
      );
      await db.query(
        'delete from app_guest_usage where tenant = $1 and client = $2 and person_key = $3',
        [tenant, client, found.person_key],
      );
      await db.query('delete from research_spend where tenant = $1 and person_key = $2', [
        tenant,
        guestResearchKey(found),
      ]);
      return guestOf(found);
    });
  }

  async removeGuests(tenant: string, client: string, at: Date, addedBy?: string, addedUpTo?: Date) {
    return withTenant(this.pool, tenant, async (db) => {
      const { rows } = await db.query<GuestDbRow>(
        `update app_guests set name = null, assurance = null, invite = null, ends_at = null,
           removed_at = $3
         where tenant = $1 and client = $2 and removed_at is null
           and ($4::text is null or added_by = $4)
           and ($5::timestamptz is null or added_at <= $5)
         returning *`,
        [tenant, client, at, addedBy ?? null, addedUpTo ?? null],
      );
      await db.query(
        `delete from app_guest_usage
         where tenant = $1 and client = $2 and person_key = any($3::text[])`,
        [tenant, client, rows.map((r) => r.person_key)],
      );
      await db.query(
        'delete from research_spend where tenant = $1 and person_key = any($2::text[])',
        [tenant, rows.map(guestResearchKey)],
      );
      return rows.map(guestOf);
    });
  }

  async erased(tenant: string, client: string, id: string, at: Date) {
    await withTenant(this.pool, tenant, (db) =>
      db.query(
        `update app_guests set erased_at = $4
         where tenant = $1 and client = $2 and id = $3 and removed_at is not null`,
        [tenant, client, id, at],
      ),
    );
  }

  async ended(at: Date, limit: number) {
    return withPlatformAccess(this.pool, 'guests past their end date', async (db) => {
      const { rows } = await db.query<GuestDbRow>('select * from ended_app_guests($1, $2)', [
        at,
        limit,
      ]);
      return rows.map(guestOf);
    });
  }

  async dropExpiredInvites(at: Date) {
    return withPlatformAccess(this.pool, 'invites that expired unused', async (db) => {
      const { rows } = await db.query<{ dropped: number }>(
        'select drop_expired_app_invites($1) as dropped',
        [at],
      );
      return rows[0]?.dropped ?? 0;
    });
  }

  async admitQuestion(
    tenant: string,
    client: string,
    personKey: string,
    day: string,
    limit: { questions?: number; costMicroNok?: number },
  ) {
    return withTenant(this.pool, tenant, async (db) => {
      await db.query(
        `insert into app_guest_usage (tenant, client, person_key, day)
         values ($1, $2, $3, $4) on conflict do nothing`,
        [tenant, client, personKey, day],
      );
      const { rowCount } = await db.query(
        `update app_guest_usage set questions = questions + 1
         where tenant = $1 and client = $2 and person_key = $3 and day = $4
           and ($5::integer is null or questions < $5)
           and ($6::bigint is null or cost_micro_nok < $6)`,
        [tenant, client, personKey, day, limit.questions ?? null, limit.costMicroNok ?? null],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async dropInvites(tenant: string, client: string) {
    await withTenant(this.pool, tenant, (db) =>
      db.query('delete from app_invites where tenant = $1 and client = $2', [tenant, client]),
    );
  }

  async costOf(tenant: string, client: string, personKey: string, day: string) {
    const { rows } = await withTenant(this.pool, tenant, (db) =>
      db.query<{ cost: string }>(
        `select cost_micro_nok as cost from app_guest_usage
         where tenant = $1 and client = $2 and person_key = $3 and day = $4`,
        [tenant, client, personKey, day],
      ),
    );
    return rows[0] ? Number(rows[0].cost) : 0;
  }

  async addCost(tenant: string, client: string, personKey: string, day: string, cost: number) {
    await withTenant(this.pool, tenant, (db) =>
      db.query(
        `insert into app_guest_usage (tenant, client, person_key, day, cost_micro_nok)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant, client, person_key, day)
         do update set cost_micro_nok = app_guest_usage.cost_micro_nok + excluded.cost_micro_nok`,
        [tenant, client, personKey, day, Math.round(cost)],
      ),
    );
  }
}
