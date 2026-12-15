import type { PlaygroundModelOption, PlaygroundOptions } from '../../api/playground';
import type { CatItem } from '../../mock/catalogue-v4';
import type { Tx } from '../techniques/text';
import { kindOf, simulatedKinds, type Kind } from './run';

export interface Entry {
  key: string;
  kind: Kind;
  id: string;
  name: string;
  meta: string[];
  item?: CatItem;
}

const whereKey = { norway: 'norway', eu: 'eu', global: 'outside' } as const;

export const modelMeta = (m: PlaygroundModelOption, x: Tx) => [
  x.t(`bench.where_${whereKey[m.dataLocation]}`),
  m.price
    ? x.t('bench.pricePer', { price: x.nok(m.price.outputPerThousand) })
    : x.t('bench.notPriced'),
];

export const runnableModels = (options: PlaygroundOptions) =>
  options.models.filter((m) => m.status === 'allowed');

export const defaultModel = (options: PlaygroundOptions) =>
  runnableModels(options)[0]?.id ?? options.models[0]?.id ?? '';

export const entriesOf = (
  options: PlaygroundOptions,
  items: CatItem[] | undefined,
  techniques: boolean,
  x: Tx,
): Entry[] => {
  const { t, d } = x;
  const real: Entry[] = [
    ...options.services.map((s) => ({
      key: `service:${s.id}`,
      kind: 'service' as const,
      id: s.id,
      name: s.name,
      meta: [t('bench.kind_service')],
    })),
    ...runnableModels(options).map((m) => ({
      key: `model:${m.id}`,
      kind: 'model' as const,
      id: m.id,
      name: m.name,
      meta: modelMeta(m, x),
    })),
    ...options.datasets
      .filter((ds) => ds.status === undefined || ds.status === 'allowed')
      .map((ds) => ({
        key: `knowledge:${ds.id}`,
        kind: 'knowledge' as const,
        id: ds.id,
        name: ds.name,
        meta: [t('bench.kind_knowledge')],
      })),
    ...options.skills.map((s) => ({
      key: `skill:${s.id}`,
      kind: 'skill' as const,
      id: s.id,
      name: s.name,
      meta: [t('bench.kind_skill')],
    })),
  ];
  if (!techniques || !items) return real;
  const simulated = items.flatMap((i): Entry[] => {
    const k = kindOf(i);
    return k && simulatedKinds.includes(k) && !i.blocked
      ? [
          {
            key: i.key,
            kind: k,
            id: i.id,
            name: d(i.name),
            meta: [t(`bench.kind_${k}`), d(i.ownerName)],
            item: i,
          },
        ]
      : [];
  });
  return [...real, ...simulated];
};

export const entryForItem = (entries: Entry[], item: CatItem) =>
  entries.find((e) => e.key === item.key) ??
  entries.find(
    (e) =>
      (e.kind === kindOf(item) || (item.kind === 'model' && e.kind === 'model')) &&
      (e.id === item.id || e.name === item.name),
  );
