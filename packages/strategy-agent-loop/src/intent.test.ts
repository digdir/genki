import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localKaConfig } from './harness.test-utils.js';
import { inferQueryIntent, plannedQueryBatch, queryExpansionTerms } from './intent.js';

const domainWords =
  /årsverk|ansatte|stillinger|årsrapport|årsmelding|tildelingsbrev|digdir|digitaliseringsdirektoratet|konsern|utførte|avtalte|midlertidige|bemanning|forskrift|veileder/i;

describe('query vocabulary', () => {
  it('the generic query code has no hardcoded Norwegian domain words', () => {
    const source = readFileSync(join(import.meta.dirname, 'intent.ts'), 'utf8');
    expect(source).not.toMatch(domainWords);
  });

  it('without a vocabulary, no metric, document family or domain expansion is guessed', () => {
    const q = 'Hvor mange årsverk hadde Digdir i 2023?';
    expect(inferQueryIntent(q, [])).toMatchObject({
      metric: null,
      'doc-family-preference': null,
      'scope-signals': ['year-bounded'],
    });
    expect(queryExpansionTerms(q)).toEqual(['eksakt tall', 'oppgitt', 'reported figure']);
  });

  it("Kunnskapsassistenten's vocabulary reproduces its query intent and planned searches", () => {
    const { vocabulary } = localKaConfig();
    const intent = (q: string) => inferQueryIntent(q, [], vocabulary);
    const batch = (q: string) => plannedQueryBatch(q, [], ['p'], [], vocabulary);

    expect(intent('Hvor mange årsverk hadde Digdir i 2023?')).toEqual({
      'answer-type': 'numeric-fact',
      entity: 'Digdir',
      'year-or-date': '2023',
      metric: 'årsverk',
      'doc-family-preference': 'årsrapport',
      'scope-signals': ['year-bounded', 'organization-bounded'],
    });
    expect(batch('Hvor mange årsverk hadde Digdir i 2023?')).toEqual([
      'p',
      'årsverk digdir 2023',
      'utførte årsverk digdir 2023',
      'digdir årsrapport 2023 årsverk',
      'digdir antall ansatte årsverk 2023',
      'digdir årsverk 2023 oppgitt tall',
    ]);
    expect(batch('How many employees did NAV have in 2022?')).toEqual([
      'p',
      'employees nav 2022',
      'nav 2022',
      'nav årsrapport 2022 employees',
      'nav employees 2022',
      'nav employees 2022 reported figure',
    ]);
    expect(intent('Hva står i tildelingsbrevet til Digitaliseringsdirektoratet for 2025?')).toEqual(
      {
        'answer-type': 'lookup',
        entity: 'Digitaliseringsdirektoratet',
        'year-or-date': '2025',
        metric: null,
        'doc-family-preference': 'tildelingsbrev',
        'scope-signals': ['year-bounded', 'organization-bounded'],
      },
    );
    expect(intent('Finn veileder om midlertidige stillinger i hele virksomheten')).toMatchObject({
      metric: 'stillinger',
      'scope-signals': ['group-scope', 'qualified-metric'],
    });
    expect(
      queryExpansionTerms(
        'Finn veileder om midlertidige stillinger i hele virksomheten',
        vocabulary,
      ),
    ).toEqual(['guidance']);
  });
});
