import type { Pool } from 'pg';

export const runtimeRole = 'genai_runtime';

/** The worker's role: genai_runtime plus DML on the job tables, which the API cannot touch (ADR 0041). */
export const workerRole = 'genai_worker';

/** Creates an app role, refuses one that is a superuser or bypasses RLS, and lets the owner set it. */
const appRole = (role: string, memberOf?: string) => [
  `do $$ begin
     create role ${role} nologin nosuperuser nobypassrls;
   exception when duplicate_object then null;
   end $$`,
  `do $$ begin
     if exists (select from pg_roles where rolname = '${role}' and (rolsuper or rolbypassrls)) then
       raise exception '${role} must not be a superuser or bypass row-level security';
     end if;${
       memberOf
         ? `
     if not pg_has_role('${role}', '${memberOf}', 'MEMBER') then
       grant ${memberOf} to ${role};
     end if;`
         : ''
     }
     if current_setting('server_version_num')::int >= 160000 then
       if not pg_has_role(current_user, '${role}', 'SET') then
         execute format('grant ${role} to %I with set true', current_user);
       end if;
     elsif not pg_has_role(current_user, '${role}', 'MEMBER') then
       execute format('grant ${role} to %I', current_user);
     end if;
   end $$`,
];

const tenantTables = [
  'tenants',
  'conversations',
  'conversation_messages',
  'legacy_api_keys',
  'tenant_settings',
  'admin_audit',
  'support_sessions',
  'tenant_secrets',
  'tool_connections',
  'eval_test_sets',
  'eval_runs',
  'eval_feedback',
  'eval_candidates',
  'clients',
  'webhook_deliveries',
  'trace_deliveries',
  'sink_labels',
  'sink_label_keys',
  'ingestion_executions',
  'knowledge_job_requests',
  'dataset_drops',
  'trigger_runs',
  'api_key_policies',
  'provider_objects',
  'bff_sessions',
  'request_leases',
  'hostname_claims',
  'block_drafts',
  'block_draft_entries',
  'kept_users',
  'kept_documents',
  'kept_turns',
  'user_projects',
  'app_guests',
  'app_invites',
  'app_guest_usage',
  'user_memory',
  'research_spend',
];

const publishedTables = { definition_versions: 'tenant', config_entries: 'scope' };

const kernelTables = ['content_keys', 'erased_scopes', 'events', 'tasks', 'state'];

const platformTables = [
  'identities',
  'model_classifications',
  'discovered_models',
  'model_discovery_claims',
  'setting_default_versions',
  'setting_locks',
  'judge_labels',
  'change_versions',
  'rate_limit_windows',
  'usage_marks',
  'currency_rates',
  'state_accounts_rows',
  'state_accounts_years',
  'state_accounts_codes',
  'state_appropriations',
  'state_appropriations_read',
  'stortinget_sessions',
  'stortinget_cases',
  'stortinget_questions',
];

const definerFunctions = [
  'find_legacy_api_key(text)',
  'touch_legacy_api_key(text, timestamptz)',
  'platform_tenant_settings()',
  'platform_user_memory_services()',
  'platform_admin_audit()',
  'platform_support_sessions()',
  'find_eval_run(text)',
  'find_eval_candidate(text)',
  'platform_clients()',
  'platform_tenants()',
  'find_ingestion_execution(text)',
  'fail_stopped_ingestion_executions(text, text[], text, text)',
  'job_ingestion_executions()',
  'ended_job_ingestion_executions(text, text, integer)',
  'pending_knowledge_job_requests()',
  'apply_knowledge_job_request(text, text)',
  'end_job_ingestion_execution(text, text, text, jsonb, text)',
  'end_job_ingestion_execution(text, text, text, jsonb, text, text)',
  'start_queued_job_ingestion_execution(text, text, text, text, text)',
  'start_replacement_job_ingestion_execution(text, text, text)',
  'report_job_ingestion_execution(text, jsonb, boolean)',
  'stop_job_ingestion_execution_at_budget(text, text)',
  'stop_blocked_job_ingestion_execution(text, text)',
  'brake_job_ingestion_execution(text, jsonb, text, text)',
  'find_api_key_policy(text)',
  'store_usage_bucket(text, timestamptz, boolean, jsonb)',
  'usage_open_starts(text)',
  'platform_usage_buckets(text[], timestamptz, timestamptz)',
  'platform_usage_unassigned(timestamptz, timestamptz)',
  'pending_trace_deletes(integer)',
  'due_provider_objects(timestamptz, integer)',
  'hostname_claims_in(text[], integer)',
  'find_hostname_claim(text)',
  'hostname_claim_holder(text)',
  'end_bff_sessions_by_logout_keys(text[])',
  'unadmitted_api_keys()',
  'replace_knowledge_orphans(jsonb)',
  'platform_knowledge_orphans()',
  'platform_dataset_drops()',
  'ended_app_guests(timestamptz, integer)',
  'drop_expired_app_invites(timestamptz)',
];

const platformAccess = `coalesce(current_setting('app.platform_access', true), '') <> ''`;

const tenantIsolation = (table: string, column = 'tenant') => [
  `alter table ${table} enable row level security`,
  `alter table ${table} force row level security`,
  `drop policy if exists tenant_isolation on ${table}`,
  `create policy tenant_isolation on ${table}
     using (${column} = current_setting('app.tenant', true))
     with check (${column} = current_setting('app.tenant', true))`,
  `drop policy if exists platform_access on ${table}`,
  `create policy platform_access on ${table} to current_user
     using (${platformAccess}) with check (${platformAccess})`,
];

const publishedIsolation = (table: string, column: string) => [
  `alter table ${table} enable row level security`,
  `alter table ${table} force row level security`,
  `drop policy if exists published_read on ${table}`,
  `create policy published_read on ${table} for select using (true)`,
  `drop policy if exists tenant_write on ${table}`,
  `create policy tenant_write on ${table} for insert
     with check (${column} = current_setting('app.tenant', true))`,
];

const usageFigures = `closed boolean not null,
     input_tokens bigint not null,
     output_tokens bigint not null,
     cached_input_tokens bigint not null,
     cache_write_tokens bigint not null,
     requests bigint not null,
     unpriced_requests bigint not null,
     currency text not null,
     micros bigint not null,
     primary key (source, start, model, subject_kind, subject_id, subject_org)`;

const usageColumns = `source, start, model, subject_kind, subject_id, subject_org, closed, input_tokens,
  output_tokens, cached_input_tokens, cache_write_tokens, requests, unpriced_requests, currency, micros`;

const incomingUsage = `jsonb_to_recordset(p_rows) as i(model text, subject_kind text, subject_id text,
  subject_org text, org text, input_tokens bigint, output_tokens bigint, cached_input_tokens bigint,
  cache_write_tokens bigint, requests bigint, unpriced_requests bigint, currency text, micros bigint)`;

const differs = (table: string) => `exists (select from ${table} b
  where b.source = p_source and b.start = p_start and b.model = i.model
    and b.subject_kind = i.subject_kind and b.subject_id = i.subject_id
    and b.subject_org = i.subject_org
    and (b.input_tokens, b.output_tokens, b.cached_input_tokens, b.cache_write_tokens, b.requests,
         b.unpriced_requests, b.currency, b.micros)
        is distinct from
        (i.input_tokens, i.output_tokens, i.cached_input_tokens, i.cache_write_tokens, i.requests,
         i.unpriced_requests, i.currency, i.micros))`;

const insertUsage = (table: string, assigned: boolean) => `insert into ${table} (${
  assigned ? 'tenant, ' : ''
}${usageColumns})
  select ${assigned ? 't.org_number, ' : ''}p_source, p_start, i.model, i.subject_kind, i.subject_id,
    i.subject_org, p_closed, i.input_tokens, i.output_tokens, i.cached_input_tokens,
    i.cache_write_tokens, i.requests, i.unpriced_requests, i.currency, i.micros
  from ${incomingUsage} left join tenants t on t.org_number = i.org
  where t.org_number is ${assigned ? 'not ' : ''}null
  on conflict do nothing`;

/** Gateway usage per hour (docs/api/gateway.md, "Step 1 in genki: design"). */
const usageMigrations = [
  `create table if not exists usage_buckets (
     tenant text not null,
     source text not null,
     start timestamptz not null,
     model text not null,
     subject_kind text not null,
     subject_id text not null,
     subject_org text not null,
     ${usageFigures}
   )`,
  `create index if not exists usage_buckets_tenant_start on usage_buckets (tenant, start)`,
  ...tenantIsolation('usage_buckets'),
  `create table if not exists usage_unassigned (
     source text not null,
     start timestamptz not null,
     model text not null,
     subject_kind text not null,
     subject_id text not null,
     subject_org text not null,
     ${usageFigures}
   )`,
  `alter table usage_unassigned enable row level security`,
  `alter table usage_unassigned force row level security`,
  `drop policy if exists platform_access on usage_unassigned`,
  `create policy platform_access on usage_unassigned to current_user
     using (${platformAccess}) with check (${platformAccess})`,
  `create table if not exists usage_marks (
     source text primary key,
     closed_through timestamptz not null
   )`,
  `create table if not exists currency_rates (
     currency text not null check (currency ~ '^[A-Z]{3}$'),
     day date not null,
     nok_per_unit numeric not null check (nok_per_unit > 0),
     primary key (currency, day)
   )`,
  `create or replace function store_usage_bucket(
       p_source text, p_start timestamptz, p_closed boolean, p_rows jsonb) returns integer
     language plpgsql volatile security definer set search_path = public
     as $$ declare differing integer; begin
       perform require_platform_access();
       delete from usage_buckets where source = p_source and start = p_start and not closed;
       delete from usage_unassigned where source = p_source and start = p_start and not closed;
       select count(*) into differing from ${incomingUsage}
        where ${differs('usage_buckets')} or ${differs('usage_unassigned')};
       ${insertUsage('usage_buckets', true)};
       ${insertUsage('usage_unassigned', false)};
       return differing;
     end $$`,
  `create or replace function usage_open_starts(p_source text) returns setof timestamptz
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select start from usage_buckets where source = p_source and not closed
         union select start from usage_unassigned where source = p_source and not closed;
     end $$`,
  `create or replace function platform_usage_buckets(
       p_tenants text[], p_from timestamptz, p_to timestamptz) returns setof usage_buckets
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from usage_buckets
         where tenant = any(p_tenants) and start >= p_from and start < p_to
         order by start, source, model, subject_kind, subject_id, subject_org;
     end $$`,
  `create or replace function platform_usage_unassigned(p_from timestamptz, p_to timestamptz)
     returns setof usage_unassigned
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from usage_unassigned where start >= p_from and start < p_to
         order by start, source, model, subject_kind, subject_id, subject_org;
     end $$`,
];

const migrations: string[] = [
  `create or replace function require_platform_access() returns void
     language plpgsql stable as $$ begin
       if not ${platformAccess} then
         raise exception 'a cross-tenant read needs an explicit platform access purpose'
           using errcode = 'insufficient_privilege';
       end if;
       if coalesce(current_setting('app.tenant', true), '') <> '' then
         raise exception 'a cross-tenant read is not allowed inside a tenant transaction'
           using errcode = 'insufficient_privilege';
       end if;
     end $$`,
  `create table if not exists content_keys (
     tenant text not null,
     scope text not null,
     wrapped bytea not null,
     created_at timestamptz not null default now(),
     primary key (tenant, scope)
   )`,
  `create table if not exists erased_scopes (
     tenant text not null,
     scope text not null,
     erased_at timestamptz not null default now(),
     primary key (tenant, scope)
   )`,
  `create table if not exists events (
     task text not null,
     seq integer not null,
     type text not null,
     v integer not null,
     ts timestamptz not null,
     actor jsonb not null,
     audience text,
     span jsonb,
     tenant text not null,
     scope text not null,
     envelope jsonb,
     payload bytea,
     primary key (task, seq)
   )`,
  `create index if not exists events_scope on events (tenant, scope)`,
  `create table if not exists tasks (
     id text primary key,
     tenant text not null,
     owner text not null,
     status text not null,
     principal jsonb not null,
     assignee jsonb,
     last_seq integer not null,
     created_at timestamptz not null,
     ended_at timestamptz,
     envelope jsonb not null,
     scope text not null,
     body bytea
   )`,
  `create index if not exists tasks_pending on tasks (status) where status = 'interrupted'`,
  `create index if not exists tasks_thread on tasks (tenant, (envelope->>'thread'))`,
  `create table if not exists state (
     key text primary key,
     v integer not null,
     tenant text not null,
     scope text not null,
     value bytea not null
   )`,
  `create index if not exists state_scope on state (tenant, scope)`,
  `create table if not exists tenants (
     org_number text primary key check (org_number ~ '^[0-9]{9}$'),
     name text,
     created_by text not null,
     created_at timestamptz not null default now()
   )`,
  ...tenantIsolation('tenants', 'org_number'),
  `create table if not exists conversations (
     id text primary key,
     tenant text not null,
     owner_hash text not null,
     agent_id text not null,
     tags jsonb not null default '[]',
     created bigint not null,
     body bytea not null
   )`,
  `create index if not exists conversations_owner on conversations (tenant, owner_hash, created desc)`,
  `create table if not exists conversation_messages (
     conversation text not null references conversations (id) on delete cascade,
     seq integer not null,
     tenant text not null,
     created bigint not null,
     body bytea not null,
     primary key (conversation, seq)
   )`,
  ...tenantIsolation('conversations'),
  ...tenantIsolation('conversation_messages'),
  `alter table conversation_messages add column if not exists parent_seq integer`,
  `create table if not exists definition_versions (
     kind text not null,
     tenant text not null,
     id text not null,
     version integer not null,
     definition jsonb not null,
     files jsonb not null default '{}',
     published_by text not null,
     published_at timestamptz not null,
     reason text not null,
     primary key (kind, tenant, id, version)
   )`,
  `alter table definition_versions add column if not exists author text`,
  `create table if not exists identities (
     issuer text not null,
     subject text not null,
     person bytea not null,
     updated_at timestamptz not null default now(),
     primary key (issuer, subject)
   )`,
  `create table if not exists legacy_api_keys (
     id text primary key,
     digest char(64) unique not null,
     prefix text,
     last_four text,
     name text not null,
     tenant char(9) not null,
     legacy boolean not null default true,
     scopes text[] not null,
     dataset_grants text[] not null default '{}',
     agent_grants text[] not null default '{}',
     client_id text,
     revoked_at timestamptz,
     expires_at timestamptz,
     created_at timestamptz not null,
     last_used_at timestamptz,
     usage_count bigint not null default 0
   )`,
  ...tenantIsolation('legacy_api_keys'),
  `create or replace function find_legacy_api_key(p_digest text) returns setof legacy_api_keys
     language plpgsql security definer set search_path = public
     as $$
     declare previous text := current_setting('app.platform_access', true);
     begin
       perform set_config('app.platform_access', 'api-key-digest', true);
       return query select * from legacy_api_keys where digest = p_digest;
       perform set_config('app.platform_access', coalesce(previous, ''), true);
     end $$`,
  `create or replace function touch_legacy_api_key(p_id text, p_at timestamptz) returns void
     language plpgsql security definer set search_path = public
     as $$
     declare previous text := current_setting('app.platform_access', true);
     begin
       perform set_config('app.platform_access', 'api-key-usage', true);
       update legacy_api_keys set last_used_at = p_at, usage_count = usage_count + 1 where id = p_id;
       perform set_config('app.platform_access', coalesce(previous, ''), true);
     end $$`,
  `create table if not exists model_classifications (
     id text primary key,
     classification jsonb not null,
     updated_at timestamptz not null default now()
   )`,
  `create or replace function refuse_change() returns trigger language plpgsql
     as $$ begin raise exception '% is append-only', tg_table_name; end $$`,
  `create table if not exists setting_default_versions (
     key text not null,
     version integer not null check (version > 1),
     value bytea not null,
     changed_at timestamptz not null,
     changed_by text not null,
     reason text not null,
     primary key (key, version)
   )`,
  `create or replace trigger setting_default_versions_append_only before update or delete on setting_default_versions
     for each row execute function refuse_change()`,
  `create table if not exists setting_locks (
     key text primary key,
     reason text not null,
     updated_at timestamptz not null default now()
   )`,
  `create table if not exists tenant_settings (
     tenant text primary key,
     body bytea not null,
     updated_at timestamptz not null default now()
   )`,
  ...tenantIsolation('tenant_settings'),
  `create or replace function platform_tenant_settings() returns setof tenant_settings
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from tenant_settings;
     end $$`,
  `create table if not exists admin_audit (
     seq bigint generated always as identity primary key,
     task text not null,
     tenant text not null,
     action text not null,
     actor text not null,
     on_behalf_of text,
     at timestamptz not null,
     outcome text not null check (outcome in ('applied', 'rejected')),
     target text not null,
     reason text not null
   )`,
  `create index if not exists admin_audit_tenant on admin_audit (tenant, seq)`,
  // Finds a document's line for the day without reading the tenant's log (issue 1777).
  `create index if not exists admin_audit_document_read on admin_audit (tenant, target, at)
     where action = 'platform.content.read'`,
  `alter table admin_audit add column if not exists via text`,
  ...tenantIsolation('admin_audit'),
  `create or replace trigger admin_audit_append_only before update or delete on admin_audit
     for each row execute function refuse_change()`,
  `create or replace function platform_admin_audit() returns setof admin_audit
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from admin_audit order by seq;
     end $$`,
  `create table if not exists support_sessions (
     id text primary key,
     tenant text not null,
     operator text not null,
     reason text not null,
     opened_at timestamptz not null,
     expires_at timestamptz not null,
     ended_at timestamptz
   )`,
  ...tenantIsolation('support_sessions'),
  `alter table support_sessions add column if not exists operator_name text`,
  `create or replace function platform_support_sessions() returns setof support_sessions
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from support_sessions order by opened_at, id;
     end $$`,
  `create table if not exists tenant_secrets (
     tenant text not null,
     name text not null,
     value bytea not null,
     updated_at timestamptz not null default now(),
     primary key (tenant, name)
   )`,
  ...tenantIsolation('tenant_secrets'),
  `create table if not exists tool_connections (
     tenant text not null,
     id text not null,
     state jsonb not null,
     created_at timestamptz not null default now(),
     updated_at timestamptz not null default now(),
     primary key (tenant, id)
   )`,
  ...tenantIsolation('tool_connections'),
  `create table if not exists bff_sessions (
     tenant text not null,
     id_hash text not null,
     hostname text not null,
     client text not null,
     sealed bytea not null,
     expires_at timestamptz not null,
     created_at timestamptz not null default now(),
     updated_at timestamptz not null default now(),
     primary key (tenant, id_hash)
   )`,
  `create index if not exists bff_sessions_expiry on bff_sessions (expires_at)`,
  `alter table bff_sessions add column if not exists logout_keys text[] not null default '{}'`,
  `create index if not exists bff_sessions_logout_keys on bff_sessions using gin (logout_keys)`,
  `create or replace function end_bff_sessions_by_logout_keys(p_keys text[]) returns integer
     language plpgsql volatile security definer set search_path = public
     as $$ declare ended integer; begin
       perform require_platform_access();
       delete from bff_sessions where logout_keys && p_keys;
       get diagnostics ended = row_count;
       return ended;
     end $$`,
  ...tenantIsolation('bff_sessions'),
  `create table if not exists app_guests (
     tenant text not null,
     client text not null,
     id text not null,
     person_key text not null,
     issuer text not null,
     name text,
     assurance text,
     invite text,
     added_at timestamptz not null,
     added_by text not null,
     ends_at timestamptz,
     removed_at timestamptz,
     erased_at timestamptz,
     primary key (tenant, client, id),
     unique (tenant, client, person_key)
   )`,
  `create index if not exists app_guests_ends on app_guests (ends_at) where ends_at is not null`,
  ...tenantIsolation('app_guests'),
  `create table if not exists app_invites (
     tenant text not null,
     client text not null,
     id text not null,
     code_hash text not null,
     reason text not null,
     created_by text not null,
     created_at timestamptz not null,
     expires_at timestamptz not null,
     guest_ends_at timestamptz,
     used_at timestamptz,
     guest text,
     primary key (tenant, client, id),
     unique (tenant, client, code_hash)
   )`,
  `alter table app_invites add column if not exists name text`,
  ...tenantIsolation('app_invites'),
  `create table if not exists app_guest_usage (
     tenant text not null,
     client text not null,
     person_key text not null,
     day date not null,
     questions integer not null default 0,
     cost_micro_nok bigint not null default 0,
     primary key (tenant, client, person_key, day)
   )`,
  ...tenantIsolation('app_guest_usage'),
  `create table if not exists research_spend (
     tenant text not null,
     service text not null,
     person_key text not null,
     month date not null,
     cost_micro_nok bigint not null default 0,
     primary key (tenant, service, person_key, month)
   )`,
  ...tenantIsolation('research_spend'),
  `create or replace function ended_app_guests(p_at timestamptz, p_limit integer)
     returns setof app_guests
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from app_guests
         where (removed_at is null and ends_at <= p_at)
            or (removed_at is not null and erased_at is null)
         order by coalesce(removed_at, ends_at) limit p_limit;
     end $$`,
  `create or replace function drop_expired_app_invites(p_at timestamptz) returns integer
     language plpgsql volatile security definer set search_path = public
     as $$ declare dropped integer; begin
       perform require_platform_access();
       delete from app_invites where used_at is null and expires_at <= p_at;
       get diagnostics dropped = row_count;
       return dropped;
     end $$`,
  `create table if not exists request_leases (
     tenant text not null,
     name text not null,
     holder text not null,
     until timestamptz not null,
     primary key (tenant, name)
   )`,
  ...tenantIsolation('request_leases'),
  `do $$
     declare previous text := current_setting('app.platform_access', true);
     begin
       if exists (select 1 from information_schema.columns
                  where table_schema = current_schema() and table_name = 'tenant_secrets'
                    and column_name = 'allowed_hosts') then
         return;
       end if;
       alter table tenant_secrets add column allowed_hosts text[];
       perform set_config('app.platform_access', 'secret-hosts-migration', true);
       with addresses(tenant, ref, address) as (
         select c.tenant, c.state #>> '{connection,auth,secret}', a.address
           from tool_connections c
           cross join lateral unnest(array[
             c.state #>> '{connection,endpoint}',
             c.state #>> '{connection,documentUrl}',
             c.state #>> '{connection,auth,tokenUrl}']) as a(address)
         union all
         select c.tenant, c.state #>> '{connection,auth,secret}',
                'https://'
                || case when h.entry ->> 'host' like '%:%'
                        then '[' || (h.entry ->> 'host') || ']' else h.entry ->> 'host' end
                || case when coalesce((h.entry ->> 'port')::int, 443) = 443
                        then '' else ':' || (h.entry ->> 'port') end
           from tool_connections c
           cross join lateral jsonb_array_elements(
             coalesce(c.state #> '{connection,allow}', '[]'::jsonb)) as h(entry)
         union all
         select d.tenant, e #>> '{auth,secret}', e ->> 'url'
           from definition_versions d
           cross join lateral jsonb_path_query(d.definition,
             'strict $.** ? (@.auth.secret.type() == "string" && @.url.type() == "string")') as e
       ),
       origins(tenant, name, origin) as (
         select tenant, substr(ref, length('secret://tenant/' || tenant || '/') + 1),
                lower(substring(address from '^(https?://[^/?#]+)'))
           from addresses
          where ref like 'secret://tenant/' || tenant || '/%' and address ~ '^https?://'
       ),
       bound(tenant, name, hosts) as (
         select tenant, name,
                array_agg(distinct regexp_replace(
                  regexp_replace(origin, '^(https://[^/]+):443$', '\\1'),
                  '^(http://[^/]+):80$', '\\1'))
           from origins
          where origin is not null
          group by tenant, name
       )
       update tenant_secrets s set allowed_hosts = b.hosts
         from bound b
        where s.tenant = b.tenant and s.name = b.name;
       if to_regclass('config_entries') is not null then
         execute $catalog$
           with latest as (
             select distinct on (kind, scope, id) spec, deleted
               from config_entries
              where kind in ('knowledge-endpoint', 'model-endpoint')
              order by kind, scope, id, version desc
           ),
           refs(tenant, name, origin) as (
             select m[1], m[2], lower(substring(l.spec ->> 'baseURL' from '^(https?://[^/?#]+)'))
               from latest l
               cross join lateral regexp_match(l.spec #>> '{auth,secret}',
                 '^secret://tenant-(\\d{9})/([a-z0-9][a-z0-9._-]*)$') as m
              where not l.deleted
           ),
           bound(tenant, name, hosts) as (
             select tenant, name,
                    array_agg(distinct regexp_replace(
                      regexp_replace(origin, '^(https://[^/]+):443$', '\\1'),
                      '^(http://[^/]+):80$', '\\1'))
               from refs
              where origin is not null
              group by tenant, name
           )
           update tenant_secrets s
              set allowed_hosts = (select array_agg(distinct h order by h)
                                     from unnest(coalesce(s.allowed_hosts, '{}') || b.hosts) as h)
             from bound b
            where s.tenant = b.tenant and s.name = b.name
         $catalog$;
       end if;
       perform set_config('app.platform_access', coalesce(previous, ''), true);
     end $$`,
  `create table if not exists eval_test_sets (
     tenant text not null,
     id text not null,
     version integer not null,
     service text,
     body jsonb not null,
     created_at timestamptz not null default now(),
     primary key (tenant, id, version)
   )`,
  ...tenantIsolation('eval_test_sets'),
  `create or replace trigger eval_test_sets_append_only before update or delete on eval_test_sets
     for each row execute function refuse_change()`,
  `create table if not exists eval_runs (
     id text primary key,
     tenant text not null,
     task text not null,
     service text,
     subject text,
     test_set text not null,
     ended_at text collate "C" not null,
     body jsonb not null
   )`,
  `create index if not exists eval_runs_tenant on eval_runs (tenant, ended_at desc)`,
  ...tenantIsolation('eval_runs'),
  `create or replace function find_eval_run(p_id text) returns setof eval_runs
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from eval_runs where id = p_id;
     end $$`,
  `create table if not exists eval_feedback (
     seq bigint generated always as identity primary key,
     tenant text not null,
     task text not null,
     rating text not null,
     at text collate "C" not null,
     body bytea not null
   )`,
  `create index if not exists eval_feedback_tenant on eval_feedback (tenant, at desc)`,
  ...tenantIsolation('eval_feedback'),
  `create or replace trigger eval_feedback_append_only before update or delete on eval_feedback
     for each row execute function refuse_change()`,
  `create table if not exists eval_candidates (
     id text primary key,
     tenant text not null,
     status text not null,
     proposed_at text collate "C" not null,
     body bytea not null
   )`,
  `create index if not exists eval_candidates_tenant on eval_candidates (tenant, proposed_at desc)`,
  ...tenantIsolation('eval_candidates'),
  `create or replace function find_eval_candidate(p_id text) returns setof eval_candidates
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from eval_candidates where id = p_id;
     end $$`,
  `create table if not exists judge_labels (
     seq bigint generated always as identity primary key,
     judge text not null,
     label jsonb not null
   )`,
  `create or replace trigger judge_labels_append_only before update or delete on judge_labels
     for each row execute function refuse_change()`,
  `alter table legacy_api_keys add column if not exists service text`,
  `alter table legacy_api_keys add column if not exists allowed_overrides text[]`,
  `alter table legacy_api_keys add column if not exists calls_per_minute int`,
  `alter table legacy_api_keys add column if not exists skill_graph_grants text[] not null default '{}'`,
  `alter table legacy_api_keys add column if not exists allowed_config_keys text[] not null default '{}'`,
  `alter table legacy_api_keys add column if not exists policy_id text`,
  `create table if not exists api_key_policies (
     id text primary key,
     tenant char(9) not null,
     name text not null,
     scopes text[] not null default '{}',
     dataset_grants text[] not null default '{}',
     agent_grants text[] not null default '{}',
     skill_graph_grants text[] not null default '{}',
     allowed_config_keys text[] not null default '{}',
     created_at timestamptz not null default now()
   )`,
  ...tenantIsolation('api_key_policies'),
  `create or replace function find_api_key_policy(p_id text) returns setof api_key_policies
     language plpgsql security definer set search_path = public
     as $$
     declare previous text := current_setting('app.platform_access', true);
     begin
       perform set_config('app.platform_access', 'api-key-policy', true);
       return query select * from api_key_policies where id = p_id;
       perform set_config('app.platform_access', coalesce(previous, ''), true);
     end $$`,
  `create table if not exists rate_limit_windows (
     bucket text primary key,
     hits bigint[] not null default '{}',
     updated_at timestamptz not null default now()
   )`,
  `create or replace function take_rate_limit(p_bucket text, p_window_ms bigint, p_max integer)
     returns bigint language plpgsql set search_path = public
     as $$
     declare
       at bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
       kept bigint[];
     begin
       insert into rate_limit_windows (bucket) values (p_bucket) on conflict (bucket) do nothing;
       select coalesce(array(select h from unnest(r.hits) h where h > at - p_window_ms order by h), '{}')
         into kept from rate_limit_windows r where r.bucket = p_bucket for update;
       if cardinality(kept) >= p_max then
         update rate_limit_windows set hits = kept, updated_at = now() where bucket = p_bucket;
         return greatest(1, kept[cardinality(kept) - p_max + 1] + p_window_ms - at);
       end if;
       update rate_limit_windows set hits = kept || at, updated_at = now() where bucket = p_bucket;
       return 0;
     end $$`,
  `do $$ begin
     perform set_config('app.platform_access', 'api-key-all-grants', true);
     update legacy_api_keys set agent_grants = '{*}', dataset_grants = '{*}'
       where not legacy and service is null
         and cardinality(agent_grants) = 0 and cardinality(dataset_grants) = 0;
     perform set_config('app.platform_access', '', true);
   end $$`,
  `alter table legacy_api_keys alter column legacy set default false`,
  `do $$ begin
     perform set_config('app.platform_access', 'api-key-all-grants', true);
     update legacy_api_keys set agent_grants = '{*}', dataset_grants = '{*}'
       where legacy and service is null
         and cardinality(agent_grants) = 0 and cardinality(dataset_grants) = 0;
     update legacy_api_keys set legacy = false where legacy;
     perform set_config('app.platform_access', '', true);
   end $$`,
  `alter table legacy_api_keys add column if not exists admitted_in_lockdown boolean not null default false`,
  `alter table legacy_api_keys add column if not exists created_by text`,
  `alter table legacy_api_keys add column if not exists test_runner boolean not null default false`,
  `alter table legacy_api_keys add column if not exists environments text[] not null default '{}'`,
  `create or replace function unadmitted_api_keys()
     returns table (tenant text, id text, digest text)
     language plpgsql security definer set search_path = public
     as $$
     declare previous text := current_setting('app.platform_access', true);
     begin
       perform set_config('app.platform_access', 'unadmitted-api-keys', true);
       return query select k.tenant::text, k.id, k.digest::text from legacy_api_keys k
         where k.revoked_at is null and not k.admitted_in_lockdown order by k.tenant, k.id;
       perform set_config('app.platform_access', coalesce(previous, ''), true);
     end $$`,
  `create table if not exists clients (
     tenant text not null,
     id text not null,
     version integer not null,
     definition jsonb not null,
     updated_at timestamptz not null,
     updated_by text not null,
     primary key (tenant, id)
   )`,
  ...tenantIsolation('clients'),
  `create or replace function platform_clients() returns setof clients
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from clients order by tenant, id;
     end $$`,
  `create table if not exists webhook_deliveries (
     id text primary key,
     tenant text not null,
     client text not null,
     event text not null,
     at timestamptz not null,
     ok boolean not null,
     status integer,
     error text
   )`,
  `create index if not exists webhook_deliveries_recent on webhook_deliveries (tenant, client, at desc)`,
  ...tenantIsolation('webhook_deliveries'),
  `create table if not exists trace_deliveries (
     tenant text not null,
     sink text not null,
     task text not null,
     trace text not null,
     state text not null,
     attempts integer not null default 0,
     last_error text,
     updated_at timestamptz not null,
     primary key (tenant, sink, trace)
   )`,
  `create index if not exists trace_deliveries_pending on trace_deliveries (updated_at) where state = 'pending'`,
  `alter table trace_deliveries add column if not exists judges text[] not null default '{}'`,
  ...tenantIsolation('trace_deliveries'),
  // Labels brought back from a tenant's trace sink, every revision and state (ADR 0040).
  // Append-only like judge_labels: a change of state is a new row, and the latest one holds.
  `create table if not exists sink_labels (
     seq bigint generated always as identity primary key,
     tenant text not null,
     id text not null,
     revision text not null,
     connection text not null,
     judge text not null,
     label jsonb not null
   )`,
  `create index if not exists sink_labels_latest_per_connection
     on sink_labels (tenant, connection, id, revision, seq desc)`,
  `create or replace trigger sink_labels_append_only before update or delete on sink_labels
     for each row execute function refuse_change()`,
  ...tenantIsolation('sink_labels'),
  // The tenant's own key for labeller pseudonyms: never shown, so a pseudonym is not reversible.
  `create table if not exists sink_label_keys (
     tenant text primary key,
     key text not null
   )`,
  `create or replace trigger sink_label_keys_append_only before update or delete on sink_label_keys
     for each row execute function refuse_change()`,
  ...tenantIsolation('sink_label_keys'),
  `create or replace function pending_trace_deletes(p_limit integer) returns setof trace_deliveries
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from trace_deliveries where state = 'pending'
         order by updated_at, tenant, sink, trace limit p_limit;
     end $$`,
  `create table if not exists trigger_runs (
     id text primary key,
     tenant text not null,
     service text not null,
     trigger_id text not null,
     kind text not null,
     target text not null,
     task text,
     outcome text not null,
     error text,
     at timestamptz not null
   )`,
  `alter table trigger_runs add column if not exists code text`,
  `alter table trigger_runs add column if not exists input_tokens integer`,
  `alter table trigger_runs add column if not exists output_tokens integer`,
  `alter table trigger_runs add column if not exists cost_micro_nok bigint`,
  `create index if not exists trigger_runs_recent on trigger_runs (tenant, trigger_id, at desc)`,
  ...tenantIsolation('trigger_runs'),
  `create table if not exists provider_objects (
     tenant text not null,
     connection text not null,
     object_id text not null,
     run text not null,
     descriptor text not null,
     deployment text not null,
     step text not null,
     field text not null,
     delete_by timestamptz not null,
     deletable boolean not null,
     state text not null check (state in ('open', 'deleted', 'incident', 'retained')),
     created_at timestamptz not null default now(),
     settled_at timestamptz,
     incident text,
     primary key (tenant, connection, object_id)
   )`,
  `create index if not exists provider_objects_due on provider_objects (delete_by) where state = 'open'`,
  ...tenantIsolation('provider_objects'),
  `create or replace function due_provider_objects(before timestamptz, max_rows integer)
     returns setof provider_objects
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from provider_objects
         where state = 'open' and delete_by <= before order by delete_by limit max_rows;
     end $$`,
  `create table if not exists hostname_claims (
     id text primary key,
     tenant text not null,
     client text not null,
     service text not null,
     hostname text not null,
     environment text,
     redirect_to text,
     apex boolean not null,
     assigned boolean not null,
     zone text,
     record_name text,
     token text not null,
     state text not null check (state in ('pending-dns', 'binding', 'active', 'failed', 'lapsed', 'removing', 'removed')),
     step text not null check (step in ('add', 'certificate', 'enable', 'unbind', 'done')),
     failure text,
     message text,
     certificate_id text,
     dns_check jsonb,
     missing_since timestamptz,
     state_since timestamptz not null,
     created_at timestamptz not null,
     created_by text not null,
     updated_at timestamptz not null,
     version integer not null
   )`,
  `create unique index if not exists hostname_claims_held on hostname_claims (hostname)
     where state in ('binding', 'active', 'removing')`,
  `create index if not exists hostname_claims_tenant on hostname_claims (tenant, created_at)`,
  `create index if not exists hostname_claims_state on hostname_claims (state, updated_at)`,
  ...tenantIsolation('hostname_claims'),
  `create or replace function hostname_claims_in(p_states text[], max_rows integer)
     returns setof hostname_claims
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from hostname_claims
         where state = any(p_states) order by updated_at, id limit max_rows;
     end $$`,
  `create or replace function find_hostname_claim(p_id text)
     returns setof hostname_claims
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from hostname_claims where id = p_id;
     end $$`,
  `create or replace function hostname_claim_holder(p_hostname text)
     returns setof hostname_claims
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from hostname_claims
         where hostname = p_hostname and state in ('binding', 'active', 'removing');
     end $$`,
  `create table if not exists config_entries (
     kind text not null,
     scope text not null,
     id text not null,
     version integer not null,
     spec jsonb not null,
     deleted boolean not null,
     by text not null,
     at text not null,
     reason text not null,
     primary key (kind, scope, id, version)
   )`,
  `create or replace trigger config_entries_append_only before update or delete on config_entries
     for each row execute function refuse_change()`,
  `create table if not exists change_versions (
     topic text primary key,
     version bigint not null
   )`,
  `create or replace function bump_change() returns trigger
     language plpgsql security definer set search_path = public
     as $$ begin
       insert into change_versions (topic, version) values (tg_argv[0], 1)
         on conflict (topic) do update set version = change_versions.version + 1;
       perform pg_notify('genai_changes', tg_argv[0]);
       return null;
     end $$`,
  ...(
    [
      ['setting_default_versions', 'settings'],
      ['setting_locks', 'settings'],
      ['tenant_settings', 'settings'],
      ['support_sessions', 'support-sessions'],
      ['config_entries', 'config-entries'],
      ['definition_versions', 'definitions'],
      ['model_classifications', 'model-classifications'],
      ['tool_connections', 'tool-connections'],
    ] as const
  ).map(
    ([table, topic]) =>
      `create or replace trigger ${table}_changed after insert or update or delete on ${table}
         for each statement execute function bump_change('${topic}')`,
  ),
  `revoke all on function bump_change() from public`,
  `alter table tenants add column if not exists status text not null default 'active'
     check (status in ('active', 'onboarding', 'paused'))`,
  `create or replace function platform_tenants() returns setof tenants
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from tenants order by org_number;
     end $$`,
  `create table if not exists ingestion_executions (
     id text primary key,
     scope text not null,
     dataset text not null,
     pipeline text not null,
     pipeline_version integer not null,
     backend text not null,
     status text not null check (status in ('running', 'succeeded', 'failed', 'cancelled')),
     started_by text not null,
     started_at text collate "C" not null,
     ended_at text,
     report jsonb,
     error text
   )`,
  `create index if not exists ingestion_executions_recent
     on ingestion_executions (scope, dataset, pipeline, started_at desc)`,
  `do $$
     declare existing text;
     begin
       select conname into existing from pg_constraint
        where conrelid = 'ingestion_executions'::regclass and contype = 'c'
          and pg_get_constraintdef(oid) like '%status%'
          and pg_get_constraintdef(oid) not like '%cancelled%';
       if existing is not null then
         execute format('alter table ingestion_executions drop constraint %I', existing);
         alter table ingestion_executions add constraint ingestion_executions_status_check
           check (status in ('running', 'succeeded', 'failed', 'cancelled'));
       end if;
     end $$`,
  `alter table ingestion_executions add column if not exists heartbeat_at text collate "C"`,
  ...tenantIsolation('ingestion_executions', 'scope'),
  `create or replace function find_ingestion_execution(p_id text) returns setof ingestion_executions
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from ingestion_executions where id = p_id;
     end $$`,
  `drop function if exists fail_stale_ingestion_executions(text, text[], text, text)`,
  `create or replace function fail_stopped_ingestion_executions(
       p_heartbeat_before text, p_except text[], p_ended_at text, p_error text) returns integer
     language plpgsql volatile security definer set search_path = public
     as $$ declare changed integer; begin
       perform require_platform_access();
       update ingestion_executions set status = 'failed', ended_at = p_ended_at, error = p_error
         where status = 'running' and coalesce(heartbeat_at, started_at) < p_heartbeat_before
           and not (id = any(p_except)) and not runs_as_jobs;
       get diagnostics changed = row_count;
       return changed;
     end $$`,
  // Runs that run as jobs (ADR 0042, "Ingestion runs"): two more states, admission, a cancel mark.
  `do $$
     declare existing text;
     begin
       select conname into existing from pg_constraint
        where conrelid = 'ingestion_executions'::regclass and contype = 'c'
          and pg_get_constraintdef(oid) like '%status%'
          and pg_get_constraintdef(oid) not like '%queued%';
       if existing is not null then
         execute format('alter table ingestion_executions drop constraint %I', existing);
         alter table ingestion_executions add constraint ingestion_executions_status_check
           check (status in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'cancelled'));
       end if;
     end $$`,
  `alter table ingestion_executions
     add column if not exists runs_as_jobs boolean not null default false,
     add column if not exists admitted_at text collate "C",
     add column if not exists cancel_requested_at text collate "C",
     add column if not exists cancelled_by text`,
  `create unique index if not exists ingestion_executions_one_queued
     on ingestion_executions (dataset, pipeline) where status = 'queued'`,
  // A replacement run converts its sender's text-layer files again with Docling (ADR 0042,
  // "Conversion"). It is not its pipeline's open run, and a pipeline has one at a time.
  `alter table ingestion_executions add column if not exists replaces text`,
  // A push run writes the documents of one upload request beside its pipeline's open run (issue
  // 250); like a replacement run, it is not that open run.
  `alter table ingestion_executions add column if not exists push boolean`,
  // The documents a push run sent jobs for, so a later push of one of them names the run it joins.
  `alter table ingestion_executions add column if not exists push_records text[] collate "C"`,
  // Under its old name, so a release before this one, whose migration creates the name if it does
  // not exist, still starts beside a running replacement run or push run.
  `do $$ begin
     if exists (select from pg_indexes where indexname = 'ingestion_executions_one_open'
                  and (indexdef not like '%replaces%' or indexdef not like '%push%')) then
       drop index ingestion_executions_one_open;
     end if;
   end $$`,
  `create unique index if not exists ingestion_executions_one_open
     on ingestion_executions (dataset, pipeline)
     where status = 'running' and runs_as_jobs and replaces is null and push is null`,
  `create unique index if not exists ingestion_executions_one_replacement
     on ingestion_executions (dataset, pipeline) where status = 'running' and replaces is not null`,
  // Who approved a run the change brake stopped, and a deleted pipeline's removal run (issue 249).
  `alter table ingestion_executions
     add column if not exists approved_at text collate "C",
     add column if not exists approved_by text,
     add column if not exists removes boolean`,
  `create or replace function refuse_worker_admission() returns trigger
     language plpgsql as $$ begin
       if current_user = '${workerRole}' and (
            (tg_op = 'INSERT' and (new.admitted_at is not null or new.approved_at is not null
                                   or new.approved_by is not null or new.removes is not null))
         or (tg_op = 'UPDATE' and (new.admitted_at is distinct from old.admitted_at
                                   or new.approved_at is distinct from old.approved_at
                                   or new.approved_by is distinct from old.approved_by
                                   or new.removes is distinct from old.removes))) then
         raise exception 'only the API admits an ingestion run' using errcode = 'insufficient_privilege';
       end if;
       return new;
     end $$`,
  `create or replace trigger ingestion_executions_admission
     before insert or update on ingestion_executions
     for each row execute function refuse_worker_admission()`,
  // A switch's runs write into the switch's generation (ADR 0025); where a run writes is the API's call.
  `alter table ingestion_executions
     add column if not exists generation text,
     add column if not exists engine_switch text`,
  `create or replace function refuse_worker_generation() returns trigger
     language plpgsql as $$ begin
       if current_user = '${workerRole}' and (
            (tg_op = 'INSERT' and (new.generation is not null or new.engine_switch is not null))
         or (tg_op = 'UPDATE' and (new.generation is distinct from old.generation
                                   or new.engine_switch is distinct from old.engine_switch))) then
         raise exception 'only the API names the generation and the engine switch of an ingestion run'
           using errcode = 'insufficient_privilege';
       end if;
       return new;
     end $$`,
  `create or replace trigger ingestion_executions_generation
     before insert or update on ingestion_executions
     for each row execute function refuse_worker_generation()`,
  // Started by the worker as its sender ends, with the sender's admission, generation and engine
  // switch, which only the API sets: so through this function, never by the worker's own insert.
  `create or replace function start_replacement_job_ingestion_execution(
       p_sender text, p_id text, p_at text)
     returns setof ingestion_executions
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query insert into ingestion_executions (id, scope, dataset, pipeline,
           pipeline_version, backend, status, started_by, started_at, runs_as_jobs, admitted_at,
           generation, engine_switch, replaces)
         select p_id, s.scope, s.dataset, s.pipeline, s.pipeline_version, s.backend, 'running',
                'replacement', p_at, true, s.admitted_at, s.generation, s.engine_switch, s.id
           from ingestion_executions s
          where s.id = p_sender and s.runs_as_jobs and s.replaces is null and s.push is null
            and s.status in ('succeeded', 'failed') and s.admitted_at is not null
         on conflict do nothing
         returning *;
     end $$`,
  `create table if not exists knowledge_job_requests (
     id text primary key,
     scope text not null,
     run text not null references ingestion_executions (id) on delete cascade,
     kind text not null check (kind in ('redrive')),
     requested_by text not null,
     reason text not null,
     requested_at text collate "C" not null,
     applied_at text collate "C"
   )`,
  `alter table knowledge_job_requests
     add column if not exists previous_status text,
     add column if not exists previous_error text`,
  `create index if not exists knowledge_job_requests_pending
     on knowledge_job_requests (requested_at) where applied_at is null`,
  ...tenantIsolation('knowledge_job_requests', 'scope'),
  // A finished drop of a deleted dataset on the knowledge database, which frees its id (issue 250).
  `create table if not exists dataset_drops (
     scope text not null,
     dataset text not null,
     version integer not null,
     dropped_at text collate "C" not null,
     primary key (scope, dataset, version)
   )`,
  ...tenantIsolation('dataset_drops', 'scope'),
  // The API's drop sweep reads every organisation's finished drops; a direct read under platform
  // access sees none as genai_runtime, so through this function.
  `create or replace function platform_dataset_drops() returns setof dataset_drops
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from dataset_drops order by scope, dataset, version;
     end $$`,
  // Data on the knowledge server for a dataset the catalog has never known, which the nightly
  // knowledge.check replaces as a whole (issue 250). Platform access only, like usage_unassigned.
  `create table if not exists knowledge_orphans (
     dataset text primary key,
     generations text[] not null,
     documents integer not null,
     chunks bigint not null,
     last_change text collate "C",
     checked_at text collate "C" not null
   )`,
  `alter table knowledge_orphans enable row level security`,
  `alter table knowledge_orphans force row level security`,
  `drop policy if exists platform_access on knowledge_orphans`,
  `create policy platform_access on knowledge_orphans to current_user
     using (${platformAccess}) with check (${platformAccess})`,
  // The roles reach it only through these, under an explicit platform access purpose.
  `create or replace function replace_knowledge_orphans(p_rows jsonb) returns void
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       delete from knowledge_orphans where true;
       insert into knowledge_orphans (dataset, generations, documents, chunks, last_change, checked_at)
         select r.dataset, r.generations, r.documents, r.chunks, r.last_change, r.checked_at
           from jsonb_to_recordset(p_rows) as r(dataset text, generations text[], documents integer,
                                                chunks bigint, last_change text, checked_at text);
     end $$`,
  `create or replace function platform_knowledge_orphans() returns setof knowledge_orphans
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from knowledge_orphans order by dataset;
     end $$`,
  `create or replace function job_ingestion_executions() returns setof ingestion_executions
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from ingestion_executions
         where runs_as_jobs and status in ('queued', 'running', 'waiting') order by started_at, id;
     end $$`,
  // A pipeline's last ended runs, newest first: the worker reads whether their listings were exact (issue 1656).
  `create or replace function ended_job_ingestion_executions(p_dataset text, p_pipeline text, p_limit integer)
     returns setof ingestion_executions
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from ingestion_executions
         where runs_as_jobs and dataset = p_dataset and pipeline = p_pipeline
           and status in ('succeeded', 'failed', 'cancelled') and not coalesce(push, false)
         order by started_at desc, id desc limit p_limit;
     end $$`,
  `create or replace function pending_knowledge_job_requests() returns setof knowledge_job_requests
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select * from knowledge_job_requests where applied_at is null
         order by requested_at, id;
     end $$`,
  `create or replace function apply_knowledge_job_request(p_id text, p_applied_at text) returns void
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       update knowledge_job_requests set applied_at = p_applied_at where id = p_id and applied_at is null;
     end $$`,
  `create or replace function end_job_ingestion_execution(
       p_id text, p_status text, p_ended_at text, p_report jsonb, p_error text)
     returns setof ingestion_executions
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       if p_status not in ('succeeded', 'failed', 'cancelled') then
         raise exception 'a run ends as succeeded, failed or cancelled';
       end if;
       return query update ingestion_executions
          set status = p_status, ended_at = p_ended_at,
              report = coalesce(report, '{"stored": 0, "skipped": 0, "failed": []}'::jsonb)
                       || coalesce(p_report, '{}'::jsonb),
              error = p_error
        where id = p_id and runs_as_jobs and status in ('queued', 'running')
          and not exists (select from knowledge_job_requests r
                           where r.run = p_id and r.applied_at is null)
        returning *;
     end $$`,
  // Ends a run only while its approval is as the caller read it; an old worker calls the one above.
  `create or replace function end_job_ingestion_execution(
       p_id text, p_status text, p_ended_at text, p_report jsonb, p_error text, p_approved_at text)
     returns setof ingestion_executions
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       perform 1 from ingestion_executions
         where id = p_id and approved_at is not distinct from p_approved_at for update;
       if not found then return; end if;
       return query select * from end_job_ingestion_execution(p_id, p_status, p_ended_at, p_report, p_error);
     end $$`,
  // A running run's counts as its jobs report them: set (a listing's) or added to (a document's).
  `create or replace function report_job_ingestion_execution(p_id text, p_report jsonb, p_add boolean)
     returns void
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       update ingestion_executions r
          set report = coalesce(r.report, '{"stored": 0, "skipped": 0, "failed": []}'::jsonb)
                       || case when p_add
                            then (select coalesce(jsonb_object_agg(e.key,
                                    coalesce((r.report ->> e.key)::bigint, 0) + e.value::bigint), '{}'::jsonb)
                                    from jsonb_each_text(p_report) e)
                            -- A listing's counts are kept from its first delivery.
                            else (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
                                    from jsonb_each(p_report) e
                                   where not coalesce(r.report ? e.key, false)) end
        where r.id = p_id and r.runs_as_jobs and r.status = 'running';
     end $$`,
  // A run over its failure budget is cancelled and keeps what it replaced (ADR 0017, ADR 0042).
  `create or replace function stop_job_ingestion_execution_at_budget(p_id text, p_at text)
     returns void
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       update ingestion_executions set cancel_requested_at = p_at, cancelled_by = 'failure-budget'
        where id = p_id and runs_as_jobs and status = 'running' and cancel_requested_at is null;
     end $$`,
  // A run whose website blocked it is cancelled and keeps what it saved (`HostBlocked`).
  `create or replace function stop_blocked_job_ingestion_execution(p_id text, p_at text)
     returns void
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       update ingestion_executions set cancel_requested_at = p_at, cancelled_by = 'host-blocked'
        where id = p_id and runs_as_jobs and status = 'running' and cancel_requested_at is null;
     end $$`,
  // A run its change brake stopped waits, in the place of an earlier waiting run of its pipeline (issue 249).
  `create or replace function brake_job_ingestion_execution(p_id text, p_report jsonb, p_at text, p_replaced text)
     returns setof ingestion_executions
     language plpgsql volatile security definer set search_path = public
     as $$
     declare stopped ingestion_executions;
     begin
       perform require_platform_access();
       select * into stopped from ingestion_executions
        where id = p_id and runs_as_jobs and status = 'running'
          and approved_at is null and cancel_requested_at is null for update;
       if not found then return; end if;
       update ingestion_executions
          set status = 'cancelled', cancel_requested_at = p_at, ended_at = p_at,
              cancelled_by = 'later-run', error = p_replaced
        where dataset = stopped.dataset and pipeline = stopped.pipeline and runs_as_jobs
          and status = 'waiting' and removes is null;
       return query update ingestion_executions
          set status = 'waiting',
              report = '{"stored": 0, "skipped": 0, "failed": []}'::jsonb || p_report
        where id = p_id
        returning *;
     end $$`,
  `create or replace function start_queued_job_ingestion_execution(
       p_dataset text, p_pipeline text, p_admitted_after text, p_now text, p_expired text)
     returns setof ingestion_executions
     language plpgsql volatile security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       if exists (select from ingestion_executions where dataset = p_dataset
                    and pipeline = p_pipeline and status = 'running' and runs_as_jobs
                    and replaces is null and push is null) then
         return;
       end if;
       update ingestion_executions set status = 'failed', ended_at = p_now, error = p_expired
        where dataset = p_dataset and pipeline = p_pipeline and status = 'queued'
          and p_admitted_after is not null and coalesce(admitted_at, '') < p_admitted_after;
       return query update ingestion_executions set status = 'running'
        where dataset = p_dataset and pipeline = p_pipeline and status = 'queued'
          and cancel_requested_at is null
        returning *;
     end $$`,
  `create index if not exists tasks_tenant_recent on tasks (tenant, created_at desc)`,
  `create index if not exists tasks_recent on tasks (created_at desc)`,
  `alter table tasks add column if not exists cancel_requested_at timestamptz`,
  `alter table tasks add column if not exists lease_owner text`,
  `alter table tasks add column if not exists lease_until timestamptz`,
  `create index if not exists tasks_live on tasks (created_at) where status in ('queued', 'running')`,
  `create index if not exists events_usage on events (task) where type = 'kernel.usage'`,
  `alter table tenant_settings add column if not exists version bigint not null default 0`,
  `alter table erased_scopes add column if not exists reason text`,
  `create table if not exists platform_identity (
     singleton boolean primary key default true check (singleton),
     id uuid not null default gen_random_uuid(),
     created_at timestamptz not null default now()
   )`,
  `insert into platform_identity default values on conflict do nothing`,
  ...Object.entries(publishedTables).flatMap(([table, column]) =>
    publishedIsolation(table, column),
  ),
  `drop policy if exists tenant_delete on definition_versions`,
  `create policy tenant_delete on definition_versions for delete
     using (tenant = current_setting('app.tenant', true))`,
  ...usageMigrations,
  `create table if not exists discovered_models (
     connection text not null,
     source text not null,
     deployments jsonb not null default '[]'::jsonb,
     target text,
     listed_at timestamptz,
     failed_at timestamptz,
     error_kind text,
     updated_at timestamptz not null default now(),
     primary key (connection, source)
   )`,
  `create or replace trigger discovered_models_changed after insert or update or delete
     on discovered_models for each statement execute function bump_change('model-classifications')`,
  `create table if not exists model_discovery_claims (
     name text primary key,
     claimed_at timestamptz not null
   )`,
  `create table if not exists block_drafts (
     tenant text not null,
     block text not null,
     draft text not null,
     revision integer not null,
     base_version integer not null,
     source text not null,
     definition jsonb not null,
     updated_by text not null,
     updated_at text not null,
     primary key (tenant, block)
   )`,
  ...tenantIsolation('block_drafts'),
  `create table if not exists block_draft_entries (
     tenant text not null,
     block text not null,
     draft text not null,
     revision integer not null,
     entry jsonb not null,
     primary key (tenant, block, draft, revision)
   )`,
  ...tenantIsolation('block_draft_entries'),
  // A person's kept documents (ADR 0077): a random id per login, never a name or a subject.
  `create table if not exists kept_users (
     tenant text not null,
     issuer text not null,
     subject text not null,
     id uuid not null unique,
     created_at timestamptz not null default now(),
     primary key (tenant, issuer, subject)
   )`,
  ...tenantIsolation('kept_users'),
  // The file's name is sealed with the document's own content key, erased when it is deleted.
  `create table if not exists kept_documents (
     tenant text not null,
     id uuid not null,
     user_id uuid not null,
     name bytea not null,
     media_type text not null,
     size bigint not null,
     status text not null check (status in ('reading', 'ready', 'refused', 'deleting')),
     reason text,
     deleted_by text check (deleted_by in ('user', 'admin', 'retention')),
     created_at timestamptz not null default now(),
     last_used timestamptz not null default now(),
     primary key (tenant, id)
   )`,
  `create index if not exists kept_documents_user on kept_documents (tenant, user_id, created_at)`,
  `create index if not exists kept_documents_status on kept_documents (tenant, status, last_used)`,
  // A conversation file too big for the prompt, searched in its conversation only, has a row too:
  // its conversation and upload folder, and no user (#1170). Added, so an older replica reads on.
  `alter table kept_documents add column if not exists conversation text`,
  `alter table kept_documents add column if not exists folder text`,
  `alter table kept_documents alter column user_id drop not null`,
  `create index if not exists kept_documents_conversation on kept_documents (tenant, conversation) where conversation is not null`,
  ...tenantIsolation('kept_documents'),
  // The runs that read a kept document: their content is hidden from everyone but the person.
  `create table if not exists kept_turns (
     tenant text not null,
     task text not null,
     thread text,
     created_at timestamptz not null default now(),
     primary key (tenant, task)
   )`,
  // The conversation of a kept turn: its later turns carry the answer in their history (ADR 0077).
  `alter table kept_turns add column if not exists thread text`,
  `create index if not exists kept_turns_thread on kept_turns (tenant, thread) where thread is not null`,
  ...tenantIsolation('kept_turns'),
  // A login's own projects (#1172); a thread names its project in conversations.project_id.
  `create table if not exists user_projects (
     id text primary key,
     tenant text not null,
     owner_hash text not null,
     created bigint not null,
     updated bigint not null,
     body bytea not null
   )`,
  `create index if not exists user_projects_owner on user_projects (tenant, owner_hash, created desc)`,
  ...tenantIsolation('user_projects'),
  `alter table conversations add column if not exists project_id text`,
  // A thread never points at a deleted project, even when a move and a delete run at once.
  `do $$ begin
     if not exists (select 1 from pg_constraint where conname = 'conversations_project_fk') then
       alter table conversations add constraint conversations_project_fk
         foreign key (project_id) references user_projects (id) on delete set null;
     end if;
   end $$`,
  `create index if not exists conversations_project on conversations (tenant, project_id)
     where project_id is not null`,
  // A login's memory in one service (ADR 0088): «Om deg» and learnt facts, sealed per owner.
  // A login's project documents (#1188) are kept documents with a project. No foreign key: the id
  // stays on a row being deleted after its project went, since its files and chunks are found by it.
  `alter table kept_documents add column if not exists project_id text`,
  `create index if not exists kept_documents_project on kept_documents (tenant, project_id)
     where project_id is not null`,
  // DFØ's state accounts and appropriations, every row, for state-accounts@1 (ADR 0082). Open data,
  // the same for every organisation: platform tables without a tenant, like currency_rates.
  `create table if not exists state_accounts_rows (
     year smallint not null,
     period integer not null,
     agency text not null,
     agency_ministry text not null,
     budget_ministry text not null,
     chapter smallint,
     post integer,
     artskonto text not null,
     kontogruppe text not null,
     kontoklasse text not null,
     amount numeric(18, 3) not null
   )`,
  `create index if not exists state_accounts_rows_agency on state_accounts_rows (year, agency)`,
  `create index if not exists state_accounts_rows_post on state_accounts_rows (year, chapter, post)`,
  `create index if not exists state_accounts_rows_budget
     on state_accounts_rows (year, budget_ministry)`,
  `create index if not exists state_accounts_rows_agency_ministry
     on state_accounts_rows (year, agency_ministry)`,
  `create table if not exists state_accounts_years (
     year smallint primary key,
     period integer not null,
     read_at timestamptz not null,
     hash text not null,
     rows integer not null,
     final boolean not null
   )`,
  `create table if not exists state_accounts_codes (
     year smallint not null,
     kind text not null,
     code text not null,
     name text not null,
     primary key (year, kind, code)
   )`,
  `create table if not exists state_appropriations (
     year smallint not null,
     grant_period integer not null,
     budget_ministry text not null,
     chapter smallint not null,
     post integer not null,
     decision text not null,
     amount numeric(18, 3) not null,
     carry_out numeric(18, 3) not null,
     carry_in numeric(18, 3) not null
   )`,
  `create index if not exists state_appropriations_post on state_appropriations (year, chapter, post)`,
  `create table if not exists state_appropriations_read (
     id boolean primary key default true check (id),
     read_at timestamptz not null,
     hash text not null,
     rows integer not null
   )`,
  // stortinget@1's platform tables, no tenant; a case is keyed by session and id (ADR 0082).
  `create table if not exists stortinget_sessions (
     session text primary key,
     read_at timestamptz not null,
     cases integer not null,
     questions integer not null
   )`,
  `create table if not exists stortinget_cases (
     session text not null,
     id integer not null,
     title text not null,
     short_title text not null,
     reference text,
     committee_id text,
     committee text,
     done boolean not null,
     updated timestamptz,
     detail jsonb not null,
     search tsvector generated always as (to_tsvector('norwegian'::regconfig,
       title || ' ' || short_title || ' ' || coalesce(reference, '') || ' ' ||
       coalesce(detail ->> 'decisionSummary', ''))) stored,
     primary key (session, id)
   )`,
  `create index if not exists stortinget_cases_id on stortinget_cases (id)`,
  `create index if not exists stortinget_cases_search on stortinget_cases using gin (search)`,
  `create table if not exists stortinget_questions (
     id integer primary key,
     session text not null,
     number integer not null,
     title text not null,
     question text,
     reasons text,
     answer text,
     asker_id text,
     asker text,
     party text,
     minister_id text,
     minister text,
     answered_by_id text,
     answered_by text,
     on_behalf_of text,
     dated timestamptz,
     answered timestamptz,
     search tsvector generated always as (to_tsvector('norwegian'::regconfig,
       title || ' ' || coalesce(question, '') || ' ' || coalesce(answer, ''))) stored
   )`,
  `create index if not exists stortinget_questions_number on stortinget_questions (session, number)`,
  `create index if not exists stortinget_questions_search on stortinget_questions using gin (search)`,
  `create table if not exists user_memory (
     id text primary key,
     tenant text not null,
     service text not null,
     owner_hash text not null,
     project_id text references user_projects (id) on delete cascade,
     kind text not null check (kind in ('about', 'learnt')),
     created bigint not null,
     updated bigint not null,
     last_used bigint not null,
     body bytea not null
   )`,
  `create index if not exists user_memory_owner on user_memory (tenant, service, owner_hash, created desc)`,
  `create unique index if not exists user_memory_about on user_memory (tenant, service, owner_hash)
     where kind = 'about'`,
  `create index if not exists user_memory_unused on user_memory (tenant, service, last_used)
     where kind = 'learnt'`,
  ...tenantIsolation('user_memory'),
  // The nightly retention reads which services hold memory, ids only, across organisations.
  `create or replace function platform_user_memory_services()
     returns table (tenant text, service text)
     language plpgsql stable security definer set search_path = public
     as $$ begin
       perform require_platform_access();
       return query select distinct m.tenant, m.service from user_memory m order by 1, 2;
     end $$`,
  // The shared search tables of the retired `connection: platform`: every pgvector dataset is on
  // the knowledge server, and no release since issue 151 reads them (ADR 0042, Consequences).
  `drop table if exists kn_phrases, kn_chunks, kn_docs, kn_active, kn_generations`,
  ...appRole(runtimeRole),
  ...appRole(workerRole, runtimeRole),
  `grant select, insert, update, delete on ${[
    ...tenantTables,
    ...Object.keys(publishedTables),
    ...kernelTables,
    ...platformTables,
  ].join(', ')} to ${runtimeRole}`,
  `grant select on usage_buckets to ${runtimeRole}`,
  `grant usage on schema public to ${runtimeRole}`,
  `grant usage, select on all sequences in schema public to ${runtimeRole}`,
  ...definerFunctions.map((fn) => `revoke all on function ${fn} from public`),
  `grant execute on function ${definerFunctions.join(', ')} to ${runtimeRole}`,
  // A run's kept listing pages and hand-back count, the worker's alone (issue 1416).
  `create table if not exists listing_pages (
     scope text not null,
     dataset text not null,
     run text not null,
     part text not null,
     page integer not null,
     rows jsonb not null,
     saved_at timestamptz not null,
     primary key (scope, run, part, page)
   )`,
  `create index if not exists listing_pages_saved on listing_pages (saved_at)`,
  `create index if not exists listing_pages_dataset on listing_pages (scope, dataset)`,
  ...tenantIsolation('listing_pages', 'scope'),
  `create table if not exists listing_hand_backs (
     scope text not null,
     dataset text not null,
     run text not null,
     count integer not null,
     saved_at timestamptz not null,
     primary key (scope, run)
   )`,
  ...tenantIsolation('listing_hand_backs', 'scope'),
  `grant select, insert, update, delete on listing_pages, listing_hand_backs to ${workerRole}`,
  // The retention sweep, across organisations, under platform access.
  `create or replace function drop_old_listing_pages(p_before timestamptz) returns integer
     language plpgsql volatile security definer set search_path = public
     as $$ declare dropped integer; handed integer; begin
       perform require_platform_access();
       delete from listing_pages where saved_at < p_before;
       get diagnostics dropped = row_count;
       delete from listing_hand_backs where saved_at < p_before;
       get diagnostics handed = row_count;
       return dropped + handed;
     end $$`,
  `revoke all on function drop_old_listing_pages(timestamptz) from public`,
  `grant execute on function drop_old_listing_pages(timestamptz) to ${workerRole}`,
];

export const grantRuntimeRole = async (pool: Pool, role: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error('invalid role name');
  await pool.query(`grant ${runtimeRole} to ${role}`);
};

export const migrate = async (pool: Pool) => {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select pg_advisory_xact_lock(hashtext('genai-migrate'))`);
    for (const sql of migrations) await client.query(sql);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
};

export const platformId = async (pool: Pool): Promise<string> => {
  const { rows } = await pool.query<{ id: string }>('select id from platform_identity');
  const id = rows[0]?.id;
  if (!id) throw new Error('the platform server has no id; run its migrations first');
  return id;
};
