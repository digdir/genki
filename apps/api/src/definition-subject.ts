import { hasher } from '@genai/crypto-policy/node';
import { chatModesOf, researchModeId, type ServiceDefinition } from '@genai/definitions';

const stable = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(stable).join(',')}]`
    : value && typeof value === 'object'
      ? `{${Object.keys(value)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : JSON.stringify(value);

const digest = (value: unknown) =>
  hasher('content').update(stable(value)).digest('hex').slice(0, 16);

const researchOf = (spec: object) => {
  const layout = (spec as { interface?: ServiceDefinition['spec']['interface'] }).interface?.layout;
  const modes = chatModesOf(layout);
  const research = modes.find((mode) => mode.id === researchModeId);
  const others = modes
    .filter((mode) => mode !== research)
    .map((mode) => ({ id: mode.id, technique: mode.technique, preset: mode.preset }));
  return {
    ...(research ? { research: { technique: research.technique, preset: research.preset } } : {}),
    ...(others.length ? { modes: others } : {}),
  };
};

const without = (spec: unknown, keys: ReadonlySet<string>) =>
  spec && typeof spec === 'object' && !Array.isArray(spec)
    ? {
        ...Object.fromEntries(Object.entries(spec).filter(([k]) => !keys.has(k))),
        ...(keys.has('interface') ? researchOf(spec) : {}),
      }
    : spec;

/** What a run's result does not depend on: publish stamps the risk confirmation; runs never read the interface. */
const untested = new Set(['riskConfirmation', 'interface']);

const notAnswering = new Set([
  ...untested,
  'exposure',
  'availableTo',
  'visibility',
  'triggers',
  'batch',
  'audience',
  'evaluation',
]);

/** What a publishing gate looks a service's eval runs up by: the spec they tested. */
export const definitionSubject = (spec: unknown) => `spec:${digest(without(spec, untested))}`;

export const answerSubject = (spec: unknown, files?: Record<string, string>) =>
  digest({ spec: without(spec, notAnswering), ...(files ? { files } : {}) });

export interface PublishedAnswers {
  version: number;
  publishedAt: string;
  answers: string;
}

export const abandonedSince = (
  published: readonly PublishedAnswers[],
  leftBehind: readonly { version: number; at: string }[],
) => {
  const ordered = [...published].sort((a, b) => a.version - b.version);
  const since = new Map<string, string>();
  const mark = (answers: string | undefined, at: string) => {
    if (answers === undefined) return;
    const was = since.get(answers);
    if (was === undefined || was < at) since.set(answers, at);
  };
  for (const left of leftBehind)
    mark(ordered.find((v) => v.version === left.version)?.answers, left.at);
  ordered.forEach((later, k) => {
    const back = ordered.slice(0, k).findIndex((v) => v.answers === later.answers);
    if (back < 0) return;
    for (const left of ordered.slice(back + 1, k))
      if (left.answers !== later.answers) mark(left.answers, later.publishedAt);
  });
  return since;
};

export const startedAfter = (since: string | undefined) => (run: { startedAt: string }) =>
  since === undefined || run.startedAt > since;

export const ranOn =
  (answers: string, hasFiles: boolean) =>
  (run: { tested?: { answers?: string | undefined } | undefined }) =>
    run.tested?.answers === undefined ? !hasFiles : run.tested.answers === answers;

export const ranOnModel =
  (model: string | undefined) =>
  (run: {
    tested?: { model?: string | undefined } | undefined;
    provenance?: { servedModels?: readonly string[] | undefined } | undefined;
  }) => {
    if (!model) return false;
    if (run.tested?.model !== undefined) return run.tested.model === model;
    return (run.provenance?.servedModels ?? []).includes(model);
  };
