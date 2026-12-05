import type { Pool } from 'pg';
import { withTenant } from './tenancy.js';

export class PostgresResearchSpend {
  constructor(private readonly pool: Pool) {}

  async spent(tenant: string, service: string, person: string, month: string) {
    const { rows } = await withTenant(this.pool, tenant, (db) =>
      db.query<{ cost: string }>(
        `select cost_micro_nok as cost from research_spend
         where tenant = $1 and service = $2 and person_key = $3 and month = $4`,
        [tenant, service, person, month],
      ),
    );
    return rows[0] ? Number(rows[0].cost) : 0;
  }

  async add(tenant: string, service: string, person: string, month: string, cost: number) {
    await withTenant(this.pool, tenant, (db) =>
      db.query(
        `insert into research_spend (tenant, service, person_key, month, cost_micro_nok)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant, service, person_key, month)
         do update set cost_micro_nok = research_spend.cost_micro_nok + excluded.cost_micro_nok`,
        [tenant, service, person, month, Math.round(cost)],
      ),
    );
  }
}
