import { describe, expect, it } from 'vitest';
import type { ParquetMapping } from '../../api/datasets';
import {
  blankPlace,
  columnProblems,
  locationOf,
  placeOf,
  shownFields,
  withShownFields,
} from './parquet-model';

const stored: ParquetMapping = {
  fields: {
    id: 'record_id',
    title: 'name',
    text: ['summary'],
    metadata: ['country', { column: 'region', as: 'area' }],
    constants: { source: 'every-ai-policy' },
  },
  filter: [{ column: 'country', op: 'neq', value: 'Atlantis' }],
  maxRows: 1000,
  lookups: [{ url: 'https://data.example/l.parquet', key: 'id', on: 'record_id', fields: ['x'] }],
};

describe('the Parquet column form', () => {
  it('the Parquet form keeps lookups and filter conditions it does not show', () => {
    const shown = { ...shownFields(stored), title: 'summary', text: ['name', 'summary'] };
    const saved = withShownFields(stored, shown);

    expect(saved.filter).toEqual(stored.filter);
    expect(saved.lookups).toEqual(stored.lookups);
    expect(saved.maxRows).toBe(1000);
    expect(saved.fields.constants).toEqual({ source: 'every-ai-policy' });
    expect(saved.fields.metadata).toEqual(['country', { column: 'region', as: 'area' }]);
    expect(saved.fields).toMatchObject({
      id: 'record_id',
      title: 'summary',
      text: ['name', 'summary'],
    });
  });

  it('drops a metadata column taken off, and leaves out an optional field set to none', () => {
    const saved = withShownFields(stored, {
      ...shownFields(stored),
      metadata: ['region'],
      url: '',
      year: 'published',
    });
    expect(saved.fields.metadata).toEqual([{ column: 'region', as: 'area' }]);
    expect(saved.fields).not.toHaveProperty('url');
    expect(saved.fields.year).toBe('published');
  });

  it("names every chosen column the file's footer does not list", () => {
    const shown = { ...shownFields(stored), title: 'titel' };
    expect(columnProblems(shown, ['record_id', 'name', 'summary', 'country'], 20)).toMatchObject({
      title: 'titel',
      metadata: ['region'],
    });
  });

  it('needs an id, a title and 1 to the most text columns', () => {
    const none = shownFields(undefined);
    expect(columnProblems(none, ['a'], 20)).toMatchObject({
      required: ['id', 'title', 'text'],
    });
    const many = { ...none, id: 'a', title: 'a', text: ['a', 'a', 'a'] };
    expect(columnProblems(many, ['a'], 2).tooManyText).toBe(true);
  });

  it('reads a Hugging Face file, a shard pattern, an https URL or an uploaded file as the API takes it', () => {
    const hf = {
      ...blankPlace,
      hfDataset: 'kelkalot/every-ai-policy-ever',
      hfFile: 'data/records.parquet',
    };
    expect(locationOf(hf)).toEqual({
      kind: 'parquet',
      huggingface: { dataset: 'kelkalot/every-ai-policy-ever', file: 'data/records.parquet' },
    });
    expect(locationOf({ ...hf, hfFile: 'data/train-*.parquet' })).toEqual({
      kind: 'parquet',
      huggingface: {
        dataset: 'kelkalot/every-ai-policy-ever',
        table: 'every-ai-policy-ever',
        files: 'data/train-*.parquet',
      },
    });
    expect(locationOf({ ...blankPlace, way: 'url', url: ' https://x.example/a.parquet ' })).toEqual(
      {
        kind: 'parquet',
        url: 'https://x.example/a.parquet',
      },
    );
    expect(locationOf({ ...blankPlace, way: 'upload', upload: 'a.parquet' })).toEqual({
      kind: 'parquet',
      upload: { name: 'a.parquet' },
    });
    expect(placeOf(locationOf(hf))).toMatchObject({
      way: 'huggingface',
      hfFile: 'data/records.parquet',
    });
  });
});
