export type StopReason =
  | 'end_turn'
  | 'max_tokens'
  | 'stop_sequence'
  | 'tool_use'
  | 'pause_turn'
  | 'refusal'
  | 'model_context_window_exceeded';

export interface RefusalStopDetails {
  category?: string | null;
}

export interface CacheControl {
  type: 'ephemeral';
}

export type ContentBlockParam =
  | { type: 'text'; text: string; cache_control?: CacheControl }
  | { type: 'tool_use'; id: string; name: string; input: unknown; cache_control?: CacheControl }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: string;
      cache_control?: CacheControl;
    }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string };

export type ToolResultBlockParam = Extract<ContentBlockParam, { type: 'tool_result' }>;

export interface MessageParam {
  role: 'user' | 'assistant';
  content: string | ContentBlockParam[];
}

export interface MessageCreateParams {
  model: string;
  max_tokens: number;
  messages: MessageParam[];
  system?: { type: 'text'; text: string; cache_control?: CacheControl }[];
  temperature?: number;
  thinking?: { type: 'adaptive' };
  output_config?: {
    effort?: string;
    format?: { type: 'json_schema'; schema: Record<string, unknown> };
  };
  tools?: {
    name: string;
    description: string;
    input_schema: Record<string, unknown> & { type: 'object' };
    cache_control?: CacheControl;
  }[];
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'server_tool_use' | 'web_search_tool_result' };

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export interface Message {
  model: string;
  content: ContentBlock[];
  stop_reason: StopReason | null;
  stop_details?: RefusalStopDetails | null;
  usage: Usage;
}

export type ContentBlockDelta =
  | { type: 'text_delta'; text: string }
  | { type: 'input_json_delta'; partial_json: string }
  | { type: 'thinking_delta'; thinking: string }
  | { type: 'signature_delta'; signature: string }
  | { type: 'citations_delta' };

export type MessageStreamEvent =
  | { type: 'message_start'; message: Message }
  | { type: 'content_block_start'; index: number; content_block: ContentBlock }
  | { type: 'content_block_delta'; index: number; delta: ContentBlockDelta }
  | { type: 'content_block_stop'; index: number }
  | {
      type: 'message_delta';
      delta: { stop_reason: StopReason | null; stop_details?: RefusalStopDetails | null };
      usage: { output_tokens: number };
    }
  | { type: 'message_stop' };
