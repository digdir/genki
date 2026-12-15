import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { inferQueryIntent, plannedQueryBatch } from '@genai/strategy-agent-loop';
import { platformVocabulary } from './vocabulary.js';

const today = [
  {
    q: 'Hvor mange årsverk hadde Digdir i 2023?',
    intent: {
      'answer-type': 'numeric-fact',
      entity: 'Digdir',
      'year-or-date': '2023',
      metric: 'årsverk',
      'doc-family-preference': 'årsrapport',
      'scope-signals': ['year-bounded', 'organization-bounded'],
    },
    batch: [
      'p',
      'årsverk digdir 2023',
      'utførte årsverk digdir 2023',
      'digdir årsrapport 2023 årsverk',
      'digdir antall ansatte årsverk 2023',
      'digdir årsverk 2023 oppgitt tall',
    ],
  },
  {
    q: 'Hvor mange ansatte har Skatteetaten?',
    intent: {
      'answer-type': 'numeric-fact',
      entity: 'Skatteetaten',
      'year-or-date': null,
      metric: 'ansatte',
      'doc-family-preference': null,
      'scope-signals': [],
    },
    batch: [
      'p',
      'ansatte skatteetaten',
      'bemanning skatteetaten',
      'skatteetaten ansatte',
      'skatteetaten employees ansatte',
      'skatteetaten ansatte oppgitt tall',
    ],
  },
  {
    q: 'How many employees did NAV have in 2022?',
    intent: {
      'answer-type': 'numeric-fact',
      entity: 'NAV',
      'year-or-date': '2022',
      metric: 'employees',
      'doc-family-preference': 'årsrapport',
      'scope-signals': ['year-bounded', 'time-specific'],
    },
    batch: [
      'p',
      'employees nav 2022',
      'nav 2022',
      'nav årsrapport 2022 employees',
      'nav employees 2022',
      'nav employees 2022 reported figure',
    ],
  },
  {
    q: 'Hva er antall stillinger i konsernet?',
    intent: {
      'answer-type': 'numeric-fact',
      entity: null,
      'year-or-date': null,
      metric: 'stillinger',
      'doc-family-preference': null,
      'scope-signals': ['group-scope'],
    },
    batch: ['p', 'stillinger', 'stillinger reported figure'],
  },
  {
    q: 'Sammenlign fte for Digdir og Brreg 2024',
    intent: {
      'answer-type': 'comparison',
      entity: 'Digdir Brreg',
      'year-or-date': '2024',
      metric: 'fte',
      'doc-family-preference': 'årsrapport',
      'scope-signals': ['year-bounded', 'organization-bounded'],
    },
    batch: [
      'p',
      'fte digdir brreg 2024',
      'digdir brreg 2024',
      'digdir brreg årsrapport 2024 fte',
      'digdir brreg fte 2024',
    ],
  },
  {
    q: 'Hva står i tildelingsbrevet til Digitaliseringsdirektoratet for 2025?',
    intent: {
      'answer-type': 'lookup',
      entity: 'Digitaliseringsdirektoratet',
      'year-or-date': '2025',
      metric: null,
      'doc-family-preference': 'tildelingsbrev',
      'scope-signals': ['year-bounded', 'organization-bounded'],
    },
    batch: [
      'p',
      'digitaliseringsdirektoratet 2025',
      'årsrapport digitaliseringsdirektoratet 2025',
      'digitaliseringsdirektoratet tildelingsbrev 2025',
      'digitaliseringsdirektoratet annual report 2025',
    ],
  },
  {
    q: 'Hva sier årsrapporten om utførte årsverk?',
    intent: {
      'answer-type': 'lookup',
      entity: null,
      'year-or-date': null,
      metric: 'årsverk',
      'doc-family-preference': 'årsrapport',
      'scope-signals': ['qualified-metric'],
    },
    batch: ['p', 'årsverk', 'utførte årsverk', 'årsrapport årsverk', 'antall ansatte årsverk'],
  },
  {
    q: 'What does the annual report say about the allocation letter?',
    intent: {
      'answer-type': 'lookup',
      entity: null,
      'year-or-date': null,
      metric: null,
      'doc-family-preference': 'årsrapport',
      'scope-signals': [],
    },
    batch: ['p', 'årsrapport'],
  },
  {
    q: 'Hvorfor økte ventetiden på telefon?',
    intent: {
      'answer-type': 'explanation',
      entity: null,
      'year-or-date': null,
      metric: null,
      'doc-family-preference': null,
      'scope-signals': [],
    },
    batch: ['p'],
  },
  {
    q: 'Hva er en forskrift?',
    intent: {
      'answer-type': 'definition',
      entity: null,
      'year-or-date': null,
      metric: null,
      'doc-family-preference': null,
      'scope-signals': [],
    },
    batch: ['p', 'regulation'],
  },
  {
    q: 'Finn veileder om midlertidige stillinger i hele virksomheten',
    intent: {
      'answer-type': 'lookup',
      entity: null,
      'year-or-date': null,
      metric: 'stillinger',
      'doc-family-preference': null,
      'scope-signals': ['group-scope', 'qualified-metric'],
    },
    batch: ['p', 'stillinger'],
  },
  {
    q: 'Når ble årsmelding publisert?',
    intent: {
      'answer-type': 'lookup',
      entity: null,
      'year-or-date': null,
      metric: null,
      'doc-family-preference': null,
      'scope-signals': [],
    },
    batch: ['p', 'årsrapport', 'annual report'],
  },
];

describe('the platform vocabulary', () => {
  it("a service without its own vocabulary keeps today's query intent and planned searches", () => {
    for (const { q, intent, batch } of today) {
      expect(inferQueryIntent(q, [], platformVocabulary), q).toEqual(intent);
      expect(plannedQueryBatch(q, [], ['p'], [], platformVocabulary), q).toEqual(batch);
    }
  });

  it('is the vocabulary Kunnskapsassistenten sets explicitly', () => {
    const ka = parseYaml(
      readFileSync(
        join(import.meta.dirname, '..', 'config', 'local', 'services', 'kunnskapsassistenten.yaml'),
        'utf8',
      ),
    ) as { spec: { strategy: { config: { vocabulary: unknown } } } };
    expect(ka.spec.strategy.config.vocabulary).toEqual(platformVocabulary);
  });
});
