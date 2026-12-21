/** The answer fields an adapter knows: `true` takes any value, an object its fields, a one-item list its items'. */
export type KnownFields =
  true | Kinds | { readonly [key: string]: KnownFields } | readonly [KnownFields];

class Kinds {
  constructor(
    readonly key: string,
    readonly kinds: Readonly<Record<string, KnownFields>>,
  ) {}
}

/** Fields that depend on the item's kind, named by its `key` field; an item of another kind counts as one. */
export const byKind = (key: string, kinds: Readonly<Record<string, KnownFields>>): KnownFields =>
  new Kinds(key, kinds);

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
  if (known instanceof Kinds) {
    const kind = raw[known.key];
    const fields =
      typeof kind === 'string' && Object.hasOwn(known.kinds, kind) ? known.kinds[kind] : undefined;
    if (fields === undefined) return 1;
    return fields === true
      ? 0
      : unknownFields(
          raw,
          fields instanceof Kinds || Array.isArray(fields)
            ? fields
            : { ...fields, [known.key]: true },
        );
  }
  const fields = known as { readonly [key: string]: KnownFields };
  return Object.entries(raw).reduce<number>((n, [key, value]) => {
    if (value === undefined) return n;
    const inner = Object.hasOwn(fields, key) ? fields[key] : undefined;
    return n + (inner === undefined ? 1 : unknownFields(value, inner));
  }, 0);
};
