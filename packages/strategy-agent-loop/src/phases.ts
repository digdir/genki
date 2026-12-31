import type { PhaseModel, StrategyPhase, UiText } from '@genai/contracts';

const text = (nb: string, en: string): UiText => ({ nb, en });

const primary: PhaseModel = { use: 'primary' };
const planner: PhaseModel = { use: 'planner', fallback: 'primary' };
const judge: PhaseModel = { use: 'judge', fallback: 'primary' };
const verifier: PhaseModel = { use: 'verifier', fallback: 'judge' };
const synthesis: PhaseModel = { use: 'synthesis', fallback: 'primary' };

export const agentLoopPhases: StrategyPhase[] = [
  {
    id: 'plan',
    title: text('Planlegg', 'Plan'),
    description: text(
      'Agenten lager en plan ut fra spørsmålet.',
      'The agent makes a plan from the question.',
    ),
    settings: [
      'instructions',
      'promptSections.role',
      'promptSections.workflow',
      'temperature',
      'maxIterations',
    ],
    instructions: 'promptSections.workflow',
    models: [primary, planner],
    tools: ['plan_queries', 'inspect_filters'],
  },
  {
    id: 'search-read',
    title: text('Søk og les', 'Search and read'),
    description: text(
      'Gjentas til agenten har nok, eller til budsjettet for søk og lesing er brukt.',
      'Repeats until the agent has enough, or until the budget for searching and reading is used up.',
    ),
    repeats: true,
    settings: [
      'promptSections.reasoning',
      'budget.searches',
      'budget.reads',
      'budget.readChars',
      'budget.chunksPerRead',
      'budget.seconds',
      'budget.answerSeconds',
      'maxOutputTokens.agent',
      'effort',
      'search.titleOverlapWeight',
      'search.strategyQuota',
      'search.autoReadTopK',
      'search.displayLimit',
      'search.snippets',
      'vocabulary',
      'context',
      'followUpSources',
      'noToolCallRetry',
      'readBeforeDecline',
      'exitGuards',
      'stopRule',
    ],
    instructions: 'promptSections.reasoning',
    models: [primary],
    tools: ['search', 'read_chunks', 'rerank_results'],
  },
  {
    id: 'assess',
    title: text('Vurder grunnlaget', 'Assess the basis'),
    description: text(
      'Agenten sjekker om kildene holder til å svare.',
      'The agent checks whether the sources are enough to answer.',
    ),
    repeats: true,
    settings: [
      'promptSections.gate',
      'evaluatorTemperature',
      'maxOutputTokens.judge',
      'maxOutputTokens.verifier',
      'ablate',
      'verification',
      'abstain.partial',
    ],
    instructions: 'promptSections.gate',
    models: [judge, verifier],
    tools: [],
  },
  {
    id: 'answer',
    title: text('Svar', 'Answer'),
    description: text(
      'Svar med kilder. Sikkerhetsreglene kjøres før svaret sendes.',
      'Answer with sources. Guardrails run before the answer is sent.',
    ),
    settings: [
      'generationPrompt',
      'synthesisTemperature',
      'synthesisMaxTokens',
      'maxOutputTokens.writer',
      'continueCutAnswers',
      'instructionsInAnswer',
      'languageInstructions',
      'citeBy',
      'sources',
      'strictAnswers',
      'noAnswerText',
      'declineNote',
      'gapCitations',
    ],
    instructions: 'generationPrompt',
    models: [synthesis, primary],
    tools: ['generate_response'],
  },
];
