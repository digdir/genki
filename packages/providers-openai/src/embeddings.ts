import {
  authenticatedFetch,
  billedFailure,
  embeddingErrorFromStatus,
  EmbeddingError,
  type EmbeddingAdapter,
  type EmbeddingEndpointConfig,
} from '@genai/port-embedding';
import {
  ProviderAbortError,
  ProviderHttpError,
  providerJson,
  providerURL,
  unknownFields,
  type KnownFields,
} from '@genai/port-model';
import { z } from 'zod';
import type { EmbeddingResponse } from './wire.js';

const modelOptions = z.strictObject({ sendDimensions: z.boolean().default(false) });
type ModelOptions = z.infer<typeof modelOptions>;

const toEmbeddingError = (error: unknown): EmbeddingError => {
  if (error instanceof EmbeddingError) return error;
  if (error instanceof ProviderAbortError)
    return new EmbeddingError('cancelled', 'the request was cancelled');
  if (error instanceof ProviderHttpError)
    return embeddingErrorFromStatus(error.status, error.message, error.headers);
  return new EmbeddingError('unavailable', error instanceof Error ? error.message : String(error));
};

/** The documented answer, as the openai/embeddings@1 descriptor's wire shape has it. */
const documented: KnownFields = {
  object: true,
  model: true,
  data: [{ object: true, index: true, embedding: true }],
  usage: { prompt_tokens: true, total_tokens: true },
};

/** The tokens an answer says were billed, read before anything else in it can fail. */
const billedTokens = (response: unknown) => {
  const tokens = (response as { usage?: { prompt_tokens?: unknown } } | null)?.usage?.prompt_tokens;
  return typeof tokens === 'number' ? { inputTokens: tokens } : undefined;
};

export const openAiEmbeddingsApi = 'openai/embeddings@1';

export const openAiEmbeddings: EmbeddingAdapter<ModelOptions> = {
  api: { id: openAiEmbeddingsApi, family: 'openai' },
  modelOptions,

  connect(endpoint: EmbeddingEndpointConfig) {
    const fetch = authenticatedFetch(endpoint.credential, 'authorization', [], endpoint.fetch);
    const url = providerURL(endpoint.baseURL, '/embeddings');

    return {
      embed: async (model, texts, signal, options = {}) => {
        let billed: { inputTokens: number } | undefined;
        try {
          const response = (await providerJson({
            url,
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: {
              model: model.deployment,
              input: texts,
              encoding_format: 'float',
              ...(model.options.sendDimensions ? { dimensions: model.dimensions } : {}),
            },
            signal,
            maxRetries: options.maxRetries ?? endpoint.maxRetries,
            timeoutMs: endpoint.timeoutMs,
            fetch,
            errors: 'openai',
          })) as EmbeddingResponse;
          billed = billedTokens(response);
          const vectors: number[][] = new Array<number[]>(texts.length);
          for (const item of response.data) vectors[item.index] = item.embedding;
          const dropped = unknownFields(response, documented);
          return {
            vectors: Array.from(vectors, (v) => v ?? []),
            usage: { inputTokens: response.usage?.prompt_tokens ?? 0 },
            ...(dropped ? { dropped } : {}),
          };
        } catch (error) {
          throw billedFailure(toEmbeddingError(error), billed);
        }
      },
    };
  },
};
