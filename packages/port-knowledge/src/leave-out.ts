import { capabilitiesOf, kindsOf } from './port.js';
import type { FilterClause, FilterValue, Hit, KnowledgePort } from './port.js';
import { filterFits } from './router.js';

export interface LeaveOutOptions {
  /** The field that names a document by its id, as `scopeToDocument` takes it. */
  field?: string;
}

const isAll = (value: FilterValue): value is { all: FilterClause[] } =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && 'all' in value;

/** Adds a clause to a field's filter, so the field keeps what it kept and loses what the clause leaves out. */
const alongside = (existing: FilterValue | undefined, clause: FilterClause): FilterValue => {
  if (existing === undefined) return clause;
  return { all: isAll(existing) ? [...existing.all, clause] : [existing, clause] };
};

/** Leaves documents out of a port's searches, fetches, ranges, facets and listings, by a `not` filter on the id field and by their hits. */
export const leaveOutDocuments = (
  port: KnowledgePort,
  documents: string[],
  options: LeaveOutOptions = {},
): KnowledgePort => {
  if (documents.length === 0) return port;
  const field = options.field ?? 'doc_num';
  const out = new Set(documents);
  const clause: FilterClause = { not: [...out] };
  const info = port.info();
  const kind = info.filters[field];
  const filtered =
    kind !== undefined &&
    filterFits(kind, clause) &&
    kindsOf(kind).includes('multiselect') &&
    capabilitiesOf(info).includes('filter.multiselect');

  const withLeftOut = (filters: Record<string, FilterValue> | undefined) =>
    filtered ? { ...filters, [field]: alongside(filters?.[field], clause) } : filters;
  const narrowed = <R extends { filters?: Record<string, FilterValue> }>(request: R): R => {
    const filters = withLeftOut(request.filters);
    return filters ? { ...request, filters } : request;
  };
  const kept = (hit: Hit) => hit.document === undefined || !out.has(hit.document);
  const documentsOf = port.documents?.bind(port);

  return {
    ...port,
    info: () => port.info(),
    search: async (request) => {
      const result = await port.search(narrowed(request));
      return { ...result, hits: result.hits.filter(kept) };
    },
    searchMany: async (requests) =>
      (await port.searchMany(requests.map(narrowed))).map((result) => ({
        ...result,
        hits: result.hits.filter(kept),
      })),
    fetch: async (ids) => (await port.fetch(ids)).filter(kept),
    range: async (document, from, to) => (out.has(document) ? [] : port.range(document, from, to)),
    facets: (fields, filters) => port.facets(fields, withLeftOut(filters)),
    ...(documentsOf
      ? {
          documents: async (request) => {
            const page = await documentsOf({
              ...narrowed(request),
              ...(request.ids ? { ids: request.ids.filter((id) => !out.has(id)) } : {}),
            });
            return { ...page, documents: page.documents.filter((d) => !out.has(d.id)) };
          },
        }
      : {}),
  };
};
