/** The answer fields an adapter knows: `true` takes any value, an object its fields, a one-item list its items'. */
export type KnownFields = true | { readonly [key: string]: KnownFields } | readonly [KnownFields];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** How many fields of a provider's answer the adapter does not know, counted as a descriptor's walk counts. */
export const unknownFields = (raw: unknown, known: KnownFields): number => {
  if (known === true) return 0;
  if (Array.isArray(known)) {
    const item = (known as readonly [KnownFields])[0];
    return Array.isArray(raw) ? raw.reduce<number>((n, v) => n + unknownFields(v, item), 0) : 0;
  }
  if (!isObject(raw)) return 0;
  const fields = known as { readonly [key: string]: KnownFields };
  return Object.entries(raw).reduce<number>((n, [key, value]) => {
    if (value === undefined) return n;
    const inner = Object.hasOwn(fields, key) ? fields[key] : undefined;
    return n + (inner === undefined ? 1 : unknownFields(value, inner));
  }, 0);
};
