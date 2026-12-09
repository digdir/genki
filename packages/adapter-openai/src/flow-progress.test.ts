import { describe, expect, it } from 'vitest';
import { FlowProgress, maxFoundSources } from './app.js';

const started = (block: string, item?: number, items?: number) => ({
  kind: 'step',
  step: 's',
  action: 'block',
  block,
  status: 'started',
  ...(item === undefined ? {} : { item, items }),
});

describe('step flow progress on /v1', () => {
  it('names a started step in plain words in the language asked for', () => {
    expect(new FlowProgress('nb').step(started('retrieve@1'))).toEqual({
      stage: 'search',
      label: 'Søker i kildene',
    });
    expect(new FlowProgress('en').step(started('retrieve@1'))).toEqual({
      stage: 'search',
      label: 'Searching the sources',
    });
  });

  it('says how many documents the flow found', () => {
    const progress = new FlowProgress('nb');

    expect(progress.step({ kind: 'documents', count: 12 })).toEqual({
      stage: 'documents',
      label: 'Fant 12 dokumenter',
      count: 12,
    });
    expect(progress.step({ kind: 'documents', count: 1 })?.label).toBe('Fant 1 dokument');
  });

  it('says which filters the documents were found by, per dataset field, and drops what is not a list of words', () => {
    const progress = new FlowProgress('nb');

    expect(
      progress.step({
        kind: 'documents',
        count: 20,
        selection: {
          type: ['Evaluering'],
          concerned_years: ['2022', '2023', '2024'],
          orgs_long: [],
          bad: [{ not: 'text' }],
        },
      }),
    ).toEqual({
      stage: 'documents',
      label: 'Fant 20 dokumenter',
      count: 20,
      filters: { type: ['Evaluering'], concerned_years: ['2022', '2023', '2024'] },
    });
  });

  it('says which asked filter values were searched without a filter because the dataset did not know them', () => {
    expect(
      new FlowProgress('nb').step({
        kind: 'documents',
        count: 9,
        selection: { orgs_short: ['Digdir'] },
        unmatched: ['Ukjent etat'],
      }),
    ).toEqual({
      stage: 'documents',
      label: 'Fant 9 dokumenter · Ukjent etat søkt uten filter',
      count: 9,
      filters: { orgs_short: ['Digdir'] },
      unmatched: ['Ukjent etat'],
    });
    expect(
      new FlowProgress('en').step({ kind: 'documents', count: 1, unmatched: ['X'] })?.label,
    ).toBe('Found 1 document · X searched without filter');
  });

  it('counts the documents read in a loop in the order they start, whatever their place', () => {
    const progress = new FlowProgress('en');

    const first = progress.step(started('read-document@1', 2, 20));
    const second = progress.step(started('read-document@1', 0, 20));

    expect(first).toMatchObject({ stage: 'read', label: 'Reading document 1 of 20', item: 1 });
    expect(second).toMatchObject({ label: 'Reading document 2 of 20', item: 2, items: 20 });
  });

  it('gives the steps inside a loop no line of their own beside reading and rows', () => {
    const progress = new FlowProgress('nb');

    expect(progress.step(started('extract@1', 0, 3))).toBeUndefined();
    expect(progress.step(started('cell-check@1', 0, 3))).toBeUndefined();
  });

  it('passes each checked row on with its place in the list and the column labels', () => {
    const progress = new FlowProgress('nb');

    const frame = progress.step({
      kind: 'row',
      item: 4,
      items: 5,
      document: 'Årsrapport 4',
      columns: [{ nb: 'Mål', en: 'Goal' }],
      values: ['Mer deling'],
    });

    expect(frame).toEqual({
      stage: 'row',
      label: 'Sjekket 1 av 5 rader mot kildene',
      item: 1,
      items: 5,
      columns: [{ nb: 'Mål', en: 'Goal' }],
      row: { at: 4, document: 'Årsrapport 4', values: ['Mer deling'] },
    });
  });

  it('leaves notices it does not know to the other step members', () => {
    const progress = new FlowProgress('nb');

    expect(progress.step({ event: 'agent/iteration-started', iteration: 1 })).toBeUndefined();
    expect(progress.step({ ...started('retrieve@1'), status: 'done' })).toBeUndefined();
  });

  it('lists found documents as sources, only when new ones come, and only links that open', () => {
    const progress = new FlowProgress('nb');

    const first = progress.sources({
      kind: 'documents',
      documents: [
        { id: 'd1', title: 'Årsrapport', url: 'https://example.org/d1' },
        { id: 'd2', url: 'javascript:alert(1)' },
      ],
    });
    const again = progress.sources({ kind: 'documents', documents: [{ id: 'd1' }] });

    expect(first.map((s) => [s.document_id, s.title, s.url, s.excerpts])).toEqual([
      ['d1', 'Årsrapport', 'https://example.org/d1', []],
      ['d2', 'd2', undefined, []],
    ]);
    expect(first[0]).not.toHaveProperty('index');
    expect(again).toEqual([]);
  });

  it('lists at most twenty found documents', () => {
    const progress = new FlowProgress('nb');
    const documents = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}` }));

    expect(progress.sources({ kind: 'documents', documents })).toHaveLength(maxFoundSources);
    expect(maxFoundSources).toBe(20);
  });
});
