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

/** After a good sync: the state accounts, KUDOS's names and the monthly check (ADR 0058). */
export const afterRegisterSync =
  (deps: StateRegisterJobDeps) =>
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
    await syncRows(deps, false);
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
 * or, with a register, every year of the accounts' rows the store lacks (Q8 of issue 1284).
 */
export const syncRegisterAtStart = async (
  deps: StateRegisterJobDeps & { lease?: { tryAcquire(): Promise<boolean> } },
): Promise<void> => {
  if (await latestRegister(deps.configEntries)) {
    if (!deps.stateAccounts) return;
    if (deps.lease && !(await deps.lease.tryAcquire())) return;
    return syncRows(deps, true);
  }
  if (deps.lease && !(await deps.lease.tryAcquire())) return;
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
  await afterRegisterSync(deps)(result);
};
