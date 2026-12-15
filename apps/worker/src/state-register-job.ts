import {
  checkAgainstAccounts,
  latestRegister,
  syncAccounts,
  syncRegister,
  syncRegisterNames,
  syncAccountRows,
  type AccountsSync,
  type ConfigEntryStore,
  type StateAccountsStore,
  type GuardedRequest,
  type KudosActorPages,
  type RegisterSync,
} from '@genai/composition';

export interface StateRegisterJobDeps {
  configEntries: ConfigEntryStore;
  guard: GuardedRequest;
  kudos: KudosActorPages;
  now?: () => Date;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  /** The state accounts' years to read; all of them when left out. */
  years?: number[];
  /** Where every row of the accounts and the appropriations is kept for state-accounts@1 (ADR 0082). */
  stateAccounts?: StateAccountsStore;
}

export const onAccountsStale = (log: StateRegisterJobDeps['log']) => (sync: AccountsSync) =>
  log('state accounts stale', { ...sync });

/** Every row of the open years and the appropriations; a bad read leaves the stored rows (ADR 0082). */
const syncRows = async (deps: StateRegisterJobDeps, missingOnly: boolean) => {
  if (!deps.stateAccounts) return;
  const rows = await syncAccountRows({
    configEntries: deps.configEntries,
    store: deps.stateAccounts,
    guard: deps.guard,
    now: deps.now ?? (() => new Date()),
    ...(deps.years ? { years: deps.years } : {}),
    ...(missingOnly ? { missingOnly } : {}),
    onStale: onAccountsStale(deps.log),
  });
  deps.log('state accounts rows', rows.ok ? { replaced: rows.replaced } : { error: rows.error });
};

/**
 * After a good sync: the state accounts, KUDOS's names and the monthly check (ADR 0058). At worker
 * start (`atStart`) the rows are read as a fill, which does not count toward stale (ADR 0082).
 */
export const afterRegisterSync =
  (deps: StateRegisterJobDeps, atStart = false) =>
  async (result: { ok: boolean }): Promise<void> => {
    if (!result.ok) return;
    const now = deps.now ?? (() => new Date());
    const accounts = await syncAccounts({
      configEntries: deps.configEntries,
      guard: deps.guard,
      now,
      ...(deps.years ? { years: deps.years } : {}),
    });
    if (!accounts.ok) deps.log('state accounts failed', { error: accounts.error });
    // Every night, also after a failed ministry read: its own failures count toward stale.
    await syncRows(deps, atStart);
    await syncRegisterNames({ configEntries: deps.configEntries, kudos: deps.kudos, now }).catch(
      (error: unknown) => deps.log('state register names failed', { error: String(error) }),
    );
    await checkAgainstAccounts({
      configEntries: deps.configEntries,
      now,
      onMismatch: (rows) =>
        deps.log('state register mismatch', {
          units: rows.map((r) => ({
            orgnr: r.orgnr,
            name: r.name,
            register: r.registerMinistry ?? null,
            accounts: r.accountsMinistry ?? null,
          })),
        }),
    });
  };

export const onRegisterStale = (log: StateRegisterJobDeps['log']) => (sync: RegisterSync) =>
  log('state register stale', { ...sync });

/**
 * At start, on one replica: the register when none is stored yet, read now instead of at night;
 * or, with a register, every year of the accounts' rows the store lacks (ADR 0082). During a
 * deploy the replica being replaced still holds the lease, so with `leaseRetry` it tries again.
 */
export const syncRegisterAtStart = async (
  deps: StateRegisterJobDeps & {
    lease?: { tryAcquire(): Promise<boolean> };
    leaseRetry?: { times: number; wait: () => Promise<void> };
  },
): Promise<void> => {
  const acquired = async () => {
    if (!deps.lease) return true;
    for (let attempt = 0; ; attempt += 1) {
      if (await deps.lease.tryAcquire()) return true;
      if (attempt >= (deps.leaseRetry?.times ?? 0)) return false;
      await deps.leaseRetry?.wait();
    }
  };
  if (await latestRegister(deps.configEntries)) {
    if (!deps.stateAccounts) return;
    if (!(await acquired())) return;
    return syncRows(deps, true);
  }
  if (!(await acquired())) return;
  const result = await syncRegister({
    configEntries: deps.configEntries,
    guard: deps.guard,
    now: deps.now ?? (() => new Date()),
    onStale: onRegisterStale(deps.log),
  });
  deps.log(
    'state register',
    result.ok ? { units: result.register.units.length } : { error: result.error },
  );
  await afterRegisterSync(deps, true)(result);
};
