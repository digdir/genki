import type { DroppedDocument, FilterField, FilterSelection } from '@genai/ui-blocks';
import { useState } from 'react';
import type { StepFrame } from './procedure.js';

export const droppedOf = (frame: StepFrame): DroppedDocument[] | undefined => {
  if (frame.stage !== 'screen' || !Array.isArray(frame.dropped)) return undefined;
  return frame.dropped.flatMap((raw: unknown) => {
    const d = raw as Partial<Record<keyof DroppedDocument, unknown>>;
    if (typeof d.id !== 'string' || !d.id) return [];
    return [
      {
        id: d.id,
        title: typeof d.title === 'string' && d.title ? d.title : d.id,
        ...(typeof d.url === 'string' && /^https?:\/\//i.test(d.url) ? { url: d.url } : {}),
        reason: typeof d.reason === 'string' ? d.reason : '',
      },
    ];
  });
};

export const filtersFound = (
  frame: StepFrame,
  fields: readonly FilterField[] | undefined,
): FilterSelection | undefined => {
  if (frame.stage !== 'documents' || typeof frame.filters !== 'object' || !frame.filters)
    return undefined;
  const given = frame.filters as Record<string, unknown>;
  const found = (fields ?? []).flatMap((field) => {
    const values = given[field.id];
    const kept = Array.isArray(values)
      ? values.filter((v): v is string => typeof v === 'string' && v !== '')
      : [];
    return kept.length ? [[field.id, kept] as const] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
};

export const useAddedBack = (thread: string | undefined) => {
  const [added, setAdded] = useState<{ thread: string | undefined; ids: readonly string[] }>({
    thread,
    ids: [],
  });
  const ids = added.thread === thread ? added.ids : [];
  return {
    ids,
    toggle: (document: DroppedDocument) =>
      setAdded({
        thread,
        ids: ids.includes(document.id)
          ? ids.filter((id) => id !== document.id)
          : [...ids, document.id],
      }),
    take: (): string[] => {
      if (ids.length) setAdded({ thread, ids: [] });
      return [...ids];
    },
  };
};
