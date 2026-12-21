import { anthropicMessages } from '@genai/providers-anthropic';
import { openAiChat, openAiEmbeddings } from '@genai/providers-openai';

/** The adapters every runtime has; `gate@1` needs a lane for each kind they implement. */
export const builtInModelAdapters = [openAiChat, anthropicMessages];
export const builtInEmbeddingAdapters = [openAiEmbeddings];
