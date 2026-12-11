import {
  createExperimentRouter,
  langfuseJudges,
  type LangfuseJudge,
  traceIdFor,
  mappedContent,
  langfuseDatasets,
  datasetName,
  createTraceExporter,
} from '@genai/providers-langfuse';
import { tracingEgress, pinnedFetch, allowOf } from '@genai/composition';
import { InMemoryTraceDeliveries, klarsprakChecklist, nynorskReference } from '@genai/jobs';
import type { TraceConnection, TraceSinks } from '../trace-connections.js';
import { testRunEnvironment, withTraceDatasets, traceDatasets } from '../trace-datasets.js';
import {
  InMemoryTestSetStore,
  InMemoryEvalRunStore,
  InMemoryFeedbackStore,
  InMemoryCandidateStore,
  type Evaluator,
  contractAssertions,
  retrievalRecall,
  trajectoryId,
  trajectoryChecks,
  researchChecksId,
  researchChecks,
  claimCoverageMetric,
} from '@genai/eval';
import { hidingInternalTestSets, isHiddenService } from '../internal-services.js';
import { feedbackToModules } from '../platform-modules.js';
import { platformRefusalPatterns } from '../refusal-patterns.js';
import type { Capability as KernelCapability } from '@genai/kernel';
import { evalCapabilityId } from '../draft-runner.js';
import { trackedWork } from '../tracked-work.js';
import { enrichmentOutputTokens } from '../dataset-enrichment.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { Later } from './later.js';

/** Trace sinks, Langfuse judges, the eval stores and the platform's own tracked work. */
export const setupTracing = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'platformTenant' | 'taskStore' | 'tenantSecrets'> &
    Pick<HostingParts, 'webhooks'>,
  later: Pick<Later, 'definitions' | 'modules'>,
) => {
  const { configEntries, platformTenant, taskStore, tenantSecrets, webhooks } = deps;
  const experiments = createExperimentRouter();
  const sinkEgress = tracingEgress(input.egress ?? {}, input.tracing?.devMode);
  const traceDeliveries = input.traceDeliveries ?? new InMemoryTraceDeliveries();
  const langfuseOf = async (tenant: string, connection: TraceConnection) =>
    langfuseJudges({
      host: connection.host,
      publicKey: connection.publicKey,
      secretKey: await tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
      fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
    });
  const sinkJudgeOf = (j: LangfuseJudge, connection: TraceConnection) => ({
    id: j.id,
    name: j.rule.name,
    source: `Langfuse (${connection.id})`,
    ...(j.evaluator.model
      ? { model: `${j.evaluator.model.provider}/${j.evaluator.model.model}` }
      : {}),
    version: String(j.evaluator.version),
    dataType: j.evaluator.dataType,
    fields: j.rule.mapping,
    // A judge on a connection without answer text would be paid for and judge nothing.
    ...(j.refused
      ? { refused: j.refused }
      : connection.content
        ? {}
        : {
            refused: {
              reason: 'no-content' as const,
              connection: connection.id,
              message: `${j.rule.name} has nothing to judge: the connection ${connection.id} gets no answer text`,
            },
          }),
    snapshot: j,
  });
  const traceSinks: TraceSinks = {
    traceIdOf: (task) => traceIdFor(task),
    judges: async (tenant, connection) =>
      (await (await langfuseOf(tenant, connection)).list(connection.id)).map((j) =>
        sinkJudgeOf(j, connection),
      ),
    forRun: async (tenant, connection, run) => {
      const found = await (
        await langfuseOf(tenant, connection)
      ).forRun(connection.id, {
        tenant,
        environment: testRunEnvironment,
        experimentName: `${run.testSet} v${run.version}`,
        ...(run.dataset ? { dataset: run.dataset } : {}),
      });
      return {
        judges: found.judges.map((j) => sinkJudgeOf(j, connection)),
        elsewhere: found.elsewhere.map((j) => sinkJudgeOf(j, connection)),
        refusing: found.refusing,
      };
    },
    sourceOf: (connection) => `Langfuse (${connection.id})`,
    sharedScores: async (tenant, connection) => (await langfuseOf(tenant, connection)).shared(),
    judgeOf: (connection, block) => block.startsWith(`langfuse:${connection}/`),
    isSinkJudge: (judge) => judge.startsWith('langfuse:'),
    annotations: async (tenant, connection) => (await langfuseOf(tenant, connection)).annotations(),
    // langfuse:<connection>/<rule> calibrates langfuse:<tenant>/<connection>/<rule> (ADR 0040).
    calibrationKey: (tenant, evaluator) => evaluator.replace(/^langfuse:/, `langfuse:${tenant}/`),
    experimentUrl: async (tenant, connection, run) =>
      (await langfuseOf(tenant, connection)).experimentUrl(run),
    fieldsOf: (judges) => mappedContent(judges.map((j) => j.snapshot as LangfuseJudge)),
    dataset: async (tenant, connection, service, testSet) =>
      langfuseDatasets({
        host: connection.host,
        publicKey: connection.publicKey,
        secretKey: await tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
        fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
      }).ensure(datasetName(service, testSet)),
    open: (run, tenant, connection, beforeSend, fields = [], dataset) =>
      experiments.open(
        run,
        createTraceExporter(
          {
            endpoint: new URL('/api/public/otel', connection.host).toString(),
            auth: {
              kind: 'langfuse',
              publicKey: connection.publicKey,
              secretKey: 'secret://sink/key',
            },
            // Only what the run's judges map, and only to a connection that receives content.
            content: connection.content && fields.length > 0,
            fields: fields.filter(
              (f) => f === 'input' || f === 'output' || f === 'expected_output',
            ),
            // Every agency's test runs land apart from its live traffic (ADR 0040).
            environment: testRunEnvironment,
          },
          {
            secrets: {
              resolve: () =>
                tenantSecrets.resolveFor(tenant, connection.secretKey, [connection.host]),
            },
            tasks: async (id) => (await taskStore.get(id))?.task,
            fetch: pinnedFetch(sinkEgress, allowOf(connection.host)),
            serviceName: 'genai-eval',
            ...(beforeSend ? { beforeSend } : {}),
            experiments: true,
            ...(dataset ? { dataset } : {}),
          },
        ),
        tenant,
      ),
    close: (run) => experiments.close(run),
  };
  const baseEvalStores = input.evalStores ?? {
    testSets: new InMemoryTestSetStore(),
    runs: new InMemoryEvalRunStore(),
    feedback: new InMemoryFeedbackStore(),
    candidates: new InMemoryCandidateStore(),
  };
  const evalStores = {
    ...baseEvalStores,
    testSets: hidingInternalTestSets(
      withTraceDatasets(
        baseEvalStores.testSets,
        traceDatasets({
          configEntries,
          traceSinks,
          testSets: baseEvalStores.testSets,
          ...(input.logger ? { log: input.logger } : {}),
        }),
      ),
      (tenant, id) => isHiddenService(later.definitions(), tenant, id),
    ),
    feedback: feedbackToModules(
      webhooks.feedback(baseEvalStores.feedback, taskStore),
      taskStore,
      () => later.modules(),
    ),
  };
  const evaluators =
    input.evaluators ??
    new Map<string, Evaluator>([
      ['contract', contractAssertions(platformRefusalPatterns)],
      ['retrieval', retrievalRecall()],
      [trajectoryId, trajectoryChecks()],
      [researchChecksId, researchChecks()],
      ['claim-coverage', claimCoverageMetric()],
      ['klarsprak-checklist', klarsprakChecklist()],
      ['nynorsk-reference', nynorskReference()],
    ]);
  const evalCapability: KernelCapability = {
    descriptor: {
      id: evalCapabilityId,
      version: '1',
      tenant: platformTenant,
      availableTo: '*',
      title: 'Evaluering',
      description: 'Kjører et testsett mot en tjeneste',
      input: {},
      interaction: ['unary'],
      accepts: ['application/json'],
      produces: ['application/json'],
      emits: [],
      oversight: { interrupts: false, riskClass: 'minimal', aiDisclosure: '' },
    },
    strategy: { id: 'platform.eval.run', version: '1' },
    config: {},
    grants: [],
  };
  const enrichmentWork = trackedWork({
    id: 'platform/dataset-enrichment',
    title: 'Berikelse av datasett',
    platformTenant,
    outputTokens: enrichmentOutputTokens,
  });
  const datasetSearchWork = trackedWork({
    id: 'platform/dataset-search',
    title: 'Søk i datasett',
    platformTenant,
    outputTokens: 1,
  });
  return {
    baseEvalStores,
    datasetSearchWork,
    enrichmentWork,
    evalCapability,
    evalStores,
    evaluators,
    experiments,
    langfuseOf,
    traceDeliveries,
    traceSinks,
  };
};

export type TracingParts = ReturnType<typeof setupTracing>;
