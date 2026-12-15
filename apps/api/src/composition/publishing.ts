import {
  validateDefinition,
  missingDatasetProblems,
  strategyKey,
  flowUsesOf,
  flowInputProblems,
  flowTableProblems,
  flowDatasetProblems,
  type DefinitionStore,
} from '@genai/definitions';
import {
  definitionSubject,
  answerSubject,
  abandonedSince,
  startedAfter,
  ranOn,
  ranOnModel,
} from '../definition-subject.js';
import { environmentEvents, serviceEnvironmentsKind } from '../service-environments.js';
import { checkFlow } from '@genai/strategy-step-flow';
import { guestPublishProblems, guestOwnHostProblems } from '../app-guests.js';
import {
  interfaceCatalogueProblems,
  hostedByGenki,
  blockRefProblems,
} from '../interface-catalogue.js';
import { archivedRefProblems } from '../block-archive.js';
import { describedStepProblems } from '../operation-governance.js';
import { evaluationOf } from '../technique-evaluation.js';
import { answeringModel } from '../service-eval.js';
import { publishGate } from '@genai/eval';
import { lifecycleOf } from '../service-lifecycle.js';
import { compiledCapabilityCache } from '../compiled-capabilities.js';
import { hidingInternalServices, deletedInternalServiceKind } from '../internal-services.js';
import { archivedPublishRefusal } from '../archived-services.js';
import { codeBlockProblems } from '../block-bundles.js';
import { serviceLock } from '../service-lock.js';
import { serviceDrafts } from '../service-drafts.js';
import { type EarlierPass, advisoryGate, earlierPassReason } from './gates.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { TracingParts } from './tracing.js';
import type { RuntimeParts } from './runtime.js';
import type { IngestionParts } from './ingestion.js';
import type { Later } from './later.js';

/** Definitions and the checks before publishing. */
export const setupPublishing = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'platformTenant'> &
    Pick<HostingParts, 'clients'> &
    Pick<TracingParts, 'evalStores'> &
    Pick<
      RuntimeParts,
      'blocks' | 'models' | 'ownHostDeps' | 'plugins' | 'runtime' | 'store' | 'sync'
    > &
    Pick<IngestionParts, 'config' | 'configurables' | 'flowIn'>,
  later: Pick<Later, 'addressOnPublish' | 'modules'>,
) => {
  const {
    blocks,
    clients,
    config,
    configEntries,
    configurables,
    evalStores,
    flowIn,
    models,
    ownHostDeps,
    platformTenant,
    plugins,
    runtime,
    store,
    sync,
  } = deps;

  const sideEffectModules: ReadonlySet<string> = new Set(['hooks']);
  const publishAttempts = 3;
  const environmentsMovedDuringPublish =
    'the environments of the service changed while it was checked for publishing; publish again';
  const publishedService = (definition: unknown) => {
    const d = definition as { kind?: unknown; metadata?: { tenant?: unknown; id?: unknown } };
    return d?.kind === 'Service' &&
      typeof d.metadata?.tenant === 'string' &&
      typeof d.metadata.id === 'string'
      ? { tenant: d.metadata.tenant, id: d.metadata.id }
      : undefined;
  };
  const publishedAnswers = async (tenant: string, service: string) => {
    const published = (await store.versions('Service', tenant, service)).map((v) => {
      const validated = validateDefinition(v.definition, plugins);
      const spec = validated.ok ? validated.definition.spec : v.definition.spec;
      return {
        version: v.version,
        publishedAt: v.publishedAt,
        subject: definitionSubject(spec),
        answers: answerSubject(spec, v.files ?? {}),
      };
    });
    const leftBehind = environmentEvents(
      await configEntries.history(serviceEnvironmentsKind, tenant, service),
    ).flatMap((e) =>
      e.action !== 'removed' &&
      e.previousVersion !== null &&
      (e.action === 'rolled-back' || (e.version !== null && e.version < e.previousVersion))
        ? [{ version: e.previousVersion, at: e.at }]
        : [],
    );
    return { published, abandoned: abandonedSince(published, leftBehind) };
  };
  const checkBeforePublish = async (
    definition: unknown,
    publisher: string,
    skipped: ReadonlySet<string> = new Set(),
    files: Record<string, string> = {},
    onEarlierPass?: (pass: EarlierPass) => void,
  ) => {
    const validated = validateDefinition(definition, plugins);
    if (!validated.ok) return undefined;
    const d = validated.definition;
    for (const module of later.modules()) {
      if (skipped.has(module.id)) continue;
      const problems = (await module.checkPublish?.(d, publisher)) ?? [];
      if (problems.length > 0) return problems;
    }
    if (d.kind === 'StepFlow') {
      const problems = checkFlow(d, blocks);
      return problems.length > 0 ? problems : undefined;
    }
    if (d.kind === 'Service') {
      const unfit = await guestPublishProblems(clients, d);
      if (unfit.length > 0) return unfit;
      const ownHost = await guestOwnHostProblems(ownHostDeps(), d);
      if (ownHost.length > 0) return ownHost;
      const blockProblems = [
        ...interfaceCatalogueProblems(
          d,
          await hostedByGenki(clients, d.metadata.tenant, d.metadata.id),
        ),
        ...(await blockRefProblems(store, d)),
        ...(await archivedRefProblems({ definitions: store, configEntries }, d, [
          (await store.get('Service', d.metadata.tenant, d.metadata.id))?.definition,
        ])),
      ];
      const unsearchable = [
        ...blockProblems,
        ...missingDatasetProblems(
          d,
          (s) => plugins.datasetNeeds?.has(strategyKey(s.id, s.version)) ?? false,
        ),
      ];
      if (unsearchable.length > 0) return unsearchable;
      const flowOf = (flowRef: string) => flowIn(d.metadata.tenant, flowRef);
      for (const flowRef of new Set(flowUsesOf(d.spec).map((u) => u.flow))) {
        const flow = await flowOf(flowRef);
        const problems = flow
          ? [
              ...flowInputProblems(d, flow, flowRef),
              ...flowTableProblems(d, flow, flowRef),
              ...(await flowDatasetProblems(
                d,
                flow,
                flowRef,
                (block) => blocks.get(block)?.needsDataset === true,
                flowOf,
              )),
              ...(await describedStepProblems(d, flow, flowRef, {
                descriptors: runtime.descriptors,
                governance: runtime.governance,
                models: () => models.describe(),
                flow: flowOf,
              })),
            ]
          : [];
        if (problems.length > 0) return problems;
      }
    }
    const configProblems = await config.publishProblems(d);
    if (configProblems.length > 0) return configProblems;
    const evaluation = await evaluationOf(d.spec, async (flow) => {
      const at = flow.lastIndexOf('@');
      const id = flow.slice(0, at);
      const version = Number(flow.slice(at + 1));
      if (!Number.isInteger(version)) return undefined;
      const found =
        (await store.get('StepFlow', d.metadata.tenant, id, version)) ??
        (await store.get('StepFlow', platformTenant, id, version));
      return (
        found?.definition as { spec?: { technique?: { testSets?: string[]; gates?: string[] } } }
      )?.spec?.technique;
    });
    const { registry: gates, gates: listed } = await configurables.gatesFor(
      d.metadata.tenant,
      evaluation.gates,
      evaluation.testSets,
    );
    if (listed.length === 0) return undefined;
    const unknown = listed.filter((g) => !gates.has(g));
    if (unknown.length > 0)
      return unknown.map((g) => ({ path: 'spec.evaluation.gates', message: `unknown gate ${g}` }));
    const advisory = listed.flatMap((g) => {
      const message = advisoryGate(g, gates.get(g)?.metric);
      return message ? [{ path: 'spec.evaluation.gates', message }] : [];
    });
    if (advisory.length > 0) return advisory;
    const current = await store.get('Service', d.metadata.tenant, d.metadata.id);
    if (!current) return undefined;
    const candidate = definitionSubject(d.spec);
    const { published, abandoned } = await publishedAnswers(d.metadata.tenant, d.metadata.id);
    const answers = answerSubject(d.spec, files);
    const leftAfter = startedAfter(abandoned.get(answers));
    const onAnswers = ranOn(answers, Object.keys(files).length > 0);
    const model = answeringModel({ definition: d as unknown as Record<string, unknown> });
    const onModel = model ? ranOnModel(model) : () => true;
    const gateOn = (subject: string) =>
      publishGate({
        tenant: d.metadata.tenant,
        service: d.metadata.id,
        candidate: subject,
        baseline: definitionSubject((current.definition as { spec: unknown }).spec),
        evaluation: { testSets: evaluation.testSets, gates: listed },
        runs: evalStores.runs,
        registry: gates,
        advisoryJudge: (judge) => judge.startsWith('langfuse:'),
        countsCandidateRun: (run) => leftAfter(run) && onAnswers(run) && onModel(run),
      });
    const decision = await gateOn(candidate);
    if (decision.allow) return undefined;
    const tried = new Set([candidate]);
    for (const match of [...published].sort((a, b) => b.version - a.version)) {
      if (match.answers !== answers || tried.has(match.subject)) continue;
      tried.add(match.subject);
      const earlier = await gateOn(match.subject);
      if (!earlier.allow) continue;
      onEarlierPass?.({
        sameAnswersAs: match.version,
        subject: match.subject,
        runs: earlier.runs,
        gates: earlier.results.map((g) => ({ gate: g.gate, testSet: g.testSet, pass: g.pass })),
      });
      return undefined;
    }
    return [
      {
        path: 'spec.evaluation',
        message: `refused by evaluation gates (${decision.refused.join(', ')}); run the test sets with subject ${candidate} first`,
      },
    ];
  };

  const serviceLifecycle = (tenant: string, service: string) =>
    lifecycleOf(configEntries, tenant, service);
  const compiled = compiledCapabilityCache(() => store.capabilities());
  const resync = async () => {
    compiled.invalidate();
    await sync();
  };
  const definitions: DefinitionStore = hidingInternalServices(
    {
      get: (...args) => store.get(...args),
      versions: (...args) => store.versions(...args),
      list: (...args) => store.list(...args),
      ...(store.listAcross ? { listAcross: store.listAcross.bind(store) } : {}),
      resolve: (...args) => store.resolve(...args),
      capabilities: () => compiled.get(),
      remove: async (...args) => {
        await store.remove(...args);
        await resync();
      },
      publish: async (...args) => {
        const archived = await archivedPublishRefusal(args[0], serviceLifecycle);
        if (archived) return archived;
        let earlierPass: EarlierPass | undefined;
        const service = publishedService(args[0]);
        const environmentsAt = async () =>
          service
            ? ((
                await configEntries.history(serviceEnvironmentsKind, service.tenant, service.id)
              ).at(-1)?.version ?? 0)
            : 0;
        const checkedAndStored = async () => {
          for (let attempt = 0; attempt < publishAttempts; attempt += 1) {
            earlierPass = undefined;
            const before = await environmentsAt();
            const problems = await checkBeforePublish(
              args[0],
              args[1],
              undefined,
              args[3] ?? {},
              (pass) => (earlierPass = pass),
            );
            if (problems) return { ok: false as const, errors: problems };
            const code = codeBlockProblems(args[0], args[3] ?? {}, input.blockOrigin);
            if (code.length > 0) return { ok: false as const, errors: code };
            if ((await environmentsAt()) === before) return store.publish(...args);
          }
          return {
            ok: false as const,
            stale: true as const,
            errors: [{ path: 'spec', message: environmentsMovedDuringPublish }],
          };
        };
        const result = service
          ? await serviceLock(configEntries)(service.tenant, service.id, checkedAndStored)
          : await checkedAndStored();
        if (result.ok) {
          await resync();
          await later.addressOnPublish()(result.version.definition, args[1], args[4]?.publisher);
        }
        if (result.ok && earlierPass) {
          const { kind, metadata } = result.version.definition;
          const target = `${kind}:${metadata.id}@${result.version.version}`;
          try {
            await input.audit?.({
              task: `publish-${crypto.randomUUID()}`,
              tenant: metadata.tenant,
              action: 'platform.service.publish.earlier-run',
              actor: args[1],
              at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
              outcome: 'applied',
              target,
              reason: earlierPassReason(earlierPass),
            });
          } catch (error) {
            input.logger?.('earlier-run publish audit not written', {
              target,
              error: String(error),
            });
          }
        }
        return result;
      },
    },
    {
      draftDefinition: async (tenant, id) =>
        (await serviceDrafts(configurables.store, store).draftOf(tenant, id))?.spec.definition,
      deletedInternal: async (tenant, id) =>
        (await configurables.store.history(deletedInternalServiceKind, tenant, id)).map(
          (e) => e.at,
        ),
    },
  );
  return { checkBeforePublish, compiled, definitions, resync, serviceLifecycle, sideEffectModules };
};

export type PublishingParts = ReturnType<typeof setupPublishing>;
