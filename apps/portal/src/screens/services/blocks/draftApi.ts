import { figuresFrom } from '@genai/contracts/figures';
import {
  base64Of,
  failureOf,
  filterSet,
  HttpError,
  NotAsked,
  shortTitle,
  sourceFromWire,
  type AnswerData,
  type AssistantApi,
  type AssistantProfile,
  type CorpusProfile,
  type DocumentList,
  type FieldSpec,
  type ProjectsApi,
  type ThreadRow,
  type Turn,
} from '@genai/ui-assembly';
import {
  datasetsOfDefinition,
  modelRowsFromDefinition,
  type DatasetFilter,
  type ModelRow,
} from '@genai/ui-blocks/builder';
import type { ApiClient } from '../../../api';
import type {
  PlaygroundHistoryTurn,
  PlaygroundQuestionFile,
  PlaygroundOptions,
  PlaygroundResult,
  PlaygroundSetup,
  PlaygroundSource,
  PlaygroundStreamEvent,
} from '../../../api/playground';
import { withDraftService } from '../../../components/playground/PlaygroundPanel';
import type { Problem } from '../../../types';
import { initialSetup, sourcePageLink } from '../../../data/playground';
import { projectLimits, type ProjectItem } from '@genai/ui-blocks';
import { loadDatasetFilters } from './datasetFilters';
import {
  draftServiceOf,
  playgroundDefinition,
  type DraftSource,
  type RunProblem,
} from './draftService';

type AskParams = Parameters<AssistantApi['ask']>[0];
type AskEvent = AssistantApi['ask'] extends (...args: never[]) => AsyncGenerator<infer E>
  ? E
  : never;
type Source = Extract<AskEvent, { type: 'done' }>['answer']['sources'][number];
type FilterSet = NonNullable<AskParams['filters']>;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const variantsOf = (spec: Record<string, unknown>): unknown[] =>
  Array.isArray(spec.variants) && spec.variants.length ? spec.variants : ['default'];

/** The draft with the reader's filter added to each variant's own: it narrows, never widens. */
export const narrowedDefinition = (definition: Record<string, unknown>, filters: FilterSet) => {
  const spec = record(definition.spec);
  return {
    ...definition,
    spec: {
      ...spec,
      variants: variantsOf(spec).map((variant) => {
        const own = typeof variant === 'string' ? { id: variant } : record(variant);
        const fixed = record(own.filters).fields;
        return {
          ...own,
          filters: { fields: [...(Array.isArray(fixed) ? fixed : []), ...filters.fields] },
        };
      }),
    },
  };
};

/** The draft searching only the one of its datasets the reader chose, if it is one of them. */
export const definitionFor = (definition: Record<string, unknown>, dataset: string) => {
  const spec = record(definition.spec);
  const knowledge = record(spec.knowledge);
  const all = Array.isArray(knowledge.datasets) ? knowledge.datasets : [];
  const chosen = all.filter((d) => {
    const id = String(record(d).dataset ?? '');
    return id.slice(id.lastIndexOf('/') + 1) === dataset;
  });
  if (chosen.length === 0 || chosen.length === all.length) return definition;
  return { ...definition, spec: { ...spec, knowledge: { ...knowledge, datasets: chosen } } };
};

/** The playground's sources, one per excerpt, as the answer's documents with their excerpts. */
export const sourcesOf = (sources: readonly PlaygroundSource[]): Source[] => {
  const documents = new Map<string, Source>();
  sources.forEach((source, at) => {
    const key = source.document ?? source.url ?? source.title ?? `source-${at}`;
    const found = documents.get(key) ?? {
      title: source.title ?? '',
      ...(source.url ? { url: source.url } : {}),
      ...(source.document ? { documentId: source.document } : {}),
      ...(source.kind === 'lookup' ? { kind: 'lookup' } : {}),
      excerpts: [],
    };
    const heading = source.headers?.length ? source.headers.join(' › ') : undefined;
    const pageLink = sourcePageLink(source);
    found.excerpts.push({
      chunkId: source.chunkId,
      text: source.text ?? source.excerpt ?? '',
      ...(source.position !== undefined ? { position: source.position } : {}),
      ...(heading ? { heading } : {}),
      ...(source.page !== undefined ? { page: source.page } : {}),
      ...(source.page !== undefined && source.pageEnd !== undefined && source.pageEnd > source.page
        ? { pageEnd: source.pageEnd }
        : {}),
      ...(pageLink ? { url: pageLink } : {}),
    });
    documents.set(key, found);
  });
  return [...documents.values()];
};

/**
 * Each document the run cites by its [N], when it cites documents, so a footnote leads to its
 * source, a data tool's lookup too (#758). With markers the footnotes name excerpts instead.
 */
const numbered = (
  sources: Source[],
  citations: readonly { index: number; chunkId: string }[],
): Source[] =>
  sources.map((source) => {
    const cited = citations
      .filter((c) => source.excerpts.some((e) => e.chunkId === c.chunkId))
      .map((c) => c.index);
    return cited.length ? { ...source, index: Math.min(...cited) } : source;
  });

// The excerpt each [N] cites, as the run gives it; none when the run cites documents.
const markersOf = (result: PlaygroundResult) =>
  result.markers?.length
    ? result.markers.map((m) => ({
        marker: m.marker,
        chunkId: m.chunk_id,
        documentId: m.document,
        ...(m.quote ? { quote: m.quote } : {}),
      }))
    : undefined;

const answerTextOf = (result: PlaygroundResult) =>
  result.clarification?.question ?? result.text ?? '';

/** A failed request in the assistant's terms, so its status says what went wrong. */
const asHttpError = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' && !(error instanceof HttpError)
    ? new HttpError(status, error instanceof Error ? error.message : String(status))
    : error;
};

/** Turns callbacks into events a generator yields, in order, ending or failing with the run. */
const queued = async function* <E>(run: (push: (event: E) => void) => Promise<void>) {
  const waiting: E[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let failure: unknown;
  run((event) => {
    waiting.push(event);
    wake?.();
  }).then(
    () => {
      ended = true;
      wake?.();
    },
    (error: unknown) => {
      failure = error ?? new Error('the run failed');
      ended = true;
      wake?.();
    },
  );
  for (;;) {
    const next = waiting.shift();
    if (next !== undefined) {
      yield next;
      continue;
    }
    if (ended) {
      if (failure) throw failure;
      return;
    }
    await new Promise<void>((resolve) => (wake = resolve));
    wake = undefined;
  }
};

interface Kept {
  title: string;
  created: number;
  turns: Turn[];
  /** The reader's project the thread is in, set only by a move or a question asked in it. */
  projectId?: string | undefined;
  /** The files sent in the thread: every question sends them again, as genki keeps them (#1170 Q8). */
  files: PlaygroundQuestionFile[];
}

interface KeptProject {
  name: string;
  goal: string;
  updated: number;
}

// The server's answers, so the preview refuses what the hosted assistant would (ADR 0081).
const projectNotFound = () => new HttpError(404, 'Project not found', 'project_not_found');
const threadNotFound = () => new HttpError(404, 'Conversation not found', 'conversation_not_found');

/** A name or goal as the server keeps it: trimmed, and 1 to its limit long. */
const projectText = (value: string, name: keyof typeof projectLimits) => {
  const text = value.trim();
  if (text.length === 0 || text.length > projectLimits[name])
    throw new HttpError(
      400,
      `The ${name} must be 1 to ${projectLimits[name]} characters`,
      'invalid_length',
    );
  return text;
};

/** Each question's latest attempt, as the assembly reads genki's threads, copied from the store. */
const latestAttempts = (turns: readonly Turn[]): Turn[] => {
  const question = (turn: Turn) => turn.question.trim().replace(/\s+/g, ' ');
  const last = new Map(turns.map((turn, at) => [question(turn), at]));
  return turns.filter((turn, at) => last.get(question(turn)) === at).map((turn) => ({ ...turn }));
};

export interface DraftApiOptions {
  api: ApiClient;
  tenant: string;
  /** The draft as it is now, read at each question. */
  source: () => DraftSource | undefined;
  /** The playground's name in the reader's language, for a run with no draft. */
  name?: string | undefined;
  /** Why the thread's answer failed, or without a thread why the draft was refused; or nothing. */
  onProblem?: ((problem: RunProblem | undefined, thread?: string) => void) | undefined;
  /**
   * The profile the assistant is drawn with, read at each call: `profileOf(layout, own)`, so the
   * fields, the collections' names and a kept answer's links are in its words too.
   */
  profile?: (() => AssistantProfile | undefined) | undefined;
  now?: () => number;
}

/** An `AssistantApi` for a draft, with the reader's projects kept for the visit as its threads are. */
export type DraftApi = AssistantApi & { projects: ProjectsApi };

/** An `AssistantApi` for a draft: each question a playground run, the threads this visit's. */
const facetsKeptMs = 60_000;

export const createDraftApi = ({
  api,
  tenant,
  source,
  name,
  onProblem,
  profile,
  now = () => Date.now(),
}: DraftApiOptions): DraftApi => {
  const service = draftServiceOf(source());
  // A layout's collections are JSON: only its own keys are read.
  const corpusProfile = (key: string | undefined): CorpusProfile | undefined => {
    const corpora = profile?.()?.corpora;
    return key && corpora && Object.hasOwn(corpora, key) ? corpora[key] : undefined;
  };
  let options: Promise<PlaygroundOptions> | undefined;
  // A failed call is not kept, so the next question asks again.
  const optionsOnce = () =>
    (options ??= api.playground.options(tenant).catch((error: unknown) => {
      options = undefined;
      throw error;
    }));
  const filters = new Map<string, Promise<readonly DatasetFilter[]>>();
  const filtersOnce = (dataset: string) => {
    const found = filters.get(dataset) ?? loadDatasetFilters(api, dataset).catch(() => [] as const);
    filters.set(dataset, found);
    return found;
  };

  const setupFor = async (draft: DraftSource | undefined): Promise<PlaygroundSetup> => {
    const loaded = await optionsOnce();
    const definition = draft?.definition;
    if (!definition) return initialSetup(loaded, 'free');
    const files = draft.files;
    const own = { definition, ...(files ? { files } : {}) };
    const setup = initialSetup(withDraftService(loaded, service, own), 'service', service);
    return { ...setup, service: { id: service, version: 'draft', ...own } };
  };

  /** What the try view runs, as a definition: the draft, or the playground's setup as one. */
  const definitionNow = async (): Promise<Record<string, unknown>> => {
    const draft = source();
    if (draft?.definition) return draft.definition;
    const [setup, loaded] = await Promise.all([setupFor(draft), optionsOnce()]);
    return playgroundDefinition(loaded, setup, tenant, name);
  };

  const rowsOf = async (): Promise<ModelRow[]> => {
    const definition = await definitionNow();
    const ids = datasetsOfDefinition(definition);
    const found = await Promise.all(ids.map(filtersOnce));
    const byId = new Map(ids.map((id, at) => [id, found[at]]));
    return modelRowsFromDefinition(definition, (id) => byId.get(id));
  };

  type FacetAnswer = {
    fields?: { field: string; options: { value: string | number; count: number }[] }[];
  };
  const facetAnswers = new Map<string, { at: number; answer: Promise<FacetAnswer> }>();
  const facetsOnce = (query: string) => {
    const kept = facetAnswers.get(query);
    if (kept && now() - kept.at < facetsKeptMs) return kept.answer;
    const answer = (api.getJson(`/api/facets?${query}`) as Promise<FacetAnswer>).catch(
      (error: unknown) => {
        facetAnswers.delete(query);
        throw error;
      },
    );
    facetAnswers.set(query, { at: now(), answer });
    return answer;
  };

  const threads = new Map<string, Kept>();
  let minted = 0;
  let asks = 0;

  // Every variant's row lists the same datasets: the first row's are the draft's.
  const datasetsOf = async () => (await rowsOf())[0]?._datasets ?? [];
  const datasetOf = async (key: string) =>
    (await datasetsOf()).find((d) => (d['dataset-config-key'] ?? d.id) === key);

  // The reader's projects, gone with this visit's threads; the goal is never sent (ADR 0081).
  const ownProjects = new Map<string, KeptProject>();
  let projectsMinted = 0;
  const projectItem = (id: string, p: KeptProject): ProjectItem => ({
    id,
    name: p.name,
    goal: p.goal,
    updatedAt: p.updated,
  });
  const projectFound = (id: string) => {
    const found = ownProjects.get(id);
    if (!found) throw projectNotFound();
    return found;
  };
  const projects: ProjectsApi = {
    list: async () => [...ownProjects.entries()].reverse().map(([id, p]) => projectItem(id, p)),
    create: async (input) => {
      const project = {
        name: projectText(input.name, 'name'),
        goal: projectText(input.goal, 'goal'),
        updated: now(),
      };
      const id = `draft-project-${(projectsMinted += 1)}`;
      ownProjects.set(id, project);
      return projectItem(id, project);
    },
    update: async (id, input) => {
      // The fields first, then the project, in the server's order.
      const name = projectText(input.name, 'name');
      const goal = projectText(input.goal, 'goal');
      const found = projectFound(id);
      Object.assign(found, { name, goal, updated: now() });
      return projectItem(id, found);
    },
    remove: async (id) => {
      projectFound(id);
      ownProjects.delete(id);
      let moved = 0;
      for (const thread of threads.values())
        if (thread.projectId === id) {
          thread.projectId = undefined;
          moved += 1;
        }
      return { threads: moved };
    },
    moveThread: async (threadId, projectId) => {
      const thread = threads.get(threadId);
      if (!thread) throw threadNotFound();
      if (projectId !== null) projectFound(projectId);
      thread.projectId = projectId ?? undefined;
    },
  };

  return {
    projects,
    loadModels: rowsOf,

    loadThreads: async (): Promise<ThreadRow[]> =>
      [...threads.entries()]
        .map(([id, kept]) => ({
          id,
          title: kept.title,
          updatedAt: kept.created,
          service,
          ...(kept.projectId ? { projectId: kept.projectId } : {}),
        }))
        .reverse(),

    loadThread: async (id) => {
      const kept = threads.get(id);
      if (!kept) throw new HttpError(404, 'conversation not found in this visit');
      return { title: kept.title, turns: latestAttempts(kept.turns) };
    },

    // The draft's own datasets: it searches no other. Named in the profile's words where it has them.
    loadCorpora: async () => {
      const [own, loaded] = await Promise.all([datasetsOf(), optionsOnce()]);
      return own.flatMap((d) => {
        const key = d['dataset-config-key'] ?? d.id;
        if (!key) return [];
        const named = loaded.datasets.find((o) => o.id === `${d.tenant}/${key}` || o.id === key);
        const words = corpusProfile(key);
        return [
          {
            key,
            label: words?.label || named?.name || key,
            ...(words?.description ? { description: words.description } : {}),
          },
        ];
      });
    },

    // The fields the dataset declares, as the frontend contract reads them: the profile's choice and
    // words where it has them, and whether a field's values are integers as the dataset says.
    loadFields: async (dataset): Promise<readonly FieldSpec[]> => {
      const offered = ((await datasetOf(dataset))?.filters ?? []).filter((f) =>
        f.kinds?.includes('multiselect'),
      );
      const chosen = corpusProfile(dataset)?.fields;
      if (chosen)
        return chosen.flatMap((f) => {
          const declared = offered.find((o) => o.field === f.id);
          if (!declared) return [];
          return f.integer === undefined && declared['value-type'] === 'integer'
            ? [{ ...f, integer: true }]
            : [f];
        });
      return offered.map((f) => ({
        id: f.field,
        label: f.field,
        ...(f['value-type'] === 'integer' ? { integer: true } : {}),
      }));
    },

    // One call per field, narrowed by the other fields only: counts «given the others».
    loadFacets: async (selection, dataset, fields) => {
      const found = await datasetOf(dataset.key);
      return Promise.all(
        fields.map(async (field) => {
          const others = Object.fromEntries(
            Object.entries(selection).filter(([id]) => id !== field.id),
          );
          const filter = filterSet(others, fields);
          const query = new URLSearchParams({
            tenant: found?.tenant || dataset.tenant || tenant,
            'dataset-config-key': dataset.key,
            fields: field.id,
            ...(filter ? { filter: JSON.stringify(filter) } : {}),
          });
          const body = await facetsOnce(query.toString());
          const options = (body.fields?.find((f) => f.field === field.id)?.options ?? []).map(
            (o) => ({ value: String(o.value), count: o.count }),
          );
          return {
            id: field.id,
            label: field.label,
            ...(field.heading ? { heading: field.heading } : {}),
            ...(field.kind ? { kind: field.kind } : {}),
            options,
          };
        }),
      );
    },

    loadAbout: async () => undefined,

    // A page of what the reader's filter keeps, in the dataset's tenant as its facets are.
    loadDocuments: async (dataset, filters, page) => {
      const found = await datasetOf(dataset.key);
      const query = new URLSearchParams({
        tenant: found?.tenant || dataset.tenant || tenant,
        'dataset-config-key': dataset.key,
        ...(filters ? { filter: JSON.stringify(filters) } : {}),
        ...(page.query?.trim() ? { q: page.query.trim() } : {}),
        limit: String(page.limit),
        offset: String(page.offset),
      });
      return (await api.getJson(`/api/documents?${query}`)) as DocumentList;
    },

    ask: async function* (params) {
      // A new thread asked into a project the visit does not have asks nothing, as on the server.
      const inProject = params.conversationId ? undefined : params.projectId;
      if (inProject) projectFound(inProject);
      const id = params.conversationId ?? `draft-${(minted += 1)}`;
      const kept = threads.get(id) ?? {
        title: shortTitle(params.question),
        created: now(),
        turns: [],
        files: [],
      };
      const sent = await Promise.all(
        (params.files ?? []).map(async (file) => ({
          name: file.name,
          mediaType: file.type,
          data: base64Of(new Uint8Array(await file.arrayBuffer())),
        })),
      );
      const files = [...kept.files, ...sent];
      // The thread is kept, and named to the assistant, once the playground takes the run: a run
      // it refuses leaves no thread behind, only its reason.
      let accepted = false;
      const asking = (asks += 1);
      // A refusal is the draft's, so only the latest question asked in any thread says one.
      const refuse = (problem: RunProblem, title: string) => {
        if (asks === asking) onProblem?.(problem);
        return new NotAsked(title);
      };
      onProblem?.(undefined);
      if (params.conversationId) onProblem?.(undefined, params.conversationId);
      const history: PlaygroundHistoryTurn[] = kept.turns
        .flatMap((turn): PlaygroundHistoryTurn[] =>
          turn.answer?.status === 'complete' && turn.answer.text
            ? [
                { role: 'user', text: turn.question },
                { role: 'assistant', text: turn.answer.text },
              ]
            : [],
        )
        .slice(-20);
      const setup = await setupFor(source());
      const draft = setup.service?.definition as Record<string, unknown> | undefined;
      const variant = params.model.startsWith(`${service}__`)
        ? params.model.slice(service.length + 2)
        : undefined;
      const chosen = draft && params.dataset ? definitionFor(draft, params.dataset.key) : draft;
      const narrowed =
        chosen && params.filters ? narrowedDefinition(chosen, params.filters) : chosen;
      const run =
        narrowed && setup.service
          ? {
              ...setup,
              // The narrowed draft's datasets, so the playground does not widen it again.
              datasets: datasetsOfDefinition(narrowed),
              service: { ...setup.service, ...(variant ? { variant } : {}), definition: narrowed },
            }
          : setup;
      const asked = now();
      const seen = new Map<string, string>();
      let answer: AnswerData | undefined;
      // Kept once the playground takes the run, with its answer as it ended: stopped or failed too.
      let turn: Turn | undefined;
      let partial = '';
      const ended = (status: 'aborted' | 'failed', error?: unknown) => {
        if (turn && !turn.answer)
          turn.answer = {
            text: partial,
            status,
            created: now(),
            ...(status === 'failed' ? { failure: failureOf(error) } : {}),
          };
      };
      try {
        for await (const event of queued<PlaygroundStreamEvent>((push) =>
          api.playground
            .runStream(
              tenant,
              {
                setup: run,
                input: { text: params.question, ...(files.length ? { files } : {}) },
                ...(history.length ? { history } : {}),
                ...(params.leftOut?.length ? { leftOut: [...params.leftOut] } : {}),
              },
              push,
              params.signal,
            )
            .catch((error: unknown) => {
              // Refused before it started, with the platform's reason: what the draft lacks, a
              // block the playground may not use, or a spent quota.
              const status = (error as { status?: unknown } | null)?.status;
              const problem = (error as { problem?: Problem } | null)?.problem;
              if (!accepted && typeof status === 'number' && status < 500 && problem?.title)
                throw refuse(
                  {
                    title: problem.title,
                    ...(problem.detail ? { detail: problem.detail } : {}),
                    errors: problem.errors ?? [],
                  },
                  problem.title,
                );
              throw asHttpError(error);
            }),
        )) {
          if (params.signal.aborted) break;
          if ('setup' in event && event.setup === 'compareWith') continue;
          if (!accepted && event.event !== 'failed' && event.event !== 'done') {
            accepted = true;
            turn = {
              id: `${id}-${kept.turns.length + 1}`,
              question: params.question,
              askedAt: asked,
              ...(sent.length ? { attachments: sent.map((file) => file.name) } : {}),
            };
            kept.files = files;
            kept.turns.push(turn);
            // Into its project unless it went meanwhile; the hosted client would then ask nothing.
            if (inProject && ownProjects.has(inProject)) kept.projectId = inProject;
            threads.set(id, kept);
            if (!params.conversationId) yield { type: 'conversation', conversationId: id };
          }
          if (event.event === 'delta') {
            if (event.channel === 'answer') partial += event.text;
            yield event.channel === 'answer'
              ? { type: 'text', text: event.text }
              : { type: 'reasoning', text: event.text };
          } else if (event.event === 'retract') {
            partial = '';
            yield { type: 'retract' };
          } else if (event.event === 'step' && seen.get(event.step.id) !== event.step.title) {
            // A step comes again as it runs; only a new title, such as «Slo opp i …», is passed on (#758).
            const { id, title, iteration } = event.step;
            seen.set(id, title);
            yield {
              type: 'step',
              step: {
                event: 'step',
                id,
                label: title,
                ...(iteration === undefined ? {} : { iteration }),
              },
            } satisfies AskEvent;
          } else if (event.event === 'failed') {
            // The host says why in its own words, which the assistant's failure cannot carry.
            const { title, detail, errors = [] } = event.problem;
            const problem = { title, ...(detail ? { detail } : {}), errors };
            if (!accepted) throw refuse(problem, title);
            onProblem?.(problem, id);
            throw new HttpError(event.problem.status, title);
          } else if (event.event === 'result') {
            const sources = numbered(
              sourcesOf(event.result.sources),
              event.result.markers?.length ? [] : (event.result.citations ?? []),
            );
            const text = answerTextOf(event.result);
            const noAnswer = event.result.noAnswer === true;
            // Kept with the collection's links, so the thread opened again links as the answer did.
            const corpus = corpusProfile(params.dataset?.key);
            const markers = markersOf(event.result);
            const figures = figuresFrom(event.result.figures);
            answer = {
              text,
              status: 'complete',
              sources: sources.map((s, at) => sourceFromWire(s, corpus, at)),
              ...(markers ? { markers } : {}),
              ...(figures.length ? { figures } : {}),
              noAnswer,
              created: now(),
            };
            yield {
              type: 'done',
              answer: {
                id: event.result.runId,
                text,
                conversationId: id,
                sources,
                citations: [],
                ...(markers ? { markers } : {}),
                ...(figures.length ? { figures } : {}),
                noAnswer,
              },
            };
          }
        }
        // A stopped or answerless run fails the turn, so it is not left streaming.
        if (params.signal.aborted) throw new DOMException('The question was stopped', 'AbortError');
        if (!answer) throw new Error('the run ended without an answer');
        if (turn) turn.answer = answer;
      } catch (error) {
        ended(params.signal.aborted ? 'aborted' : 'failed', error);
        throw error;
      } finally {
        // The assistant stopped reading the answer before it ended.
        ended('aborted');
      }
    },
  };
};
