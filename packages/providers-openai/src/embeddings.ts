import {
  authenticatedFetch,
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
} from '@genai/port-model';
import { z } from 'zod';
import { unknownFields, type KnownFields } from './unknown-fields.js';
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

export const openAiEmbeddingsApi = 'openai/embeddings@1';

export const openAiEmbeddings: EmbeddingAdapter<ModelOptions> = {
  api: { id: openAiEmbeddingsApi, family: 'openai' },
  modelOptions,

  connect(endpoint: EmbeddingEndpointConfig) {
    const fetch = authenticatedFetch(endpoint.credential, 'authorization', [], endpoint.fetch);
    const url = providerURL(endpoint.baseURL, '/embeddings');

    return {
      embed: async (model, texts, signal, options = {}) => {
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
          const vectors: number[][] = new Array<number[]>(texts.length);
          for (const item of response.data) vectors[item.index] = item.embedding;
          const dropped = unknownFields(response, documented);
          return {
            vectors: Array.from(vectors, (v) => v ?? []),
            usage: { inputTokens: response.usage?.prompt_tokens ?? 0 },
            ...(dropped ? { dropped } : {}),
          };
        } catch (error) {
          throw toEmbeddingError(error);
        }
      },
    };
  },
};
