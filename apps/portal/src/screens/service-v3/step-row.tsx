import {
  ChevronDownIcon,
  ChevronRightIcon,
  DragVerticalIcon,
  PuzzlePieceIcon,
} from '@navikt/aksel-icons';
import type { DragEvent, KeyboardEvent, ReactNode, Ref } from 'react';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';

export interface StepMove {
  handleRef: Ref<HTMLButtonElement>;
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onDragStart: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
  onDragEnd: () => void;
  dragging: boolean;
}

export const StepRow = ({
  id,
  name,
  summary,
  open,
  onToggle,
  move,
  children,
}: {
  id: string;
  name: string;
  summary: string;
  open: boolean;
  onToggle: () => void;
  move?: StepMove | undefined;
  children: ReactNode;
}) => {
  const t = useT();
  return (
    <li
      className="v3-adv-step"
      data-open={open || undefined}
      data-dragging={move?.dragging || undefined}
      draggable={move ? true : undefined}
      onDragStart={move?.onDragStart}
      onDragOver={move?.onDragOver}
      onDrop={move?.onDrop}
      onDragEnd={move?.onDragEnd}
    >
      <div className="v3-adv-step-head">
        {move ? (
          <button
            type="button"
            ref={move.handleRef}
            className="v3-adv-handle"
            aria-label={t('v3Advanced.moveStep', { name })}
            onKeyDown={move.onKey}
          >
            <Icon icon={DragVerticalIcon} size={16} />
          </button>
        ) : (
          <span className="v3-adv-handle" aria-hidden="true" />
        )}
        <span className="v3-tile" aria-hidden="true">
          <Icon icon={PuzzlePieceIcon} />
        </span>
        <button
          type="button"
          className="v3-adv-step-toggle"
          aria-expanded={open}
          aria-controls={`v3-adv-step-${id}`}
          onClick={onToggle}
        >
          <span className="v3-adv-step-name">{name}</span>
          <span className="v3-adv-step-summary">{summary}</span>
          <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} />
        </button>
      </div>
      {open ? (
        <div className="v3-adv-step-body" id={`v3-adv-step-${id}`} data-size="sm">
          {children}
        </div>
      ) : null}
    </li>
  );
};

export const InOut = ({ gets, gives }: { gets: string; gives: string }) => {
  const t = useT();
  return (
    <dl className="v3-adv-inout">
      <div>
        <dt>{t('v3Advanced.in')}</dt>
        <dd>{gets}</dd>
      </div>
      <div>
        <dt>{t('v3Advanced.out')}</dt>
        <dd>{gives}</dd>
      </div>
    </dl>
  );
};
