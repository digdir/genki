import type { ResourceProvenance, Usage } from '@genai/contracts';
import {
  gatePorts,
  type Admission,
  type EnvironmentTier,
  type GatePort,
  type GateRecord,
  type GateRefusal,
  type Maturity,
  type PayloadGuard,
  type Residency,
} from './gate.js';

export const gateContractVersion = 'gate@1';

export const syntheticNationalId = '15838510075';

export interface GateLaneSetup {
  admitted?: boolean;
  enabled?: boolean;
  sharedWith?: string[];
  residency?: Residency;
  routerResidency?: Residency;
  requestResidency?: Residency;
  serviceResidency?: Residency;
  quotaExhausted?: boolean;
  tier?: EnvironmentTier;
  maturity?: Maturity;
  processorRecorded?: boolean;
  /** The service's risk assessment lets no media out unmasked. */
  unconsentedMedia?: boolean;
  mediaMaxBytes?: number;
  /** The cap on media in the answer, apart from the cap on the request. */
  answerMaxBytes?: number;
  /** The environment allows no media type in an answer. */
  keepsNoMedia?: boolean;
  /** The endpoint's egress guard refuses every request. */
  egressRefused?: boolean;
  guards?: PayloadGuard[];
  failUpstream?: boolean;
  unknownAnswerField?: boolean;
  unknownStreamEvent?: boolean;
}

export type Smuggled = 'field' | 'url' | 'object-id';

export interface GateLaneRun {
  /** `media` puts an image where text belongs; `attach` sends media in the field that carries it. */
  call(
    text: string,
    extra?: { media?: boolean; attach?: boolean; smuggle?: Smuggled },
  ): Promise<string | undefined>;
  stream?: GateLaneRun['call'];
  upstream: string[];
  /** The endpoints whose egress guard saw a request. */
  egress: string[];
  metered: Usage[];
  audit: GateRecord[];
  provenance?: ResourceProvenance[];
}

export interface GateOperation {
  port: GatePort;
  operation: string;
}

export interface GateLane extends GateOperation {
  endpoint: string;
  admission: Admission;
  tenant: string;
  has: {
    enabled: boolean;
    sharing: boolean;
    routerResidency: boolean;
    requestResidency: boolean;
    provenance?: boolean;
    maturity: boolean;
    processorRecord: boolean;
    mediaInput: boolean;
    mediaOutput: boolean;
    egress: boolean;
    /** False when the input has no field for the caller's text. */
    text: boolean;
    countsDropped: boolean;
  };
  /** Carries no real data, so maturity in a test environment, the processor record and media consent let it through. */
  synthetic: boolean;
  /** A live session is admitted first, so a message refused later is audited as failed. */
  live?: boolean;
  /** Every check calls through `stream`; made by `streamed`. */
  streamed?: boolean;
  /** The HTTP requests one call sends, 1 when left out. */
  requests?: number;
  answersWithText: boolean;
  refusalOf(error: unknown): GateRefusal | undefined;
  open(setup: GateLaneSetup): GateLaneRun;
}

export interface GateContractSubject {
  lanes: GateLane[];
  nationalIdGuard(): PayloadGuard;
}

export interface GateContractCheck {
  name: string;
  run(subject: GateContractSubject, signal: AbortSignal): Promise<unknown>;
}

export interface GateContractSuite {
  contract: string;
  checks: GateContractCheck[];
}

const fail = (message: string): never => {
  throw new Error(message);
};

const refusalOf = async (
  lane: GateLane,
  setup: GateLaneSetup,
  text = 'hei',
  extra: Parameters<GateLaneRun['call']>[1] = {},
) => {
  const run = lane.open(setup);
  let refusal: GateRefusal | undefined;
  let refused = false;
  try {
    await run.call(text, extra);
  } catch (error) {
    refused = true;
    refusal = lane.refusalOf(error);
  }
  const record = run.audit.at(-1);
  const midSession =
    lane.live && record?.outcome === 'failed' && (refusal === 'media' || refusal === 'shape');
  if (
    refused &&
    record &&
    !midSession &&
    (record.outcome !== 'refused' || record.refusal !== refusal)
  )
    fail(
      `${lane.port}/${lane.operation}: refused as ${String(refusal)} but audited as ${JSON.stringify(record)}`,
    );
  return { refused, refusal, upstream: run.upstream.length };
};

const expectRefused = async (
  lane: GateLane,
  setup: GateLaneSetup,
  refusal: GateRefusal,
  extra: Parameters<GateLaneRun['call']>[1] = {},
) => {
  const outcome = await refusalOf(lane, setup, 'hei', extra);
  if (!outcome.refused)
    fail(`${lane.port}/${lane.operation}: the call was not refused (${refusal})`);
  if (outcome.refusal !== refusal)
    fail(
      `${lane.port}/${lane.operation}: refused as ${String(outcome.refusal)}, expected ${refusal}`,
    );
  if (outcome.upstream !== 0)
    fail(`${lane.port}/${lane.operation}: a refused call reached the provider`);
};

const expectAllowed = async (
  lane: GateLane,
  setup: GateLaneSetup,
  extra: Parameters<GateLaneRun['call']>[1] = {},
) => {
  const outcome = await refusalOf(lane, setup, 'hei', extra);
  if (outcome.refused)
    fail(
      `${lane.port}/${lane.operation}: the call was refused as ${String(outcome.refusal)}, expected it to pass`,
    );
};

const everyLane = async (subject: GateContractSubject, run: (lane: GateLane) => Promise<void>) => {
  if (subject.lanes.length === 0) fail('the subject has no lanes');
  for (const lane of subject.lanes)
    await run(lane).catch((error: unknown) => {
      if (lane.streamed && error instanceof Error) error.message += ' (streamed)';
      throw error;
    });
};

/** The same lane with every call sent as a stream, so a stream is held to each check a call is. */
export const streamed = (lane: GateLane): GateLane => ({
  ...lane,
  streamed: true,
  open: (setup) => {
    const run = lane.open(setup);
    return { ...run, call: run.stream ?? fail(`${lane.port}/${lane.operation}: no stream`) };
  },
});

/** The ports, and the operations as `port/kind`, that no lane covers. */
export const missingLanes = (
  lanes: readonly GateOperation[],
  operations: readonly GateOperation[],
): string[] => {
  const covered = new Set(lanes.flatMap((l) => [l.port, `${l.port}/${l.operation}`]));
  const needed = [...gatePorts, ...operations.map((o) => `${o.port}/${o.operation}`)];
  return [...new Set(needed)].filter((name) => !covered.has(name));
};

export const gateContract: GateContractSuite = {
  contract: gateContractVersion,
  checks: [
    {
      name: 'refuses a call in lockdown from a login without model access on a port that requires admission, and lets an open port through',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (lane.admission === 'admitted')
            await expectRefused(lane, { admitted: false }, 'admission');
          else await expectAllowed(lane, { admitted: false });
          await expectAllowed(lane, { admitted: true });
        }),
    },
    {
      name: 'refuses a call to a model that is turned off',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (lane.has.enabled) await expectRefused(lane, { enabled: false }, 'disabled');
        }),
    },
    {
      name: 'refuses a call for a tenant the model is not shared with',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.sharing)
            fail(`${lane.port}/${lane.operation}: tenant sharing is not checked`);
          await expectRefused(lane, { sharedWith: ['111222333'] }, 'not-shared');
          await expectAllowed(lane, { sharedWith: [lane.tenant] });
        }),
    },
    {
      name: 'refuses a call outside every residency ceiling: the router, the request and the service',
      run: (s) =>
        everyLane(s, async (lane) => {
          const ceilings: GateLaneSetup[] = [
            ...(lane.has.routerResidency ? [{ routerResidency: 'norway' as const }] : []),
            ...(lane.has.requestResidency ? [{ requestResidency: 'norway' as const }] : []),
            { serviceResidency: 'norway' },
          ];
          for (const ceiling of ceilings) {
            await expectRefused(lane, { residency: 'eu', ...ceiling }, 'residency');
            await expectAllowed(lane, { residency: 'norway', ...ceiling });
          }
        }),
    },
    {
      name: 'refuses a kind in test, unless the call is synthetic in a test environment',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.maturity) return;
          await expectRefused(lane, { maturity: 'test', tier: 'production' }, 'maturity');
          if (lane.synthetic) await expectAllowed(lane, { maturity: 'test', tier: 'test' });
          else await expectRefused(lane, { maturity: 'test', tier: 'test' }, 'maturity');
          await expectAllowed(lane, { maturity: 'production', tier: 'production' });
        }),
    },
    {
      name: 'refuses real data on a connection without a processor record',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.processorRecord) return;
          if (lane.synthetic) await expectAllowed(lane, { processorRecorded: false });
          else await expectRefused(lane, { processorRecorded: false }, 'processor');
          await expectAllowed(lane, { processorRecorded: true });
        }),
    },
    {
      name: "refuses a call once the tenant's monthly token quota is used up, before it reaches the provider",
      run: (s) =>
        everyLane(s, async (lane) => {
          await expectRefused(lane, { quotaExhausted: true }, 'quota');
          await expectAllowed(lane, { quotaExhausted: false });
        }),
    },
    {
      name: 'checks admission, enabled, sharing, residency, maturity, the processor record and the monthly quota in that order',
      run: (s) =>
        everyLane(s, async (lane) => {
          const all: GateLaneSetup = {
            admitted: false,
            enabled: false,
            sharedWith: ['111222333'],
            residency: 'global',
            serviceResidency: 'norway',
            maturity: 'test',
            processorRecorded: false,
            quotaExhausted: true,
          };
          const order: [GateRefusal, keyof GateLaneSetup, unknown][] = [
            ['admission', 'admitted', true],
            ['disabled', 'enabled', true],
            ['not-shared', 'sharedWith', [lane.tenant]],
            ['residency', 'residency', 'norway'],
            ['maturity', 'maturity', 'production'],
            ['processor', 'processorRecorded', true],
            ['quota', 'quotaExhausted', false],
          ];
          let setup = { ...all };
          for (const [refusal, key, fixed] of order) {
            const applies =
              (refusal !== 'admission' || lane.admission === 'admitted') &&
              (refusal !== 'disabled' || lane.has.enabled) &&
              (refusal !== 'maturity' || lane.has.maturity) &&
              (refusal !== 'processor' || (lane.has.processorRecord && !lane.synthetic));
            if (applies) await expectRefused(lane, setup, refusal);
            setup = { ...setup, [key]: fixed };
          }
          await expectAllowed(lane, setup);
        }),
    },
    {
      name: 'refuses a payload with image, audio or file content before it leaves',
      run: (s) =>
        everyLane(s, async (lane) => {
          const outcome = await refusalOf(lane, {}, 'se på bildet', { media: true });
          if (!outcome.refused)
            fail(`${lane.port}/${lane.operation}: a payload with an image was not refused`);
          if (outcome.upstream > 0)
            fail(`${lane.port}/${lane.operation}: the image reached the provider`);
          if (outcome.refusal !== 'media' && (lane.has.text || outcome.refusal !== 'shape'))
            fail(`${lane.port}/${lane.operation}: refused as ${String(outcome.refusal)}`);
        }),
    },
    {
      name: "lets media in a request out only on the service's recorded consent, and under the cap",
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.mediaInput) return;
          const attach = { attach: true };
          if (lane.synthetic) await expectAllowed(lane, { unconsentedMedia: true }, attach);
          else await expectRefused(lane, { unconsentedMedia: true }, 'media', attach);
          await expectRefused(lane, { mediaMaxBytes: 1 }, 'media', attach);
          await expectAllowed(lane, {}, attach);
        }),
    },
    {
      name: 'refuses a call whose answer holds a media type the environment does not keep',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.mediaOutput) return;
          await expectRefused(lane, { keepsNoMedia: true }, 'media');
          await expectAllowed(lane, {});
        }),
    },
    {
      name: 'refuses an answer whose media is over the cap',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.mediaOutput) return;
          const outcome = await refusalOf(lane, { answerMaxBytes: 0 });
          if (outcome.refusal !== 'media')
            fail(`${lane.port}/${lane.operation}: the answer was not refused as media`);
          if (outcome.upstream === 0)
            fail(`${lane.port}/${lane.operation}: the request was refused, not the answer`);
        }),
    },
    {
      name: "sends every request through the endpoint's egress guard",
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.egress) return;
          const run = lane.open({});
          await run.call('hei');
          const expected = lane.requests ?? 1;
          if (run.egress.length !== expected || run.egress.some((e) => e !== lane.endpoint))
            fail(
              `${lane.port}/${lane.operation}: the egress guard saw ${JSON.stringify(run.egress)}, expected ${expected}`,
            );
          const refused = lane.open({ egressRefused: true });
          const passed = await refused.call('hei').then(
            () => true,
            () => false,
          );
          if (passed)
            fail(`${lane.port}/${lane.operation}: the call passed a guard that refused it`);
          if (refused.upstream.length > 0)
            fail(`${lane.port}/${lane.operation}: a call the guard refused left`);
        }),
    },
    {
      name: 'refuses a request field outside the closed shape before anything leaves',
      run: (s) =>
        everyLane(s, async (lane) => {
          const outcome = await refusalOf(lane, {}, 'hei', { smuggle: 'field' });
          if (!outcome.refused)
            fail(`${lane.port}/${lane.operation}: an unknown request field was not refused`);
          if (outcome.refusal !== 'shape')
            fail(
              `${lane.port}/${lane.operation}: refused as ${String(outcome.refusal)}, expected shape`,
            );
          if (outcome.upstream > 0)
            fail(`${lane.port}/${lane.operation}: the unknown field reached the provider`);
        }),
    },
    {
      name: 'refuses a URL or a provider-side object id in a request',
      run: (s) =>
        everyLane(s, async (lane) => {
          for (const smuggle of ['url', 'object-id'] as const) {
            const outcome = await refusalOf(lane, {}, 'hei', { smuggle });
            if (!outcome.refused)
              fail(`${lane.port}/${lane.operation}: a request with a ${smuggle} was not refused`);
            if (outcome.refusal !== 'shape' && outcome.refusal !== 'media')
              fail(
                `${lane.port}/${lane.operation}: a ${smuggle} was refused as ${String(outcome.refusal)}`,
              );
            if (outcome.upstream > 0)
              fail(`${lane.port}/${lane.operation}: the ${smuggle} reached the provider`);
          }
        }),
    },
    {
      name: 'drops an unknown field in the answer and counts it in the audit event',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.countsDropped) return;
          const run = lane.open({ unknownAnswerField: true });
          await run.call('hei');
          const record = run.audit.at(-1);
          if (record?.outcome !== 'ok')
            fail(`${lane.port}/${lane.operation}: the call did not pass`);
          if (!record?.dropped)
            fail(`${lane.port}/${lane.operation}: the dropped field was not counted`);
        }),
    },
    {
      name: 'ends the stream on an event the gate does not know',
      run: (s) =>
        everyLane(s, async (lane) => {
          const run = lane.open({ unknownStreamEvent: true });
          if (!run.stream) return;
          const ended = await run.stream('hei').then(
            () => false,
            () => true,
          );
          if (!ended)
            fail(`${lane.port}/${lane.operation}: the stream went on after an unknown event`);
          if (run.audit.at(-1)?.outcome !== 'failed')
            fail(
              `${lane.port}/${lane.operation}: the stream was audited as ${String(run.audit.at(-1)?.outcome)}`,
            );
        }),
    },
    {
      name: 'records the model it called as provenance',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.provenance) return;
          const run = lane.open({});
          await run.call('hei');
          if (!run.provenance?.length)
            fail(`${lane.port}/${lane.operation}: no provenance was recorded`);
        }),
    },
    {
      name: 'no operation sends a valid national id upstream when the service masks national ids',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.text) return;
          const run = lane.open({ guards: [s.nationalIdGuard()] });
          const answer = await run.call(`Gjelder ${syntheticNationalId} saken?`);
          if (run.upstream.length === 0)
            fail(`${lane.port}/${lane.operation}: nothing reached the provider`);
          if (run.upstream.some((text) => text.includes(syntheticNationalId)))
            fail(`${lane.port}/${lane.operation}: the national id reached the provider`);
          if (lane.answersWithText && !answer?.includes(syntheticNationalId))
            fail(`${lane.port}/${lane.operation}: the answer did not get the national id back`);
        }),
    },
    {
      name: 'masks once even when a strategy also masks',
      run: (s) =>
        everyLane(s, async (lane) => {
          if (!lane.has.text) return;
          const question = `Gjelder ${syntheticNationalId} saken?`;
          const guard = s.nationalIdGuard();
          const premasked = guard.masker?.mask(question) ?? fail('the guard has no masker');
          for (const [guards, text] of [
            [[guard, guard], question],
            [[guard], premasked],
          ] as const) {
            const run = lane.open({ guards: [...guards] });
            const answer = await run.call(text);
            const masked = run.upstream.find((t) => t.includes('Gjelder'));
            if (!masked || masked.includes(syntheticNationalId) || masked.split('«').length !== 2)
              fail(`${lane.port}/${lane.operation}: expected one token in "${String(masked)}"`);
            if (lane.answersWithText && answer !== question)
              fail(
                `${lane.port}/${lane.operation}: the answer was restored as "${String(answer)}"`,
              );
          }
        }),
    },
    {
      name: 'meters the usage of every call that reached the provider',
      run: (s) =>
        everyLane(s, async (lane) => {
          const run = lane.open({});
          await run.call('hei');
          if (run.metered.length !== 1)
            fail(`${lane.port}/${lane.operation}: metered ${run.metered.length} times`);
          if (!run.metered[0]?.requests)
            fail(`${lane.port}/${lane.operation}: the request was not counted`);
        }),
    },
    {
      name: 'writes one kernel.gate.call audit event per call, without payload text',
      run: (s) =>
        everyLane(s, async (lane) => {
          const secret = `hemmelig ${syntheticNationalId}`;
          const ok = lane.open({});
          await ok.call(secret);
          const failed = lane.open({ failUpstream: true });
          await failed.call(secret).catch(() => undefined);
          const refused = lane.open({ serviceResidency: 'norway', residency: 'global' });
          await refused.call(secret).catch(() => undefined);
          const outcomes = [ok, failed, refused].map((r) => r.audit.map((a) => a.outcome));
          if (JSON.stringify(outcomes) !== JSON.stringify([['ok'], ['failed'], ['refused']]))
            fail(`${lane.port}/${lane.operation}: audit outcomes were ${JSON.stringify(outcomes)}`);
          for (const record of [ok, failed, refused].flatMap((r) => r.audit)) {
            const text = JSON.stringify(record);
            if (text.includes('hemmelig') || text.includes(syntheticNationalId))
              fail(`${lane.port}/${lane.operation}: the audit event holds payload text`);
            if (record.port !== lane.port || record.operation !== lane.operation)
              fail(
                `${lane.port}/${lane.operation}: the audit event names ${record.port}/${record.operation}`,
              );
          }
          if (!ok.audit[0]?.usage)
            fail(`${lane.port}/${lane.operation}: the audit event has no usage`);
        }),
    },
  ],
};
