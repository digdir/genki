export interface FlagSpec {
  description: string;
  owner: string;
  removeBy: string;
  selfService: boolean;
}

export const flags = {
  blockStudio: {
    description: 'New design tools: make design elements for a service app, with or without code',
    owner: 'the lab',
    removeBy: '2027-02-28',
    selfService: true,
  },
  serviceV3: {
    description: 'New service page: change a service and try it in one place',
    owner: 'the lab',
    removeBy: '2027-03-31',
    selfService: true,
  },
  serviceV4: {
    description: 'New Katalog and Prøveområde; also turns on the new service page',
    owner: 'the lab',
    removeBy: '2027-04-30',
    selfService: true,
  },
  techniques: {
    description: 'Techniques: choose how a service works, such as agent, deep research or sparring',
    owner: 'the lab',
    removeBy: '2027-04-30',
    selfService: false,
  },
} as const satisfies Record<string, FlagSpec>;

export type FlagKey = keyof typeof flags;

export type SelfServiceFlag = {
  [K in FlagKey]: (typeof flags)[K]['selfService'] extends true ? K : never;
}[FlagKey];

export const flagKeys = Object.keys(flags) as FlagKey[];

export const isFlagKey = (value: unknown): value is FlagKey =>
  typeof value === 'string' && Object.hasOwn(flags, value);

export const flagLevels = ['person', 'tenant'] as const;
export type FlagLevel = (typeof flagLevels)[number];

export const flagSources = ['person', 'tenant', 'env', 'default'] as const;
export type FlagSource = (typeof flagSources)[number];

export interface FlagState {
  key: FlagKey;
  on: boolean;
  source: FlagSource;
  selfService: boolean;
  person: boolean | null;
  tenant: boolean | null;
}

export const expiredFlags = (now: Date, registry: Record<string, FlagSpec> = flags) =>
  Object.entries(registry)
    .filter(([, spec]) => new Date(`${spec.removeBy}T23:59:59Z`).getTime() < now.getTime())
    .map(([key]) => key);
