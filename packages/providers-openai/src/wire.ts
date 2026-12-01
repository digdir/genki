export type ChatCompletionContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' } };

export type ChatCompletionMessageParam =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatCompletionContentPart[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: {
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatCompletionCreateParams {
  model: string;
  messages: ChatCompletionMessageParam[];
  temperature?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  reasoning_effort?: string;
  tools?: {
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }[];
  response_format?: {
    type: 'json_schema';
    json_schema: { name: string; schema: Record<string, unknown>; strict: boolean };
  };
}

interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

type ToolCall =
  | { id: string; type: 'function'; function: { name: string; arguments: string } }
  | { id: string; type: 'custom' };

export interface ChatCompletion {
  model: string;
  choices: {
    message: { content: string | null; tool_calls?: ToolCall[] | null };
    finish_reason: string | null;
  }[];
  usage?: CompletionUsage | null;
}

export interface ChatCompletionChunk {
  model: string;
  choices: {
    delta: {
      content?: string | null;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason: string | null;
  }[];
  usage?: CompletionUsage | null;
}

export interface ReasoningItem {
  type: 'reasoning';
  id: string;
  summary: { type: 'summary_text'; text: string }[];
  encrypted_content?: string | null;
}

export interface FunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

export type ResponseOutputItem =
  | ReasoningItem
  | FunctionCallItem
  | {
      type: 'message';
      role: 'assistant';
      content: ({ type: 'output_text'; text: string } | { type: 'refusal'; refusal: string })[];
      phase?: 'commentary' | 'final_answer' | null;
    }
  | { type: 'web_search_call' | 'file_search_call' };

export type ResponseInputContent =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string; detail: 'low' | 'high' | 'auto' };

export type ResponseInputItem =
  | { role: 'user' | 'developer' | 'assistant'; content: string }
  | { role: 'user'; content: ResponseInputContent[] }
  | { type: 'message'; role: 'assistant'; content: string; phase?: string | null }
  | (ReasoningItem & { encrypted_content: string })
  | FunctionCallItem
  | { type: 'function_call_output'; call_id: string; output: string };

export interface ResponseCreateParams {
  model: string;
  input: ResponseInputItem[];
  store: false;
  include: 'reasoning.encrypted_content'[];
  temperature?: number;
  max_output_tokens?: number;
  reasoning?: { effort: string };
  tools?: {
    type: 'function';
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    strict: boolean;
  }[];
  text?: {
    format: { type: 'json_schema'; name: string; schema: Record<string, unknown>; strict: boolean };
  };
}

export interface Response {
  model: string;
  status?: string;
  error?: { code: unknown; message: string } | null;
  incomplete_details?: { reason?: string } | null;
  output: ResponseOutputItem[];
  usage?: {
    input_tokens: number;
    output_tokens: number;
    input_tokens_details?: { cached_tokens?: number } | null;
  } | null;
}

export type ResponseStreamEvent =
  | { type: 'response.output_text.delta'; delta: string }
  | {
      type: 'response.output_item.added' | 'response.output_item.done';
      output_index: number;
      item: ResponseOutputItem;
    }
  | { type: 'response.function_call_arguments.delta'; output_index: number; delta: string }
  | { type: 'response.function_call_arguments.done'; output_index: number; arguments: string }
  | {
      type: 'response.completed' | 'response.incomplete' | 'response.failed';
      response: Response;
    }
  | { type: 'error'; code: string | null; message: string }
  | { type: 'response.created' | 'response.in_progress' };

export interface EmbeddingResponse {
  data: { index: number; embedding: number[] }[];
  usage?: { prompt_tokens: number } | null;
}
