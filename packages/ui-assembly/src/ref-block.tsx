import type { BlockData } from '@genai/contracts/block-fields';
import type { TemplateSlotFills } from '@genai/contracts/block-template';
import type { BlockState, RefBlockPayload } from '@genai/contracts/blocks';
import { pickReads } from './block-data.js';
import { BlockPlaceholder } from './block-placeholder.js';
import type { BlockEventHandlers } from './bridge.js';
import { CodeBlock } from './code-block.js';
import type { DeclarativeBlockProps } from './declarative-block.js';
import { lazy, Suspense } from 'react';

const DeclarativeBlock = lazy(() =>
  import('./declarative-block.js').then(
    (m) => ({ default: m.DeclarativeBlock }),
    () => ({
      default: ({ payload, level }: DeclarativeBlockProps) => (
        <BlockPlaceholder blockRef={payload.ref} {...(level ? { level } : {})} />
      ),
    }),
  ),
);

export interface RefBlockProps {
  payload: RefBlockPayload;
  data: BlockData;
  state: BlockState;
  settings?: Record<string, boolean | string> | undefined;
  slots?: TemplateSlotFills | undefined;
  level?: 2 | 3 | undefined;
  locale?: 'nb' | 'nn' | 'en' | undefined;
  handlers?: BlockEventHandlers | undefined;
  host?: string | undefined;
}

/** A declarative or code block, given only the fields it reads. */
export const RefBlock = ({ payload, data, slots, ...rest }: RefBlockProps) => {
  const given = pickReads(data, payload.reads);
  return payload.tier === 'code' ? (
    <CodeBlock payload={payload} data={given} {...rest} />
  ) : (
    <Suspense fallback={null}>
      <DeclarativeBlock payload={payload} data={given} slots={slots} {...rest} />
    </Suspense>
  );
};
