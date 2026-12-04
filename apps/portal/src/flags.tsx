import type { FlagKey, FlagState } from '@genai/contracts/flags';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { ApiClient } from './api';
import { setting } from './runtime-config';

interface Flags {
  states: readonly FlagState[];
  ready: boolean;
  reload: () => void;
}

const FlagsContext = createContext<Flags>({ states: [], ready: true, reload: () => undefined });

export const FlagsProvider = ({
  api,
  tenant,
  children,
}: {
  api: Pick<ApiClient, 'flags'>;
  tenant: string;
  children: ReactNode;
}) => {
  const [loaded, setLoaded] = useState<{ tenant: string; states: readonly FlagState[] }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.flags.mine(tenant, controller.signal).then(
      (found) => !controller.signal.aborted && setLoaded({ tenant, states: found ?? [] }),
      () =>
        !controller.signal.aborted &&
        setLoaded((before) => (before?.tenant === tenant ? before : { tenant, states: [] })),
    );
    return () => controller.abort();
  }, [api, tenant, attempt]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const value = useMemo(
    () => ({
      states: loaded?.tenant === tenant ? loaded.states : [],
      ready: loaded?.tenant === tenant,
      reload,
    }),
    [loaded, tenant, reload],
  );
  return <FlagsContext.Provider value={value}>{children}</FlagsContext.Provider>;
};

export const FlagsOn = ({
  flags,
  children,
}: {
  flags: readonly FlagKey[];
  children: ReactNode;
}) => (
  <FlagsContext.Provider
    value={{
      states: flags.map((key) => ({
        key,
        on: true,
        source: 'person',
        selfService: true,
        person: true,
        tenant: null,
      })),
      ready: true,
      reload: () => undefined,
    }}
  >
    {children}
  </FlagsContext.Provider>
);

export const useFlags = () => useContext(FlagsContext);

const mockOnly: readonly FlagKey[] = ['techniques'];

const impliedBy: Partial<Record<FlagKey, FlagKey>> = { serviceV3: 'serviceV4' };

export const flagOn = (
  states: readonly FlagState[],
  key: FlagKey,
  mock = setting('API') === 'mock',
) => {
  if (mockOnly.includes(key) && !mock) return false;
  const on = (k: FlagKey) => states.some((s) => s.key === k && s.on);
  const parent = impliedBy[key];
  return on(key) || (parent !== undefined && on(parent));
};

export const useFlag = (key: FlagKey) => flagOn(useFlags().states, key);
