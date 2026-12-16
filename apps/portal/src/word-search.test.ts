import { describe, expect, it } from 'vitest';
import { matches, origins, type Entry } from './screens/catalogue/entries';
import { findWord, matchesQuery, stem } from './word-search';

const kudos = 'Rapporter, tildelingsbrev, evalueringer og utredninger fra statlige virksomheter.';

describe('searching for a source by the words people type', () => {
  it('finds a text by a compound whose last part is a word of the text («årsrapport» finds «Rapporter»)', () => {
    expect(matchesQuery('årsrapport', kudos)).toBe(true);
  });

  it('finds a text by another form of its words («rapport», «årsrapporter», «evaluering»)', () => {
    expect(matchesQuery('rapport', kudos)).toBe(true);
    expect(matchesQuery('årsrapporter', kudos)).toBe(true);
    expect(matchesQuery('Evaluering', kudos)).toBe(true);
    expect(matchesQuery('tildelingsbrevet', kudos)).toBe(true);
  });

  it('misses a text that holds none of the words', () => {
    expect(matchesQuery('sykkel', kudos)).toBe(false);
    expect(matchesQuery('årsrapport sykkel', kudos)).toBe(false);
  });

  it('does not let a short word of the text end every compound («og» does not make «katalog» hit)', () => {
    expect(matchesQuery('katalog', kudos)).toBe(false);
    expect(matchesQuery('persondata', 'Åpne data fra kommunene.')).toBe(false);
  });

  it('keeps short words whole when it strips an ending', () => {
    expect(stem('rapporter')).toBe('rapport');
    expect(stem('rapportene')).toBe('rapport');
    expect(stem('vaner')).toBe('vaner');
  });

  it('marks the word of the text that a compound hit', () => {
    expect(findWord('årsrapport', kudos)).toEqual({ at: 0, end: 'Rapporter'.length });
    expect(findWord('Rapport', kudos)).toEqual({ at: 0, end: 'rapport'.length });
  });
});

describe('searching Katalog', () => {
  const entry: Entry = {
    group: 'knowledge',
    kind: 'dataset',
    id: 'kudos',
    name: 'Kudos',
    line: kudos,
    origin: 'digdir',
    originName: 'Digdir',
    usedBy: [],
  };
  const search = (q: string) => matches(entry, { q, from: origins, mine: false });

  it('finds Kudos for «årsrapport», «rapport» and «årsrapporter», and not for an unrelated word', () => {
    expect(search('årsrapport')).toBe(true);
    expect(search('rapport')).toBe(true);
    expect(search('årsrapporter')).toBe(true);
    expect(search('sykkel')).toBe(false);
  });
});
