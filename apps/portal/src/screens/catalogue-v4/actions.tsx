import { useState } from 'react';
import { Button, Dropdown, Tag } from '@digdir/designsystemet-react';
import {
  BranchingIcon,
  CpuIcon,
  DatabaseIcon,
  LinkIcon,
  MenuElipsisHorizontalIcon,
  PaletteIcon,
  PuzzlePieceIcon,
  ShieldCheckmarkIcon,
  TasklistIcon,
  TestFlaskIcon,
} from '@navikt/aksel-icons';
import { Icon, type IconComponent } from '../../components/Icon';
import {
  createItem,
  patch,
  type CatItem,
  type Creatable,
  type Status,
} from '../../mock/catalogue-v4';
import { createDefaults } from '../../mock/catalogue-v4-fakes';
import { copyStepDef, copyTechnique, techniqueById, useTechniqueState } from '../techniques/store';
import type { Tx } from '../techniques/text';
import { useBlockRights } from '../buildingblocks/common';
import { RequestApproval } from './Block';
import { useCatalogueEnv } from './env';
import { itemHref, resolveUpdate } from './items';

const icons: Record<string, IconComponent> = {
  technique: BranchingIcon,
  step: PuzzlePieceIcon,
  model: CpuIcon,
  tool: LinkIcon,
  knowledge: DatabaseIcon,
  instruction: TasklistIcon,
  rule: ShieldCheckmarkIcon,
  design: PaletteIcon,
  testset: TestFlaskIcon,
};

export const KindIcon = ({
  item,
  size = 20,
}: {
  item: Pick<CatItem, 'kind' | 'sub'>;
  size?: number;
}) => (
  <span className="c4-icon" data-kind={item.kind}>
    <Icon icon={icons[item.sub === 'step' ? 'step' : item.kind] ?? BranchingIcon} size={size} />
  </span>
);

export const statusOf = (items: CatItem[], i: CatItem): Status | undefined =>
  i.status === 'needsApproval' || i.status === 'waiting' || i.status === 'notAllowed'
    ? i.status
    : resolveUpdate(items, i)
      ? 'update'
      : i.status;

const statusColor: Record<Status, 'warning' | 'neutral' | 'info' | 'danger'> = {
  needsApproval: 'neutral',
  waiting: 'warning',
  notAllowed: 'danger',
  update: 'info',
  draft: 'warning',
  outsideNorway: 'warning',
  paused: 'neutral',
};

export const StatusTag = ({ status, x }: { status: Status | undefined; x: Tx }) =>
  status ? (
    <Tag data-size="sm" data-color={statusColor[status]}>
      {x.t(`cat4.status_${status}`)}
    </Tag>
  ) : null;

export const OwnerTag = ({ item, x }: { item: CatItem; x: Tx }) => (
  <Tag data-size="sm" data-color={item.owner === 'own' ? 'accent' : 'neutral'}>
    {item.owner === 'own' ? x.t('cat4.owner_own') : item.ownerName}
  </Tag>
);

export const PrimaryAction = ({
  item,
  x,
  onUse,
  size = 'sm',
  primary = size === 'md',
}: {
  item: CatItem;
  x: Tx;
  onUse: (i: CatItem) => void;
  size?: 'sm' | 'md';
  primary?: boolean;
}) => {
  const env = useCatalogueEnv();
  const store = useTechniqueState();
  const rights = useBlockRights();
  const [asking, setAsking] = useState(false);
  if (item.blocked) return null;
  const technique = item.route === 'technique' ? techniqueById(store, item.id) : undefined;
  if (item.route === 'technique' && !env.proto && (!technique || technique.purpose === 'part'))
    return null;
  if (item.status === 'waiting')
    return (
      <Button variant="secondary" data-size={size} disabled>
        {x.t('cat4.waiting')}
      </Button>
    );
  if (item.status === 'needsApproval') {
    if (!env.proto && !(item.ref && rights.canChange(item.ref.kind))) return null;
    return (
      <>
        <Button
          variant="secondary"
          data-size={size}
          onClick={() => {
            if (env.proto) patch(item.key, { status: 'waiting' });
            else setAsking(true);
          }}
        >
          {x.t('cat4.requestApproval')}
        </Button>
        {asking ? (
          <RequestApproval
            item={item}
            x={x}
            onClose={() => setAsking(false)}
            onSent={() => {
              setAsking(false);
              env.reload();
            }}
          />
        ) : null}
      </>
    );
  }
  return (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      data-size={size}
      onClick={() => onUse(item)}
    >
      {env.service && item.route === 'technique' ? x.t('cat4.choose') : x.t('cat4.use')}
    </Button>
  );
};

export const MoreMenu = ({
  label,
  items,
}: {
  label: string;
  items: { label: string; onClick: () => void; danger?: boolean }[];
}) =>
  items.length ? (
    <Dropdown.TriggerContext>
      <Dropdown.Trigger variant="tertiary" data-size="sm" icon aria-label={label} title={label}>
        <MenuElipsisHorizontalIcon aria-hidden />
      </Dropdown.Trigger>
      <Dropdown placement="bottom-end" data-size="sm">
        <Dropdown.List>
          {items.map((m) => (
            <Dropdown.Item key={m.label}>
              <Dropdown.Button
                onClick={m.onClick}
                {...(m.danger ? { 'data-color': 'danger' } : {})}
              >
                {m.label}
              </Dropdown.Button>
            </Dropdown.Item>
          ))}
        </Dropdown.List>
      </Dropdown>
    </Dropdown.TriggerContext>
  ) : null;

export const copyItem = async (item: CatItem, x: Tx, service?: string) => {
  const name = x.t('cat4.copyName', { name: x.d(item.name) });
  if (item.route === 'technique') {
    const c = await copyTechnique(
      item.id,
      name,
      x.t('cat4.copyReason', { name: x.d(item.name), version: item.version }),
      service,
    );
    return c ? itemHref({ route: 'technique', id: c.id }) : undefined;
  }
  if (item.route === 'stepdef') {
    const c = copyStepDef(item.id, name);
    return c ? itemHref({ route: 'stepdef', id: c.id }) : undefined;
  }
  const made = createItem(
    {
      kind: item.kind,
      ...(item.sub ? { sub: item.sub } : {}),
      name,
      line: item.line,
      ownerName: '',
      settings: item.settings,
      status: 'draft',
    },
    item.route,
    x.t('cat4.copyReason', { name: x.d(item.name), version: item.version }),
    { key: item.key, name: item.name, version: item.version },
  );
  return itemHref(made);
};

export const createDraft = (c: Exclude<Creatable, 'technique' | 'step'>, x: Tx) => {
  const d = createDefaults[c];
  const made = createItem(
    {
      kind: d.kind,
      ...(d.sub ? { sub: d.sub } : {}),
      name: x.t(`cat4.draftName_${c}`),
      line: d.line,
      ownerName: '',
      settings: d.settings,
      status: 'draft',
    },
    d.route,
    x.t('cat4.draftReason'),
  );
  return `${itemHref(made)}?edit=1`;
};
