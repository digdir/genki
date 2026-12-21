import type { ProviderFailure, UnitPrices, Usage } from '@genai/contracts';
import { encodeBase64, isMediaInput, type InlineMedia, type MediaInput } from '@genai/kernel';
import type { ParameterRules, TunableParameter } from './parameters.js';

export const residencies = ['norway', 'eu', 'global'] as const;
export type Residency = (typeof residencies)[number];

export const residencyAllows = (allowed: Residency, actual: Residency) =>
  residencies.indexOf(actual) <= residencies.indexOf(allowed);

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatImage {
  /** Base64 from the caller; the gate hands the adapter the bytes it admitted. */
  image: InlineMedia | MediaInput;
  detail?: 'low' | 'high';
}

/** The image as a data URL, the one form the providers take inline. */
export const imageDataUrl = ({ image }: ChatImage) =>
  `data:${image.mediaType};base64,${isMediaInput(image) ? encodeBase64(image.body) : image.data}`;

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: ChatImage[] }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[]; continuation?: unknown }
  | { role: 'tool'; content: string; toolCallId: string };

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const defaultMaxOutputTokens = 4000;

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  reasoning?: 'low' | 'medium' | 'high';
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  /** Marks a call that writes the answer the user reads; only these get language instructions. */
  purpose?: 'answer';
}

export type FinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other';

export interface StopDetail {
  category?: string;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: FinishReason;
  /** Why the provider stopped, when it says more than the finish reason: the category of a refusal. */
  stopDetail?: StopDetail;
  usage: Usage;
  servedModel: string;
  continuation?: unknown;
  droppedParameters?: TunableParameter[];
  /** Fields of the provider's answer the adapter left out; the gate records the count. */
  dropped?: number;
}

export type ChatChunk = { kind: 'delta'; text: string } | { kind: 'done'; result: ChatResult };

export const capabilities = ['stream', 'tools', 'json-schema', 'reasoning', 'vision'] as const;
export type Capability = (typeof capabilities)[number];

export const builtInOperations = ['chat', 'decide'] as const;
export type BuiltInOperation = (typeof builtInOperations)[number];
export type Operation = string;
export const operationKindPattern = /^[a-z][a-z0-9-]*$/;

export interface ModelInfo {
  id: string;
  residency: Residency;
  capabilities: Capability[];
  operations?: Operation[];
  contextWindow?: number;
  parameters?: ParameterRules;
  prices?: UnitPrices;
}

export interface ModelPort {
  info(): ModelInfo;
  chat(request: ChatRequest): Promise<ChatResult>;
  chatStream(request: ChatRequest): AsyncIterable<ChatChunk>;
}

export type ModelErrorCode =
  | 'rate_limited'
  | 'unavailable'
  | 'content_filtered'
  | 'bad_request'
  | 'unauthorized'
  | 'cancelled'
  | 'residency'
  | 'unsupported'
  | 'refused';

export class ModelError extends Error {
  constructor(
    readonly code: ModelErrorCode,
    message: string,
    readonly provider?: ProviderFailure,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}
