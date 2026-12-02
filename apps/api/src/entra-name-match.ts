import { guidPattern } from '@genai/kernel';
import type { EntraNameMatch, NameMatchedGroup, NameMatchGrant } from '@genai/identity';
import { z } from 'zod';
import type { AuditEntry } from './admin.js';

type Env = Record<string, string | undefined>;

export const graphScope = 'https://graph.microsoft.com/.default';
const graphOrigin = 'https://graph.microsoft.com';
const maxPages = 20;
export const membersCacheMs = 2 * 60_000;
export const nameMatchAction = 'platform.login.entra-name-match';

export interface NameMatchSettings {
  tenantId: string;
  appClientId: string;
}

/** Off unless `ENTRA_GROUP_NAME_MATCH=on` with the Digdir tenant and app ids, in the test tier only. */
export const entraNameMatchFrom = (
  env: Env,
): { settings: NameMatchSettings } | { off: string | undefined } => {
  if (env.ENTRA_GROUP_NAME_MATCH?.trim() !== 'on') return { off: undefined };
  const tenantId = env.ENTRA_GROUP_TENANT_ID?.trim() ?? '';
  const appClientId = env.ENTRA_GROUP_APP_CLIENT_ID?.trim() ?? '';
  if (!guidPattern.test(tenantId) || !guidPattern.test(appClientId))
    return { off: 'ENTRA_GROUP_TENANT_ID and ENTRA_GROUP_APP_CLIENT_ID must both be GUIDs' };
  if (env.GENAI_ENV !== 'test') return { off: 'the name check runs only with GENAI_ENV=test' };
  return { settings: { tenantId, appClientId } };
};

export interface GroupMember {
  id: string;
  displayName?: string | undefined;
  givenName?: string | undefined;
  surname?: string | undefined;
}

const text = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

const page = z.object({
  value: z.array(
    z.object({
      '@odata.type': z.string().optional(),
      id: z.string().min(1),
      accountEnabled: z.boolean().nullish(),
      userType: z.string().nullish(),
      displayName: text,
      givenName: text,
      surname: text,
    }),
  ),
  '@odata.nextLink': z.string().optional(),
});

export class GraphReadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GraphReadError';
  }
}

/** The enabled member users of an Entra group, no guests, every page, read with an app token for the group's tenant. */
export const graphGroupMembers =
  (token: () => Promise<string>, fetchFn: typeof fetch = fetch, timeoutMs = 10_000) =>
  async (group: string): Promise<GroupMember[]> => {
    if (!guidPattern.test(group)) throw new GraphReadError('the group must be an object id');
    const members: GroupMember[] = [];
    let url: string | undefined =
      `${graphOrigin}/v1.0/groups/${group}/members?$select=id,accountEnabled,userType,displayName,givenName,surname&$top=999`;
    for (let n = 0; url; n++) {
      if (n >= maxPages) throw new GraphReadError('the group has too many pages of members');
      if (!url.startsWith(`${graphOrigin}/`))
        throw new GraphReadError('Graph paged off its origin');
      const response = await fetchFn(url, {
        headers: { authorization: `Bearer ${await token()}`, accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok)
        throw new GraphReadError('Graph refused the group members', response.status);
      const parsed = page.parse(await response.json());
      for (const m of parsed.value)
        if (
          m['@odata.type'] === '#microsoft.graph.user' &&
          m.accountEnabled === true &&
          m.userType === 'Member'
        )
          members.push({
            id: m.id,
            displayName: m.displayName,
            givenName: m.givenName,
            surname: m.surname,
          });
      url = parsed['@odata.nextLink'];
    }
    return members;
  };

/** Members per group for at most `ttlMs`; a failed read is never kept. */
export const cachedGroupMembers = (
  read: (group: string) => Promise<GroupMember[]>,
  now: () => number = Date.now,
  ttlMs = membersCacheMs,
) => {
  const kept = new Map<string, { members: GroupMember[]; at: number }>();
  const pending = new Map<string, Promise<GroupMember[]>>();
  return async (group: string) => {
    const hit = kept.get(group);
    if (hit && now() - hit.at < ttlMs) return hit.members;
    let running = pending.get(group);
    if (!running) {
      running = read(group)
        .then((members) => {
          kept.set(group, { members, at: now() });
          return members;
        })
        .finally(() => pending.delete(group));
      pending.set(group, running);
    }
    return running;
  };
};

export const normalisedName = (name: string) =>
  name
    .normalize('NFC')
    .toLocaleLowerCase('nb')
    .replace(/[‐-―]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

const formOf = (name: string | undefined): string[] => {
  if (!name) return [];
  const comma = name.split(',');
  const full = normalisedName(comma.length === 2 ? `${comma[1]} ${comma[0]}` : name);
  return full.split(' ').length < 2 ? [] : [full];
};

const memberForms = (m: GroupMember) => [
  ...formOf(m.displayName),
  ...(m.givenName && m.surname ? formOf(`${m.givenName} ${m.surname}`) : []),
];

/** True when the login's full name is the member's `displayName` or `givenName surname`. */
export const sameName = (login: string, member: GroupMember) => {
  const [wanted] = formOf(login);
  return wanted !== undefined && memberForms(member).includes(wanted);
};

/** Member rights when exactly one person across all the groups has the name; never operator rights. */
export const groupByName =
  (
    groups: { operator: readonly string[]; user: readonly string[] },
    membersOf: (group: string) => Promise<GroupMember[]>,
  ) =>
  async (name: string): Promise<NameMatchedGroup | undefined> => {
    const all = [...groups.user, ...groups.operator];
    const matched = await Promise.all(
      all.map(async (group) => ({
        group,
        ids: (await membersOf(group)).filter((m) => sameName(name, m)).map((m) => m.id),
      })),
    );
    const people = new Set(matched.flatMap((g) => g.ids));
    if (people.size !== 1) return undefined;
    const found = matched.find((g) => g.ids.length > 0);
    return found ? { group: found.group } : undefined;
  };

const seenLimit = 10_000;

/** One audit entry per grant: per login, group and access token. */
export const nameGrantAudit = (deps: {
  tenant: string;
  audit: (entry: AuditEntry) => Promise<void>;
  now: () => Date;
  newId: () => string;
}) => {
  const seen = new Set<string>();
  return async (grant: NameMatchGrant) => {
    const key = [grant.issuer, grant.subject, grant.group, grant.issuedAt ?? ''].join('\u0000');
    if (seen.has(key)) return;
    await deps.audit({
      task: deps.newId(),
      tenant: deps.tenant,
      action: nameMatchAction,
      actor: `employee:${grant.issuer}:${grant.subject}`,
      at: deps.now().toISOString(),
      outcome: 'applied',
      target: `entra-group:${grant.group}`,
      reason: `${grant.name} got member rights by name in Entra group ${grant.group}, logged in with ${grant.method}`,
    });
    if (seen.size >= seenLimit) seen.clear();
    seen.add(key);
  };
};

export const entraNameMatch = (deps: {
  groups: { operator: readonly string[]; user: readonly string[] };
  membersOf: (group: string) => Promise<GroupMember[]>;
  onGrant: (grant: NameMatchGrant) => Promise<void>;
  sessionName?: () => string | undefined;
  onFailure?: EntraNameMatch['onFailure'];
}): EntraNameMatch => ({
  groupOf: groupByName(deps.groups, deps.membersOf),
  onGrant: deps.onGrant,
  ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
  ...(deps.sessionName ? { sessionName: deps.sessionName } : {}),
});

/** The error's kind and HTTP status, for a log line without the token or the name. */
export const failureFields = (step: string, error: unknown) => ({
  step,
  kind: error instanceof Error ? error.name : 'unknown',
  status: error instanceof GraphReadError ? (error.status ?? null) : null,
});
