export interface DraftWrites {
  create(draft: { tenant: string; block: string }): Promise<boolean>;
  advance(next: { tenant: string; block: string }, ...rest: never[]): Promise<boolean>;
  remove(tenant: string, block: string, ...rest: never[]): Promise<boolean>;
}

type Announce = (tenant: string, block: string) => Promise<void> | void;

export const announcing = <S extends DraftWrites>(
  store: S,
  announce: Announce,
  onError: (error: unknown) => void = () => undefined,
): S => {
  const tell = (written: boolean, tenant: string, block: string) => {
    if (written)
      void Promise.resolve()
        .then(() => announce(tenant, block))
        .catch(onError);
    return written;
  };
  return new Proxy(store, {
    get: (target, name) => {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== 'function') return value;
      const method = (value as (...args: unknown[]) => unknown).bind(target);
      if (name === 'create' || name === 'advance')
        return async (draft: { tenant: string; block: string }, ...rest: unknown[]) =>
          tell((await method(draft, ...rest)) as boolean, draft.tenant, draft.block);
      if (name === 'remove')
        return async (tenant: string, block: string, ...rest: unknown[]) =>
          tell((await method(tenant, block, ...rest)) as boolean, tenant, block);
      return method;
    },
  });
};
