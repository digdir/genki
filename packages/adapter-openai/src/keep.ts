export const keepField = 'genai_keep';

export const maxKept = 60;

export const readKeep = (
  body: Record<string, unknown>,
): { keep?: string[] } | { error: string } => {
  const raw = body[keepField];
  if (raw === undefined) return {};
  if (
    !Array.isArray(raw) ||
    raw.length > maxKept ||
    !raw.every((id) => typeof id === 'string' && id.trim() !== '' && id.length <= 200)
  )
    return { error: `\`${keepField}\` must be a list of at most ${maxKept} document ids.` };
  return raw.length ? { keep: [...new Set(raw as string[])] } : {};
};
