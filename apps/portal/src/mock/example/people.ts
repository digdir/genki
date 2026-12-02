import type { AccessPerson, ServiceAccess } from '../../api/access';
import { examplePeople, exampleLimits } from '../access';

const renamed: Record<string, string> = { 'p-ola': 'Ola Hansen', 'p-per': 'Per Olsen' };

export const exampleWorldPeople = (): AccessPerson[] => [
  ...examplePeople().map((p) => ({
    ...p,
    name: renamed[p.id] ?? p.name,
    ...(p.id === 'p-kari'
      ? {
          rights: [
            'use-services',
            'manage-services',
            'manage-datasets',
            'register-building-blocks',
            'view-usage',
          ] as AccessPerson['rights'],
        }
      : {}),
  })),
  { id: 'p-lise', name: 'Lise Dahl', rights: ['use-services', 'manage-services'] },
];

export const exampleWorldLimits = (): ServiceAccess[] =>
  exampleLimits().map((l) => ({
    ...l,
    members: l.members.map((m) => ({ ...m, name: renamed[m.id] ?? m.name })),
  }));
