import {
  CpuIcon,
  DatabaseIcon,
  LayersIcon,
  LinkIcon,
  PuzzlePieceIcon,
  ShieldCheckmarkIcon,
  TasklistIcon,
} from '@navikt/aksel-icons';
import { Icon, type IconComponent } from '../../components/Icon';
import type { Group } from './entries';

const icons: Record<Group, IconComponent> = {
  recipe: LayersIcon,
  model: CpuIcon,
  tool: LinkIcon,
  knowledge: DatabaseIcon,
  skill: TasklistIcon,
  step: PuzzlePieceIcon,
  rule: ShieldCheckmarkIcon,
};

export const TypeTile = ({ group, small = false }: { group: Group; small?: boolean }) => (
  <span className={small ? 'cat-tile cat-tile-sm' : 'cat-tile'} data-group={group}>
    <Icon icon={icons[group]} size={small ? 16 : 20} />
  </span>
);
