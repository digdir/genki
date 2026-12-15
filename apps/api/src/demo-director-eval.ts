import { demoScrubbedWords } from '@genai/contracts';
import type { DemoApp, DemoSpec } from './demos.js';

export interface EvalBrief {
  id: string;
  app: DemoApp;
  minutes: number;
  brief: string;
}

export const evalBriefs: readonly EvalBrief[] = [
  {
    id: 'walkthrough',
    app: 'portal',
    minutes: 4,
    brief:
      'Lag en film om genki for offentlige virksomheter som vurderer å lage en KI-tjeneste. Begynn med problemet: hver virksomhet bygger innlogging, logging, avtaler og drift på nytt. Vis plattformen i sin helhet med én eksempeltjeneste, Rapportassistenten: oversikt, oppsett, dokumenter, modeller, katalogen, prøveområdet, kvalitet før publisering, historikk, logg og hvor folk møter tjenesten. Avslutt med hvor langt plattformen har kommet, på en tavle med bygget, i test nå og på vei, og hvor de kommer i gang.',
  },
  {
    id: 'new-service',
    app: 'portal',
    minutes: 1.5,
    brief:
      'Lag en film for virksomheter om hvordan de lager en ny tjeneste og prøver den før noen andre får tilgang. Vis Ny tjeneste, hvor dere beskriver formål og målgruppe, valg av dokumentsamling, og et spørsmål i Prøveområdet med svar og kilder. Bruk en oppdiktet eksempeltjeneste som svarer innbyggere om byggesaker.',
  },
  {
    id: 'model-quality',
    app: 'console',
    minutes: 1,
    brief:
      'Lag en kort film for operatører om hvordan en ny språkmodell testes før den slippes til virksomhetene. Vis Modeller, kvalitetsmatrisen med anslått kostnad og resultat per testsett, og hva som skjer når et testsett faller for mye. Avslutt med hvor operatøren finner kvaliteten for alle tjenester.',
  },
];

export const fluffWords = [
  'revolusjonerende',
  'banebrytende',
  'sømløs',
  'enkelt og greit',
  'kraftig',
  'kraftfull',
  'fantastisk',
  'unik',
  'verdensklasse',
  'enestående',
  'utrolig',
  'magisk',
  'game changer',
  'neste generasjon',
  'beste',
  'raskeste',
  'smartest',
  'enkleste',
  'fremtidens',
  'skreddersydd',
  'helhetlig løsning',
  'innovativ',
  'superenkelt',
  'effektivisere',
  'verdiskaping',
  'spennende',
];

const problemWords = [
  'dyrt',
  'tid',
  'vanskelig',
  'samme',
  'problem',
  'mangler',
  'feil',
  'risiko',
  'trygt',
  'på nytt',
  'hver',
];

type Step = DemoSpec['steps'][number];

const wordsOf = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

const textsOf = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(textsOf)
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(textsOf)
        : [];

const hasWord = (text: string, word: string) =>
  new RegExp(`(^|[^a-zæøå])${word.replace(/ /g, '\\s+')}`, 'i').test(text);

const screenRuns = (steps: readonly Step[]) => {
  const runs: Step[][] = [];
  let current: Step[] | undefined;
  for (const step of steps) {
    if (step.scene) {
      current = step.scene.template === 'screen' ? [step] : undefined;
      if (current) runs.push(current);
    } else current?.push(step);
  }
  return runs;
};

export interface TraitScore {
  trait: string;
  pass: boolean;
  detail: string;
}

export const scoreFilm = (spec: Pick<DemoSpec, 'steps'>, brief: EvalBrief): TraitScore[] => {
  const steps = spec.steps;
  const says = steps.map((s) => s.say);
  const words = says.map(wordsOf);
  const total = words.reduce((a, b) => a + b, 0);
  const seconds = total / (100 / 60);
  const screens = steps.filter((s) => s.scene?.template === 'screen');
  const questions = screens.filter((s) => s.scene?.template === 'screen' && s.scene.question);
  const chapters = steps.filter((s) => s.chapter);
  const runs = screenRuns(steps);
  const ringed = runs.filter((run) => run.some((s) => s.focus));
  const last = steps.at(-1);
  const opening = steps.slice(0, 2);
  const allText = steps.flatMap((s) => [s.say, ...textsOf(s.scene)]);
  const fluff = fluffWords.filter((w) => allText.some((t) => hasWord(t, w)));
  const scrubbed = demoScrubbedWords.filter((w) => allText.some((t) => hasWord(t, w)));
  const wantsBoard = /hvor langt|status|på vei/i.test(brief.brief);
  const board = steps.find((s) => s.scene?.template === 'board');
  const consecutiveQuestions = screens.some(
    (s, i) =>
      i > 0 &&
      s.scene?.template === 'screen' &&
      s.scene.question &&
      screens[i - 1]?.scene?.template === 'screen' &&
      (screens[i - 1]?.scene as { question?: string }).question &&
      steps.indexOf(s) - steps.indexOf(screens[i - 1] as Step) === 1,
  );
  const [low, high] = brief.minutes * 60 <= 90 ? [1, 1] : [2, 4];
  const perMinute = total / brief.minutes;
  return [
    {
      trait: 'hook',
      pass:
        opening.some(
          (s) =>
            (!s.page || (s.scene && s.scene.template !== 'screen')) &&
            (problemWords.some((w) => hasWord(s.say, w)) || s.say.trim().endsWith('?')),
        ) && !opening.some((s) => hasWord(s.say, 'genki')),
      detail: opening.map((s) => s.say).join(' / '),
    },
    {
      trait: 'question cards',
      pass:
        (seconds <= 60 || questions.length >= 1) &&
        questions.length <= Math.max(1, Math.ceil(screens.length / 2)) &&
        !consecutiveQuestions,
      detail: `${questions.length} of ${screens.length} screen scenes`,
    },
    {
      trait: 'chapters',
      pass:
        chapters.length >= low &&
        chapters.length <= high &&
        chapters.every((s) => (s.chapter ?? '').length <= 60 && !s.chapter?.endsWith('.')),
      detail: `${chapters.length} chapters (${low} to ${high})`,
    },
    {
      trait: 'line length',
      pass:
        median(words) >= 8 &&
        median(words) <= 14 &&
        words.filter((w) => w <= 16).length >= 0.85 * words.length &&
        words.every((w) => w <= 30),
      detail: `median ${median(words)} words, longest ${Math.max(...words)}`,
    },
    {
      trait: 'pace',
      pass: perMinute >= 80 && perMinute <= 120,
      detail: `${Math.round(perMinute)} words per target minute`,
    },
    {
      trait: 'rings',
      pass:
        runs.length > 0 &&
        ringed.length >= 0.6 * runs.length &&
        steps.every((s) => s.focus?.[0] !== 'css'),
      detail: `${ringed.length} of ${runs.length} screen scenes have a ring`,
    },
    {
      trait: 'close',
      pass:
        last?.scene?.template === 'close' &&
        Boolean(last.scene.address) &&
        !says.some((s) => /https?:|www\./i.test(s)),
      detail: last?.scene?.template ?? 'no scene',
    },
    {
      trait: 'board and tone',
      pass:
        (!wantsBoard ||
          (board?.scene?.template === 'board' &&
            board.scene.columns.length >= 2 &&
            new Set(board.scene.columns.map((c) => c.mark)).size === board.scene.columns.length)) &&
        fluff.length === 0 &&
        scrubbed.length === 0 &&
        !says.some((s) => s.includes('!')),
      detail: [...fluff, ...scrubbed].join(', ') || (wantsBoard ? 'board' : 'no board asked'),
    },
  ];
};

export const scoreOf = (traits: readonly TraitScore[]) => traits.filter((t) => t.pass).length;
