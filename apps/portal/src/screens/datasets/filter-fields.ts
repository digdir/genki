import type { DatasetDocument } from '../../api/datasets';

export const filterKinds = ['select', 'multiselect', 'range', 'text', 'boolean'] as const;
export type FilterKind = (typeof filterKinds)[number];
export type FieldFilter = FilterKind | FilterKind[];
export type ValueType = 'string' | 'integer';

export interface FilterView {
  facets?: string[];
  filters?: Record<string, unknown>;
  valueTypes?: Record<string, ValueType>;
}

const isKind = (value: unknown): value is FilterKind => filterKinds.includes(value as FilterKind);

const asFilter = (value: unknown): FieldFilter | undefined =>
  isKind(value)
    ? value
    : Array.isArray(value) && value.length > 0 && value.every(isKind)
      ? value
      : undefined;

export const sortedFilters = (filters: Record<string, FieldFilter>) =>
  Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));

export const declaredFilters = (view: FilterView): Record<string, FieldFilter> => {
  const declared = Object.entries(view.filters ?? {}).flatMap(([field, value]) => {
    const filter = asFilter(value);
    return filter ? [[field, filter] as const] : [];
  });
  return sortedFilters(
    declared.length > 0
      ? Object.fromEntries(declared)
      : Object.fromEntries((view.facets ?? []).map((f) => [f, 'multiselect' as const])),
  );
};

const typeOf = (value: unknown): ValueType | undefined => {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) return undefined;
  if (values.every((v) => typeof v === 'number' && Number.isInteger(v))) return 'integer';
  if (values.every((v) => typeof v === 'string' || typeof v === 'number')) return 'string';
  return undefined;
};

export const seenFields = (documents: DatasetDocument[]): Record<string, ValueType> => {
  const seen: Record<string, ValueType> = {};
  for (const doc of documents)
    for (const [field, value] of Object.entries(doc.fields)) {
      const type = typeOf(value);
      if (!type) continue;
      seen[field] = seen[field] === 'string' ? 'string' : type;
    }
  return seen;
};

const facetKinds: FilterKind[] = ['select', 'multiselect'];

export const filterChange = (
  view: FilterView,
  chosen: Record<string, FieldFilter>,
  seen: Record<string, ValueType>,
) => {
  const valueTypes = { ...(view.valueTypes ?? {}) };
  for (const field of Object.keys(chosen))
    if (!valueTypes[field] && seen[field] === 'integer') valueTypes[field] = 'integer';
  const kept = (view.facets ?? []).filter((field) => field in chosen);
  const listed = Object.entries(chosen)
    .filter(([, filter]) =>
      (Array.isArray(filter) ? filter : [filter]).some((k) => facetKinds.includes(k)),
    )
    .map(([field]) => field);
  return {
    filters: chosen,
    facets: [...new Set([...kept, ...listed])],
    ...(Object.keys(valueTypes).length ? { valueTypes } : {}),
  };
};
