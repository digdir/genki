import type { ApiClient } from '../../api';
import { ApiError } from '../../api/error';
import type {
  PlaygroundSetup,
  PlaygroundStreamEvent,
  PlaygroundStreamProblem,
} from '../../api/playground';
import type { ServiceDefinition } from '../../data/service-definition';
import { datasetsOf } from '../../data/service-form';
import type { Problem } from '../../types';
import type { DraftChange } from '../services/setup-diff';
import { tryStore, type TryAnswer, type TrySide, type TrySideKey } from './try-store';

export interface TryEdition {
  definition: ServiceDefinition;
  files?: Record<string, string>;
  version: number | 'draft';
}

const setupOf = (id: string, edition: TryEdition): PlaygroundSetup => ({
  service: {
    id,
    version: edition.version,
    ...(edition.version === 'draft'
      ? { definition: edition.definition, files: edition.files ?? {} }
      : {}),
  },
  model: edition.definition.spec.model.primary,
  datasets: datasetsOf(edition.definition.spec).map((d) => d.dataset),
  skills: [],
  blocks: [],
  output: edition.definition.spec.output.kind === 'fields' ? 'fields' : 'text',
});

let counter = 0;

const sideFrom = (edition: TrySideKey, model: string): TrySide => ({
  edition,
  status: 'running',
  text: '',
  steps: [],
  model,
});

const upsertStep = (side: TrySide, step: TrySide['steps'][number]) => ({
  ...side,
  steps: side.steps.some((s) => s.id === step.id)
    ? side.steps.map((s) => (s.id === step.id ? step : s))
    : [...side.steps, step],
});

type SetupErrors = NonNullable<Problem['errors']>;

const definitionOutdated = 'urn:genai:problem:definition-outdated';

/** What a failed run says: the settings a 422 names, never its bare English title. */
const problemText = (
  problem: PlaygroundStreamProblem,
  failedText: string,
  setupErrorText: (errors: SetupErrors) => string,
) => {
  if (problem.status !== 422 || problem.type === definitionOutdated)
    return problem.title || failedText;
  return problem.errors?.length ? setupErrorText(problem.errors) : failedText;
};

const applyEvent = (
  side: TrySide,
  event: PlaygroundStreamEvent,
  textOf: (problem: PlaygroundStreamProblem) => string,
): TrySide => {
  switch (event.event) {
    case 'started':
      return { ...side, runId: event.runId };
    case 'step':
      return upsertStep(side, event.step);
    case 'remove':
      return { ...side, steps: side.steps.filter((s) => s.id !== event.id) };
    case 'delta':
      return event.channel === 'answer' ? { ...side, text: side.text + event.text } : side;
    case 'retract':
      return { ...side, retracted: side.text, text: '' };
    case 'result':
      return {
        ...side,
        status: 'done',
        runId: event.result.runId,
        result: event.result,
        text: event.result.text ?? side.text,
        steps: event.result.steps ?? side.steps,
      };
    case 'failed':
      return { ...side, status: 'failed', error: textOf(event.problem) };
    default:
      return side;
  }
};

/** The setup a refusal is about: named by the problem, or by the path of the setting it names. */
const refusedSetup = (error: ApiError) => {
  const setup =
    (error.problem as { setup?: unknown } | undefined)?.setup ??
    (error.status === 422 ? error.problem?.errors?.[0]?.path.split('.')[0] : undefined);
  return setup === 'setup' || setup === 'compareWith' ? setup : undefined;
};

/** Asks the primary edition, and a second edition beside it, in one playground run. */
export const askTry = async ({
  api,
  tenant,
  id,
  key,
  question,
  primary,
  primaryEdition,
  compareWith,
  compareAs = 'inUse',
  proposal = false,
  setup,
  changes,
  failedText,
  refusedText = () => failedText,
  setupErrorText,
  now = Date.now,
}: {
  api: ApiClient;
  tenant: string;
  id: string;
  key: string;
  question: string;
  primary: TrySideKey;
  primaryEdition: TryEdition;
  compareWith?: TryEdition | undefined;
  compareAs?: TrySideKey;
  proposal?: boolean;
  setup?: string;
  changes?: DraftChange[];
  failedText: string;
  refusedText?: (model: string) => string;
  setupErrorText: (errors: SetupErrors) => string;
  now?: () => number;
}) => {
  const textOf = (problem: PlaygroundStreamProblem) =>
    problemText(problem, failedText, setupErrorText);
  counter += 1;
  const answerId = `try-${counter}`;
  const answer: TryAnswer = {
    id: answerId,
    question,
    at: now(),
    primary,
    ...(proposal ? { proposal } : {}),
    ...(setup === undefined ? {} : { setup }),
    ...(changes ? { changes } : {}),
    sides: {
      [primary]: sideFrom(primary, primaryEdition.definition.spec.model.primary),
      ...(compareWith
        ? { [compareAs]: sideFrom(compareAs, compareWith.definition.spec.model.primary) }
        : {}),
    },
  };
  tryStore.add(key, answer);
  const finish = (status: TrySide['status'], error?: string) =>
    (Object.keys(answer.sides) as TrySideKey[]).forEach((side) =>
      tryStore.side(key, answerId, side, (s) =>
        s.status === 'running' ? { ...s, status, ...(error ? { error } : {}) } : s,
      ),
    );
  type Pair = [TrySideKey, TryEdition];
  const stream = async (first: Pair, second?: Pair): Promise<void> => {
    try {
      await api.playground.runStream(
        tenant,
        {
          setup: setupOf(id, first[1]),
          ...(second ? { compareWith: setupOf(id, second[1]) } : {}),
          input: { text: question },
        },
        (event) => {
          const side =
            'setup' in event ? (event.setup === 'compareWith' ? second?.[0] : first[0]) : undefined;
          if (side) tryStore.side(key, answerId, side, (s) => applyEvent(s, event, textOf));
        },
      );
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status !== 403 && error.status !== 422))
        throw error;
      const refused = refusedSetup(error);
      if (!refused) throw error;
      const [blocked, rest] =
        refused === 'compareWith' && second ? [second, first] : [first, second];
      tryStore.side(key, answerId, blocked[0], (s) => ({
        ...s,
        status: 'failed',
        ...(error.status === 422 && error.problem
          ? { error: textOf({ ...error.problem, status: 422 }) }
          : { error: refusedText(blocked[1].definition.spec.model.primary), refused: true }),
      }));
      if (rest) await stream(rest);
    }
  };
  try {
    await stream([primary, primaryEdition], compareWith ? [compareAs, compareWith] : undefined);
    finish('failed', failedText);
  } catch (error) {
    if (error instanceof ApiError && error.status === 422 && error.problem)
      finish('failed', textOf({ ...error.problem, status: 422 }));
    else finish('failed', error instanceof Error && error.message ? error.message : failedText);
  }
  return answerId;
};
