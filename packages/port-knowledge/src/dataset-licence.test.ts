import { describe, expect, it } from 'vitest';
import { datasetLicence, datasetSourceOwner } from './catalog.js';

const nlod = 'https://data.norge.no/nlod/no/2.0';
const ccBy = 'https://creativecommons.org/licenses/by/4.0/';

describe('a dataset licence', () => {
  it('a licence is licensed with an address, terms with an address and a note, or unknown with a note; anything else is refused', () => {
    const ok = [
      { status: 'licensed', url: nlod },
      { status: 'licensed', url: nlod, note: 'Versjon spurt om' },
      { status: 'terms', url: 'https://kudos.dfo.no/apne-data', note: 'Kalt åpne data' },
      { status: 'unknown', note: 'Spurt 10. des.' },
    ];
    const refused = [
      { status: 'licensed' },
      { status: 'licensed', url: 'not an address' },
      { status: 'licensed', url: 'ftp://example.no/licence' },
      { status: 'terms', url: 'https://kudos.dfo.no/apne-data' },
      { status: 'terms', note: 'Kalt åpne data' },
      { status: 'unknown' },
      { status: 'unknown', note: '  ' },
      { status: 'unknown', note: 'Spurt', url: nlod },
      { status: 'known', url: nlod },
      { status: 'licensed', url: nlod, extra: true },
      'NLOD 2.0',
    ];

    expect(ok.map((l) => datasetLicence.safeParse(l).success)).toEqual(ok.map(() => true));
    expect(refused.map((l) => datasetLicence.safeParse(l).success)).toEqual(
      refused.map(() => false),
    );
  });

  it('a credit needs bokmål text; English is optional', () => {
    const withCredit = (credit: unknown) =>
      datasetLicence.safeParse({ status: 'licensed', url: nlod, credit }).success;

    expect(withCredit({ text: { nb: 'Kilde: Stortinget' } })).toBe(true);
    expect(withCredit({ text: { nb: 'Kilde: Stortinget', en: 'Source: Stortinget' } })).toBe(true);
    expect(withCredit({ text: { en: 'Source: Stortinget' } })).toBe(false);
    expect(withCredit({ text: { nb: '' } })).toBe(false);
    expect(
      withCredit({ text: { nb: 'Kilde' }, licence: nlod, url: 'https://data.stortinget.no' }),
    ).toBe(true);
  });

  it("a source owner's organisation number must pass the mod 11 check", () => {
    expect(
      datasetSourceOwner.safeParse({ name: 'Datatilsynet', orgNumber: '974761467' }).success,
    ).toBe(true);
    expect(
      datasetSourceOwner.safeParse({ name: 'Datatilsynet', orgNumber: '974761468' }).success,
    ).toBe(false);
    expect(
      datasetSourceOwner.safeParse({ name: 'Datatilsynet', orgNumber: '97476146' }).success,
    ).toBe(false);
    expect(
      datasetSourceOwner.safeParse({ name: 'Publications Office of the European Union' }).success,
    ).toBe(true);
    expect(datasetSourceOwner.safeParse({ orgNumber: '974761467' }).success).toBe(false);
  });

  it('every licence case from 1283, 1285, 1287, 1288, 1307, 1581, 1594 and 1595 can be written as its issue states it', () => {
    const cases = {
      '1283 CELLAR, CC BY 4.0': {
        status: 'licensed',
        url: ccBy,
        credit: { text: { nb: '© European Union, https://eur-lex.europa.eu/' } },
      },
      '1285 Stortinget, NLOD 2.0, version asked': {
        status: 'licensed',
        url: nlod,
        note: 'Stortingets vilkår sier NLOD uten versjon; versjonen er spurt om skriftlig',
        credit: {
          text: {
            nb: 'Kilde: Stortinget, data.stortinget.no. Lisens: Norsk lisens for offentlige data (NLOD) 2.0.',
          },
        },
      },
      '1287 Datatilsynet, unknown, asked': {
        status: 'unknown',
        note: 'Ukjent, spurt Datatilsynet 10. des.',
      },
      '1288 ki.norge.no, unknown': { status: 'unknown', note: 'Ingen lisens oppgitt på sidene' },
      '1307 EØS notes, unknown, asked': { status: 'unknown', note: 'Ukjent, spurt om lisens' },
      '1581 OECD, unknown, asked': {
        status: 'unknown',
        note: 'Ukjent, spurt OECD om lov til å hente',
      },
      '1594 and 1595 regjeringen.no, NLOD 2.0 with its credit': {
        status: 'licensed',
        url: nlod,
        credit: {
          text: {
            nb: 'Inneholder data under Norsk lisens for offentlige data (NLOD) tilgjengeliggjort av regjeringen.no',
          },
          url: 'https://data.regjeringen.no/lisens',
        },
      },
      'Kudos, terms without a named licence': {
        status: 'terms',
        url: 'https://kudos.dfo.no/apne-data',
        note: 'Kudos kaller dokumentene offentlige og tilbudt som åpne data; ingen lisens er navngitt',
      },
    };

    for (const [name, licence] of Object.entries(cases))
      expect(datasetLicence.safeParse(licence).success, name).toBe(true);
  });
});
