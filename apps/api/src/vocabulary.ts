import type { QueryVocabulary } from '@genai/strategy-agent-loop';

export const platformVocabulary: QueryVocabulary = {
  metrics: ['årsverk', 'ansatte', 'stillinger', 'employees', 'fte'],
  documentFamilies: [
    { name: 'årsrapport', terms: ['årsrapport', 'annual report'] },
    { name: 'tildelingsbrev', terms: ['tildelingsbrev', 'allocation letter'] },
  ],
  countedFamily: 'årsrapport',
  datedTerms: ['årsrapport', 'annual report'],
  organisations: ['digdir', 'digitaliseringsdirektoratet'],
  wholeOrganisationTerms: ['konsern', 'group', 'hele virksomheten'],
  qualifiers: ['utførte', 'avtalte', 'faste', 'midlertidige'],
  norwegianWords: ['årsverk', 'ansatte', 'årsmelding', 'årsrapport'],
  expansions: [
    {
      term: 'årsverk',
      alternatives: ['utførte årsverk', 'antall ansatte', 'fte', 'full-time equivalents'],
    },
    { term: 'ansatte', alternatives: ['bemanning', 'employees', 'staff'] },
    { term: 'årsrapport', alternatives: ['årsmelding', 'annual report'] },
    { term: 'årsmelding', alternatives: ['årsrapport', 'annual report'] },
    { term: 'rapport', alternatives: ['report'] },
    { term: 'forskrift', alternatives: ['regulation'] },
    { term: 'veileder', alternatives: ['guidance'] },
  ],
};
