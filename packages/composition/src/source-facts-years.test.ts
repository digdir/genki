import type { DocumentsRequest, FilterValue, KnowledgePort } from '@genai/port-knowledge';
import { sourceFacts, type FactSource } from '@genai/retrieval';
import {
  collectCardFacts,
  runSourceFacts,
  serviceCardText,
  type AgentRetrieval,
} from '@genai/strategy-agent-loop';
import { describe, expect, it } from 'vitest';

interface Doc {
  id: string;
  concerned_years: number[];
}

const span = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

// One document that concerns 2000 to 2100 and one from 1995: 102 distinct years, more than the 50 kept.
const docs: Doc[] = [
  { id: 'klimaplan', concerned_years: span(2000, 2100) },
  { id: 'arsrapport-1995', concerned_years: [1995] },
];

const kudos = (): KnowledgePort => {
  const within = (filters?: Record<string, FilterValue>) =>
    docs.filter((d) => {
      const years = filters?.concerned_years as number[] | undefined;
      return !years || years.some((y) => d.concerned_years.includes(y));
    });
  const unused = () => Promise.reject(new Error('not used'));
  return {
    info: () => ({
      id: 'digdir/kudos',
      residency: 'norway',
      filters: { concerned_years: 'multiselect' },
      profiles: [],
      capabilities: ['facets', 'filter.multiselect'],
    }),
    search: unused,
    searchMany: unused,
    fetch: unused,
    range: unused,
    facets: async (fields, filters) => {
      const counts = new Map<string, number>();
      for (const d of within(filters))
        for (const y of d.concerned_years) counts.set(String(y), (counts.get(String(y)) ?? 0) + 1);
      return Object.fromEntries(
        fields.map((f) => [f, [...counts].map(([value, count]) => ({ value, count }))]),
      );
    },
    documents: async (request: DocumentsRequest) => {
      const found = within(request.filters);
      return {
        documents: found.slice(0, request.limit ?? 100).map((d) => ({ id: d.id, fields: {} })),
        found: found.length,
      };
    },
  };
};

const source: FactSource = {
  id: 'digdir/kudos',
  name: 'Kudos',
  knowledge: kudos(),
  valueTypes: { concerned_years: 'integer' },
};

const now = () => new Date('2026-12-14T10:00:00Z');

// The retrieval the runtime builds: the card and the tool read source facts through the same wiring.
const retrieval = {
  sourceFacts: (request, signal) => sourceFacts([source], undefined, request, signal, now),
  filterFields: async () => [
    { field: 'concerned_years', type: 'multiselect', valueType: 'integer' as const },
  ],
} as Pick<AgentRetrieval, 'sourceFacts' | 'filterFields'> as AgentRetrieval;

const signal = new AbortController().signal;

describe('the year span from source facts', () => {
  it('the card gives the year span of the whole facet, not of the 50 highest years', async () => {
    const facts = await collectCardFacts(retrieval, signal);
    const text = serviceCardText({
      ...facts,
      name: 'Kunnskapsassistenten',
      searchable: true,
      languages: ['nb'],
      filtered: false,
      today: now(),
    });

    expect(text).toContain('concerned_years from 1995 to 2100');
    expect(text).not.toContain('from 2051');
  });

  it('source_facts reports the year span of the whole facet', async () => {
    const result = await runSourceFacts(retrieval, { newest: 0, max_values: 50 }, signal);
    const [report] = JSON.parse(result.text ?? '[]') as {
      year_span?: unknown;
      filter_values: Record<string, unknown[]>;
    }[];

    expect(report?.filter_values.concerned_years).toHaveLength(50);
    expect(report?.year_span).toEqual({ from: '1995', to: '2100' });
  });
});
