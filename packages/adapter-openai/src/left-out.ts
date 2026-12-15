import { leftOutList, maxLeftOut, maxLeftOutId } from '@genai/contracts';

export const leftOutField = 'genai_left_out';

export const readLeftOut = (
  body: Record<string, unknown>,
): { leftOut?: string[] } | { error: string } => {
  const raw = body[leftOutField];
  if (raw === undefined) return {};
  const read = leftOutList(raw);
  if (!read.ok)
    return {
      error: `\`${leftOutField}\` must be a list of at most ${maxLeftOut} document ids of 1 to ${maxLeftOutId} characters.`,
    };
  return read.ids.length ? { leftOut: read.ids } : {};
};
