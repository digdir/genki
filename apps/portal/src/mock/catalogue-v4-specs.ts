import { f, type SectionSpec } from '../screens/catalogue-v4/field-model';
import type { CatItem } from './catalogue-v4';
import { authRefs } from './techniques';

export const specsFor = (item: CatItem): SectionSpec[] => {
  switch (item.kind) {
    case 'knowledge':
      return [
        {
          id: 'ingestion',
          title: 'Innlesing',
          special: 'sources',
          risky: true,
          fields: [
            f('ocr', 'Les tekst i bilder (OCR)', 'select', 'På', { options: ['På', 'Av'] }),
            f('language', 'Språk', 'select', 'Gjenkjenn selv', {
              options: ['Gjenkjenn selv', 'Bokmål', 'Nynorsk', 'Engelsk'],
            }),
            f('split', 'Deles opp i', 'select', 'Avsnitt (anbefalt)', {
              options: ['Avsnitt (anbefalt)', 'Sider', 'Fast lengde'],
            }),
            f('searchEngine', 'Søkemotor', 'select', 'Hybridsøk', {
              options: ['Hybridsøk', 'Ordsøk', 'Betydningssøk'],
            }),
            f('chunk', 'Lengde per del', 'number', '800', { advanced: true, unit: 'tegn' }),
            f('overlap', 'Overlapp', 'number', '100', { advanced: true, unit: 'tegn' }),
            f('refresh', 'Leses inn på nytt', 'select', 'Hver natt', {
              options: ['Hver natt', 'Hver time', 'Hver uke', 'Bare når noen laster opp'],
            }),
          ],
        },
        {
          id: 'metadata',
          title: 'Metadata og filtre',
          fields: [
            f('fields', 'Felt', 'text', 'tittel, dato, avdeling'),
            f('filters', 'Kan filtreres på', 'text', 'dato, avdeling'),
          ],
        },
        { id: 'docs', title: 'Dokumenter', special: 'docs', fields: [] },
      ];
    case 'tool':
      return [
        {
          id: 'connection',
          title: 'Tilkobling',
          risky: true,
          fields: [
            f('endpoint', 'Adresse', 'url', 'https://api.testetaten.example.no/'),
            f('auth', 'Innlogging', 'select', authRefs[0] ?? '', { options: authRefs }),
          ],
        },
        {
          id: 'ops',
          title: 'Operasjoner',
          special: 'ops',
          risky: true,
          fields: [f('opsOff', 'Slått av', 'text', '')],
        },
        {
          id: 'limits',
          title: 'Grenser',
          fields: [
            f('perMinute', 'Kall per minutt', 'number', '60'),
            f('perRun', 'Kall per kjøring', 'number', '5'),
          ],
        },
      ];
    case 'model':
      return [
        {
          id: 'endpoint',
          title: 'Tilkobling',
          risky: true,
          fields: [
            f('url', 'Adresse', 'url', 'https://ai-gateway.testetaten.example.no/v1'),
            f('deployment', 'Utrulling', 'text', 'borealis-27b-instruct'),
            f('where', 'Data behandles i', 'select', 'Norge', {
              options: ['Norge', 'EU/EØS', 'Utenfor EU/EØS'],
            }),
          ],
        },
        {
          id: 'price',
          title: 'Pris',
          fields: [
            f('priceIn', 'Inn', 'number', '0.02', { unit: 'kr per 1000 tokens' }),
            f('priceOut', 'Ut', 'number', '0.06', { unit: 'kr per 1000 tokens' }),
          ],
        },
        {
          id: 'defaults',
          title: 'Standardvalg',
          risky: true,
          fields: [
            f('temperature', 'Temperatur', 'number', '0.2'),
            f('maxTokens', 'Maks tokens i svaret', 'number', '1200'),
          ],
        },
      ];
    case 'instruction':
      return [
        {
          id: 'text',
          title: 'Tekst',
          special: 'text',
          risky: true,
          fields: [
            f(
              'text',
              'Tekst',
              'long',
              'Svar kort og på klarspråk. Vis alltid til kilden.\n\nBruk {{tjeneste}} som navn på tjenesten.',
            ),
          ],
        },
      ];
    case 'rule':
      return [
        {
          id: 'rule',
          title: 'Regel',
          risky: true,
          fields: [
            f('when', 'Når', 'select', 'Før svaret vises', {
              options: ['Før modellen', 'Før svaret vises', 'Etter svaret'],
            }),
            f('threshold', 'Terskel', 'number', '0.8'),
            f('action', 'Når den slår til', 'select', 'Stopper svaret', {
              options: ['Stopper svaret', 'Merker svaret', 'Sender til et menneske', 'Logger'],
            }),
            f('message', 'Melding til brukeren', 'text', 'Dette kan jeg ikke svare på.'),
          ],
        },
      ];
    case 'testset':
      return [
        { id: 'cases', title: 'Spørsmål', special: 'cases', fields: [] },
        {
          id: 'gate',
          title: 'Krav',
          fields: [
            f('repeats', 'Gjentakelser', 'number', '3'),
            f('gate', 'Port', 'text', 'Støtte i kildene synker ikke'),
          ],
        },
      ];
    default:
      return [];
  }
};
