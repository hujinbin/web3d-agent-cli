export type PermissionMode = 'ask' | 'auto-edit' | 'plan';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  reasoning_content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface Completion {
  message: Message;
  finishReason: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export interface ModelProvider {
  complete(messages: Message[], tools: ToolDefinition[], signal: AbortSignal, onText?: (text: string) => void): Promise<Completion>;
}

export interface ApprovalRequest {
  tool: string;
  kind: 'write' | 'command';
  input: Record<string, unknown>;
}

export interface ToolContext {
  cwd: string;
  signal: AbortSignal;
  readState: Map<string, string>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  kind: 'read' | 'write' | 'command';
  execute(input: Record<string, unknown>, context: ToolContext): Promise<unknown>;
}

export interface Rule {
  name: string;
  source: string;
  content: string;
}

export interface LoadedRules {
  rules: Rule[];
  warnings: string[];
}

export interface AgentConfig {
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  maxSteps: number;
  contextChars: number;
  maxOutputTokens: number;
  requestTimeoutMs: number;
  stream: boolean;
}

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_start'; name: string; input: Record<string, unknown> }
  | { type: 'tool_end'; name: string; result: string; isError: boolean }
  | { type: 'context_trimmed'; removed: number; summarized?: boolean }
  | { type: 'status'; text: string };

// 上下文压缩锚点：记录已摘要覆盖的会话前缀，便于跨请求增量追加而不重复摘要。
export interface CompactionAnchor {
  version: 1;
  coveredMessages: number;
  removedRounds: number;
  omittedLines: number;
  lines: string[];
}

export interface Session {
  version: 1;
  id: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  messages: Message[];
  compaction?: CompactionAnchor;
}

export type PlanStatus = 'pending' | 'approved' | 'rejected' | 'executed';

export interface PlanStep {
  title: string;
  files: string[];
  detail: string;
}

// 计划文档：plan 模式产出并保存的待确认计划，确认后由同一会话进入执行。
export interface PlanDocument {
  version: 1;
  id: string;
  sessionId: string;
  cwd: string;
  title: string;
  goal: string;
  steps: PlanStep[];
  verification: string[];
  risks: string[];
  status: PlanStatus;
  source: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
}
