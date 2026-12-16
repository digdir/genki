import { describe, expect, it } from 'vitest';
import { matches, origins, type Entry } from './screens/catalogue/entries';
import { findWord, matchesWords, stem } from './word-search';

const kudos = 'Rapporter, tildelingsbrev, evalueringer og utredninger fra statlige virksomheter.';

describe('searching for a source by the words people type', () => {
  it('finds a text by a compound whose last part is a word of the text («årsrapport» finds «Rapporter»)', () => {
    expect(matchesWords('årsrapport', kudos)).toBe(true);
  });

  it('finds a text by another form of its words («rapport», «årsrapporter», «evaluering»)', () => {
    expect(matchesWords('rapport', kudos)).toBe(true);
    expect(matchesWords('årsrapporter', kudos)).toBe(true);
    expect(matchesWords('Evaluering', kudos)).toBe(true);
    expect(matchesWords('tildelingsbrevet', kudos)).toBe(true);
  });

  it('misses a text that holds none of the words', () => {
    expect(matchesWords('sykkel', kudos)).toBe(false);
    expect(matchesWords('årsrapport sykkel', kudos)).toBe(false);
  });

  it('does not let a short word of the text end every compound («og» does not make «katalog» hit)', () => {
    expect(matchesWords('katalog', kudos)).toBe(false);
    expect(matchesWords('persondata', 'Åpne data fra kommunene.')).toBe(false);
  });

  it('does not let a word form hit inside an unrelated word («helse» does not find «Helsingfors»)', () => {
    expect(matchesWords('helse', 'Møter i Helsingfors.')).toBe(false);
    expect(matchesWords('kommunene', 'Kommunikasjon og presse.')).toBe(false);
  });

  it('compares stems, so a common word of the text does not end a compound («modeller» does not find «eller»)', () => {
    expect(matchesWords('modeller', 'Spør eller søk.')).toBe(false);
    expect(matchesWords('deretter', 'Etter møtet.')).toBe(false);
    expect(matchesWords('nettsiden', 'Siden er ny.')).toBe(false);
  });

  it('does not let a stem of four letters end a compound («handlingsplan» does not find «Planer»)', () => {
    expect(matchesWords('handlingsplan', 'Planer og strategier.')).toBe(false);
  });

  it('finds a compound in the text by a word form of its last part («rapportene» finds «årsrapporter»)', () => {
    expect(matchesWords('rapportene', 'Alle årsrapporter fra 2025.')).toBe(true);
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

describe('matching a Katalog entry', () => {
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
