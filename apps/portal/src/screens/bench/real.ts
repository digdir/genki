import { useEffect, useRef } from 'react';
import type { ApiClient } from '../../api';
import { ApiError } from '../../api/error';
import type {
  PlaygroundHistoryTurn,
  PlaygroundOptions,
  PlaygroundOutput,
  PlaygroundResult,
  PlaygroundRunRequest,
  PlaygroundServiceOption,
  PlaygroundServiceRef,
  PlaygroundServiceVersion,
  PlaygroundSetup,
  PlaygroundStrategy,
} from '../../api/playground';
import { instructionsIn, startDefinition } from '../../components/playground/startDraft';
import { sourceExcerpt, sourceTitle, type SetupChange } from '../../data/playground';
import type { Edition, Result, Setup, Turn } from './run';

export interface ServiceBase {
  id: string;
  name: string;
  edition: Edition;
  ref: PlaygroundServiceRef;
  version: PlaygroundServiceVersion;
  fromDraft: boolean;
  model: string;
  datasets: string[];
  skills: string[];
  blocks: string[];
  output: PlaygroundOutput;
  instructions: string;
  strategy?: PlaygroundStrategy;
  takesInstructions: boolean;
}

export type Override = 'model' | 'instructions' | 'datasets';

const published = (s: PlaygroundServiceOption) =>
  s.versions.filter((v) => !v.draft).sort((a, b) => b.version - a.version);

export const versionFor = (service: PlaygroundServiceOption, edition: Edition) =>
  edition === 'test'
    ? (service.versions.find((v) => v.draft) ?? published(service)[0])
    : (service.versions.find((v) => v.inUse) ?? published(service)[0]);

export const loadServiceBase = async (
  api: ApiClient,
  tenant: string,
  service: PlaygroundServiceOption,
  edition: Edition,
  signal?: AbortSignal,
): Promise<ServiceBase | undefined> => {
  const version = versionFor(service, edition);
  if (!version) return undefined;
  const loaded = await startDefinition(
    api,
    tenant,
    { id: service.id, version: version.draft ? 'draft' : version.version },
    signal,
  );
  const ref: PlaygroundServiceRef = version.draft
    ? { id: service.id, version: 'draft', definition: loaded.definition, files: loaded.files }
    : { id: service.id, version: version.version };
  return {
    id: service.id,
    name: service.name,
    edition,
    ref,
    version,
    fromDraft: version.draft,
    model: version.setup.model,
    datasets: [...version.setup.datasets],
    skills: [...version.setup.skills],
    blocks: [...version.setup.blocks],
    output: version.setup.output,
    instructions: instructionsIn(loaded.definition, undefined, loaded.files),
    ...(version.strategy ? { strategy: version.strategy } : {}),
    takesInstructions: version.strategy?.takesInstructions !== false,
  };
};

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v) => b.includes(v));

export const overridesOf = (s: Setup, base: ServiceBase | undefined): Override[] =>
  base
    ? [
        ...(s.model !== base.model ? ['model' as const] : []),
        ...(s.instructions.trim() && s.instructions !== base.instructions
          ? ['instructions' as const]
          : []),
        ...(sameSet(s.datasets, base.datasets) ? [] : ['datasets' as const]),
      ]
    : [];

export const withBase = (s: Setup, base: ServiceBase, only?: Override): Setup => ({
  ...s,
  ...(only === undefined || only === 'model' ? { model: base.model } : {}),
  ...(only === undefined || only === 'instructions' ? { instructions: base.instructions } : {}),
  ...(only === undefined || only === 'datasets' ? { datasets: [...base.datasets] } : {}),
});

export const changesOf = (s: Setup, base: ServiceBase): SetupChange[] => {
  const found = overridesOf(s, base);
  return [
    ...(found.includes('model') ? [{ kind: 'model' as const, to: s.model }] : []),
    ...(found.includes('instructions') ? [{ kind: 'instructions' as const }] : []),
    ...s.datasets
      .filter((d) => !base.datasets.includes(d))
      .map((id) => ({ kind: 'dataset' as const, id, on: true })),
    ...base.datasets
      .filter((d) => !s.datasets.includes(d))
      .map((id) => ({ kind: 'dataset' as const, id, on: false })),
  ];
};

export const saveSetupOf = (s: Setup, base: ServiceBase): PlaygroundSetup => ({
  service: { id: base.id, version: base.ref.version },
  model: s.model,
  datasets: [...s.datasets],
  skills: base.skills,
  blocks: base.blocks,
  instructions: s.instructions,
  output: base.output,
});

export const setupFor = (
  s: Setup,
  entryId: string,
  options: PlaygroundOptions,
  base: ServiceBase | undefined,
  asIs = false,
): PlaygroundSetup => {
  if (s.kind === 'service' && base) {
    const own = asIs ? [] : overridesOf(s, base);
    return {
      service: base.ref,
      model: own.includes('model') ? s.model : base.model,
      datasets: own.includes('datasets') ? [...s.datasets] : [...base.datasets],
      skills: base.skills,
      blocks: base.blocks,
      ...(own.includes('instructions') ? { instructions: s.instructions } : {}),
      output: base.output,
    };
  }
  return {
    model: s.model,
    datasets: s.kind === 'knowledge' ? [entryId] : [],
    skills: s.kind === 'skill' ? [entryId] : [],
    blocks: options.defaultBlocks ?? [],
    ...(s.instructions.trim() ? { instructions: s.instructions } : {}),
    output: 'text',
  };
};

export const historyOf = (turns: Turn[]): PlaygroundHistoryTurn[] =>
  turns
    .filter((tn) => tn.r.done && !tn.r.error)
    .flatMap((tn) => [
      { role: 'user' as const, text: tn.q },
      { role: 'assistant' as const, text: tn.r.text },
    ]);

export const requestOf = (
  setup: PlaygroundSetup,
  q: string,
  turns: Turn[],
): PlaygroundRunRequest => {
  const history = historyOf(turns);
  return { setup, input: { text: q }, ...(history.length ? { history } : {}) };
};

const fieldsText = (fields: Record<string, unknown> | undefined) =>
  fields ? JSON.stringify(fields, null, 2) : '';

export const resultOf = (result: PlaygroundResult, ttft: number | undefined): Result => ({
  text: result.text ?? fieldsText(result.fields),
  runId: result.runId,
  ...(result.sources.length
    ? {
        hits: result.sources.map((src) => ({
          title: sourceTitle(src),
          ...(src.score === undefined ? {} : { score: src.score }),
          excerpt: sourceExcerpt(src) ?? '',
        })),
      }
    : {}),
  ...(result.figures?.length && !result.noAnswer ? { figures: result.figures } : {}),
  metrics: {
    ...(ttft === undefined ? {} : { ttft }),
    total: result.timeMs / 1000,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    ...(result.costNok === null ? {} : { price: result.costNok }),
  },
  done: true,
});

export const useRealRun = (api: ApiClient, tenant: string) => {
  const controllers = useRef<AbortController[]>([]);
  useEffect(() => () => controllers.current.forEach((c) => c.abort()), []);
  return async (body: PlaygroundRunRequest, onUpdate: (r: Result) => void, failed: string) => {
    const controller = new AbortController();
    controllers.current.push(controller);
    const started = performance.now();
    let ttft: number | undefined;
    let text = '';
    let finished = false;
    const seconds = () => Math.round((performance.now() - started) / 10) / 100;
    onUpdate({ text: '', done: false });
    try {
      await api.playground.runStream(
        tenant,
        body,
        (event) => {
          if (controller.signal.aborted || finished) return;
          if (event.event === 'delta' && event.channel === 'answer') {
            if (ttft === undefined && seconds() > 0) ttft = seconds();
            text += event.text;
            onUpdate({ text, done: false });
          } else if (event.event === 'retract') {
            text = '';
            onUpdate({ text, done: false });
          } else if (event.event === 'result') {
            finished = true;
            onUpdate(resultOf(event.result, ttft));
          } else if (event.event === 'failed') {
            finished = true;
            onUpdate({ text, done: true, error: event.problem.title || failed });
          }
        },
        controller.signal,
      );
      if (!finished && !controller.signal.aborted) onUpdate({ text, done: true, error: failed });
    } catch (error) {
      if (controller.signal.aborted) return;
      const title =
        error instanceof ApiError ? (error.problem as { title?: string } | undefined)?.title : '';
      onUpdate({ text, done: true, error: title || failed });
    }
  };
};
