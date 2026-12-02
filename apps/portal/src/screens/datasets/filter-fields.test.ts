import { describe, expect, it } from 'vitest';
import { declaredFilters, filterChange, seenFields } from './filter-fields';

const doc = (fields: Record<string, unknown>) => ({
  id: 'd',
  fields,
  status: 'indexed' as const,
});

describe('dataset filter fields', () => {
  it('reads facets without declared filters as pick-several filters', () => {
    expect(declaredFilters({ facets: ['type', 'year'] })).toEqual({
      type: 'multiselect',
      year: 'multiselect',
    });
  });

  it('keeps declared filters over facets and leaves out values that are no filter kind', () => {
    expect(
      declaredFilters({
        facets: ['type'],
        filters: { year: 'range', type: ['select', 'text'], odd: { kind: 'x' } },
      }),
    ).toEqual({ type: ['select', 'text'], year: 'range' });
  });

  it('types a field as a number only when every value seen is a whole number', () => {
    expect(
      seenFields([doc({ year: 2024, unit: 'A', mixed: 3 }), doc({ year: [2025], mixed: 'x' })]),
    ).toEqual({ year: 'integer', unit: 'string', mixed: 'string' });
  });

  it('leaves out fields whose values are neither text nor numbers', () => {
    expect(seenFields([doc({ nested: { a: 1 }, flag: true })])).toEqual({});
  });

  it('makes pick filters facets and keeps the value types it had, adding whole numbers seen', () => {
    expect(
      filterChange(
        { valueTypes: { concerned_years: 'integer' } },
        { type: 'multiselect', year: 'range', unit: 'select' },
        { year: 'integer', unit: 'string' },
      ),
    ).toEqual({
      filters: { type: 'multiselect', year: 'range', unit: 'select' },
      facets: ['type', 'unit'],
      valueTypes: { concerned_years: 'integer', year: 'integer' },
    });
  });

  it('keeps the facets a dataset had for fields that are still filters', () => {
    expect(
      filterChange(
        { facets: ['year', 'gone'], filters: { year: 'range', gone: 'select' } },
        { year: 'range', type: 'select' },
        {},
      ).facets,
    ).toEqual(['year', 'type']);
  });
});
