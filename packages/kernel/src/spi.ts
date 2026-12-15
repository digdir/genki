import type {
  CapabilityDescriptor,
  EvaluationContext,
  QuestionReading,
  Event,
  EventAudience,
  Input,
  Part,
  Principal,
  Ref,
  ResearchPlan,
  ResourceProvenance,
  ServiceProvenance,
  Task,
  Usage,
} from '@genai/contracts';
import type { GateRecord, PayloadGuard, Residency, UseOptions } from './gate.js';

export const KERNEL_MAJOR = 1;

export type Feature = 'interrupts' | 'checkpoint' | 'artifacts' | 'duplex' | 'subinvoke';

export const supportedFeatures: readonly Feature[] = ['interrupts', 'checkpoint', 'subinvoke'];

export interface Grant {
  port: string;
  ref: Ref;
}

export interface Capability<C = unknown> {
  descriptor: CapabilityDescriptor;
  strategy: { id: string; version: string };
  config: C;
  grants: Grant[];
  budget?: Usage;
  deadlineMs?: number;
}

export type Emitted<D = unknown> = Pick<Event<D>, 'type' | 'data'> &
  Partial<Pick<Event<D>, 'v' | 'fallback' | 'audience' | 'span'>>;

export interface Strategy<C = unknown> {
  id: string;
  version: string;
  requires: { kernel: number; ports: string[]; features: Feature[] };
  run(ctx: InvocationContext, input: Input, config: C): AsyncIterable<Emitted>;
  resume?(
    ctx: InvocationContext,
    checkpoint: unknown,
    response: Input,
    config: C,
  ): AsyncIterable<Emitted>;
}

export type Decision = { allow: true } | { allow: false; reason: string };

export type PolicyAction =
  'invoke' | 'read' | 'read-audit' | 'resume' | 'cancel' | 'annotate' | `use:${string}`;

export interface PolicyDecisionPoint {
  decide(principal: Principal, action: PolicyAction, resource: Ref): Promise<Decision>;
}

/** How a metered call ended, as the provider said: kept on its usage event. */
export interface CallEnd {
  finishReason?: string;
  refusalCategory?: string;
}

export interface PortContext {
  tenant: string;
  principal: Principal;
  task: string;
  capability?: string;
  signal: AbortSignal;
  meter(usage: Usage, model?: Ref, end?: CallEnd): Promise<void>;
  outputLimit?(): number | undefined;
  provenance?(resource: ResourceProvenance): Promise<void>;
  guards?: readonly PayloadGuard[];
  serviceResidency?: Residency;
  unmaskedMedia?: readonly string[];
  audit?(record: GateRecord): Promise<void>;
}

export interface PortProvider<P = unknown> {
  open(ref: Ref, ctx: PortContext): P;
}

export type StateScope = 'task' | 'thread' | 'principal';

export interface StateHandle {
  get<T>(scope: StateScope, key: string): Promise<{ v: number; value: T } | undefined>;
  put(scope: StateScope, key: string, value: unknown, expectV?: number): Promise<number>;
  checkpoint(value: unknown): Promise<void>;
}

export interface Budget {
  remaining(): Usage | undefined;
  charge(usage: Usage, model?: Ref): Promise<void>;
}

/** Who the user is and what the assistant remembers of them, read by the server, never from the request. */
export interface UserContext {
  goal?: string;
  about?: { role?: string; subjects?: string[]; note?: string };
  memories?: string[];
}

/** How the user steers this turn: an edited plan, or an earlier answer to rewrite; built by the server, never from the request. */
export interface TurnSteering {
  plan?: ResearchPlan;
  refine?: Record<string, unknown>;
  followUps?: true;
  mode?: string;
}

export interface InvocationContext {
  principal: Principal;
  capability: CapabilityDescriptor;
  service: ServiceProvenance;
  responder?: Principal;
  tenant: string;
  task: string;
  thread?: string;
  /** The user's own instructions (a project's goal), read by the server from the thread; the guard adds them to answer calls. */
  userInstructions?: string;
  userContext?: UserContext;
  steering?: TurnSteering;
  /** The id of the thread's project, read by the server from the caller's own thread; its documents are searched beside the datasets. */
  project?: string;
  entryPoint?: string;
  signal: AbortSignal;
  budget: Budget;
  state: StateHandle;
  use<P>(port: string, ref: Ref, options?: UseOptions): Promise<P>;
  invoke(capabilityId: string, input: Input, options?: SubInvokeOptions): Promise<Run>;
}

export type SubInvokeOptions = Pick<InvokeOptions, 'evaluation'>;

export interface Run {
  task: string;
  events: AsyncIterable<Event>;
  result: Promise<Part[]>;
}

export interface InvokeOptions {
  thread?: string;
  /** Read by the server from the caller's own thread, never from the request; not kept for a resume. */
  userInstructions?: string;
  /** Read by the server for the caller, never from the request; not kept for a resume. */
  userContext?: UserContext;
  /** Built by the server for this turn, never from the request; not kept for a resume. */
  steering?: TurnSteering;
  /** The caller's own project of the thread, read by the server, never from the request; not kept for a resume. */
  project?: string;
  entryPoint?: string;
  deadlineMs?: number;
  budget?: Usage;
  maxOutputTokens?: number;
  /** Recorded for audit beside the input, never in it; the strategy does not receive it. */
  evaluation?: EvaluationContext;
  /** The files the question waited on, recorded beside the input like `evaluation` (#1316). */
  reading?: QuestionReading;
  environment?: string;
}

export interface ResumeOptions {
  /** The person the platform answers for; only an operator caller may name one. */
  onBehalfOf?: Principal;
}

export interface EventsOptions {
  fromSeq?: number;
  audience?: EventAudience;
}

export interface Annotation {
  type: 'kernel.score' | 'kernel.feedback';
  data: unknown;
}

export interface Kernel {
  describe(principal: Principal): Promise<CapabilityDescriptor[]>;
  invoke(
    principal: Principal,
    capabilityId: string,
    input: Input,
    options?: InvokeOptions,
  ): Promise<Run>;
  resume(
    principal: Principal,
    task: string,
    interrupt: string,
    response: Input,
    options?: ResumeOptions,
  ): Promise<Run>;
  cancel(principal: Principal, task: string): Promise<void>;
  task(principal: Principal, task: string): Promise<Task>;
  events(
    principal: Principal,
    task: string,
    options?: EventsOptions,
  ): Promise<AsyncIterable<Event>>;
  annotate(principal: Principal, task: string, annotation: Annotation): Promise<void>;
  pending(principal: Principal): Promise<Task[]>;
}

export type KernelErrorCode =
  | 'not_found'
  | 'forbidden'
  | 'budget_exceeded'
  | 'deadline_exceeded'
  | 'limit_exceeded'
  | 'invalid_event'
  | 'invalid_state'
  | 'interrupted'
  | 'cancelled'
  | 'misconfigured'
  | 'quota_exhausted'
  | 'server_stopped';

export class KernelError extends Error {
  constructor(
    readonly code: KernelErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'KernelError';
  }
}

const secondsToNextMonth = (now: Date) =>
  Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - now.getTime()) / 1000);

export const costCapReachedPrefix = 'the service has used its cost cap';

export const quotaExhaustedProblem = (error: unknown, now = new Date()) =>
  error instanceof KernelError &&
  error.code === 'quota_exhausted' &&
  error.message.startsWith(costCapReachedPrefix)
    ? {
        type: 'urn:genai:problem:service-cost-cap-reached' as const,
        title: 'The service has used its cost cap',
        status: 429 as const,
        detail: error.message,
        retryAfterSeconds: secondsToNextMonth(now),
      }
    : error instanceof KernelError && error.code === 'quota_exhausted'
      ? {
          type: 'urn:genai:problem:quota-exhausted' as const,
          title: 'The monthly token quota is used up',
          status: 429 as const,
          detail: 'The organisation has used its monthly token quota for this month.',
          retryAfterSeconds: secondsToNextMonth(now),
        }
      : undefined;
