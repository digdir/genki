import { Button, Paragraph } from '@digdir/designsystemet-react';
import { useState } from 'react';
import { classes } from '../dom.js';
import { useT } from './i18n.js';

export interface RememberedFact {
  id: string;
  text: string;
}

export interface MemoryLineProps {
  /** What the assistant saved from this answer's question. */
  memories: readonly RememberedFact[];
  /** «Angre»: forget the one just saved. */
  onUndo: (id: string) => void | Promise<void>;
  className?: string | undefined;
}

/** «Husket: … · Angre» under the answer that saved it; nothing when it saved nothing. */
export const MemoryLine = ({ memories, onUndo, className }: MemoryLineProps) => {
  const t = useT();
  const [undone, setUndone] = useState<ReadonlySet<string>>(new Set());
  if (memories.length === 0) return null;
  return (
    <div className={classes('uib-memory-line', className)}>
      {memories.map((memory) =>
        undone.has(memory.id) ? (
          <Paragraph data-size="xs" key={memory.id} role="status">
            {t('memory.forgotten')}
          </Paragraph>
        ) : (
          <Paragraph className="uib-memory-line-row" data-size="xs" key={memory.id}>
            <span>{t('memory.remembered', { text: memory.text })}</span>
            <Button
              aria-label={t('memory.undoLabel', { text: memory.text })}
              data-size="sm"
              onClick={() => {
                setUndone((was) => new Set([...was, memory.id]));
                void onUndo(memory.id);
              }}
              variant="tertiary"
            >
              {t('memory.undo')}
            </Button>
          </Paragraph>
        ),
      )}
    </div>
  );
};
