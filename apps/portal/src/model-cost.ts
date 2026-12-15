import type { ServiceDefinition } from './data/service-definition';
import type { ModelPrice } from './types';

export interface AnswerTokens {
  input: number;
  output: number;
}

export const answerTokens = {
  base: 560,
  perChunk: 410,
  perQuestionChar: 3,
  chunksPerRound: 9,
  plan: 380,
  perAgentRound: 300,
  agentRounds: 2,
  typicalQuestion: 60,
  answer: 210,
  direct: 900,
};

const searchInput = (rounds: number, agent: boolean) =>
  answerTokens.base +
  rounds * answerTokens.chunksPerRound * answerTokens.perChunk +
  answerTokens.typicalQuestion * answerTokens.perQuestionChar +
  (agent ? answerTokens.plan + rounds * answerTokens.perAgentRound : 0);

export const agentAnswerTokens: AnswerTokens = {
  input: searchInput(answerTokens.agentRounds, true),
  output: answerTokens.answer,
};

export const typicalAnswerTokens: AnswerTokens = {
  input: searchInput(1, false),
  output: answerTokens.answer,
};

export const typicalTokensFor = (definition: ServiceDefinition): AnswerTokens => {
  const spec = definition.spec;
  const agent = spec.strategy.id === 'agent-loop';
  const searches = (spec.knowledge?.datasets?.length ?? 0) > 0;
  return {
    input: !searches
      ? answerTokens.direct
      : agent
        ? agentAnswerTokens.input
        : typicalAnswerTokens.input,
    output: answerTokens.answer,
  };
};

export const listCostPerAnswer = (
  price: ModelPrice,
  tokens: AnswerTokens = typicalAnswerTokens,
): number =>
  (price.inputPerThousand * tokens.input + price.outputPerThousand * tokens.output) / 1000;

/** An eval case's two judge calls: claim support reads what the answer read, the criteria judge a little more. */
export const judgeTokensFor = (answer: AnswerTokens = typicalAnswerTokens): AnswerTokens => ({
  input: answer.input + answerTokens.direct,
  output: 2 * answerTokens.answer,
});

export const roundKr = (value: number) => Math.round(value * 100) / 100;

export const estimatePerAnswer = (price: ModelPrice, definition?: ServiceDefinition) =>
  roundKr(listCostPerAnswer(price, definition ? typicalTokensFor(definition) : undefined));
