import { Chip } from '@digdir/designsystemet-react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';

export const refineAsks = ['shorter', 'longer', 'bullets', 'table'] as const;
export type RefineAsk = (typeof refineAsks)[number] | 'scope';

const labels = {
  shorter: 'answerActions.refineShorter',
  longer: 'answerActions.refineLonger',
  bullets: 'answerActions.refineBullets',
  table: 'answerActions.refineTable',
} as const;

export interface RefineChipsProps {
  /** The rewrite the person chose; `scope` comes with the document type to keep. */
  onRefine: (ask: RefineAsk, scope?: string) => void;
  /** A document type to narrow the answer to, as «Bare årsrapport»; from {@link refineScope}. */
  scope?: string | undefined;
  /** While an answer is coming, the chips wait. */
  disabled?: boolean | undefined;
  /** Designsystemet's `data-color` for the chips. Neutral unless given. */
  color?: string | undefined;
  className?: string | undefined;
}

/** The most common document type of an answer's sources, when they hold at least two types. */
export const refineScope = (
  sources: readonly { documentType?: string | undefined }[] | undefined,
): string | undefined => {
  const counts = new Map<string, number>();
  for (const source of sources ?? []) {
    const type = source.documentType?.trim();
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  if (counts.size < 2) return undefined;
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

/** One-tap rewrites of an answer from the sources it already read. */
export const RefineChips = ({
  onRefine,
  scope,
  disabled,
  color = 'neutral',
  className,
}: RefineChipsProps) => {
  const t = useT();
  return (
    <div
      aria-label={t('answerActions.refine')}
      className={classes('uib-refine-chips', className)}
      data-color={color}
      data-size="sm"
      role="group"
    >
      {refineAsks.map((ask) => (
        <Chip.Button disabled={disabled ?? false} key={ask} onClick={() => onRefine(ask)}>
          {t(labels[ask])}
        </Chip.Button>
      ))}
      {scope ? (
        <Chip.Button disabled={disabled ?? false} onClick={() => onRefine('scope', scope)}>
          {t('answerActions.refineScope', { type: scope.toLocaleLowerCase('nb') })}
        </Chip.Button>
      ) : null}
    </div>
  );
};
