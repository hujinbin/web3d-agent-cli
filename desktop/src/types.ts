export interface Project {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
}

export interface Session {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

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

export type TaskStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';

export interface Task {
  id: string;
  sessionId: string;
  projectId: string;
  prompt: string;
  mode: 'ask' | 'auto-edit' | 'plan';
  demo: boolean;
  depth: number;
  status: TaskStatus;
  reason?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: string;
  taskId: string;
  sessionId: string;
  tool: string;
  kind: 'write' | 'command';
  input: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'modified' | 'cancelled';
  comment?: string;
  createdAt: string;
  resolvedAt?: string;
}

export type ServiceEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_start'; name: string; input: Record<string, unknown> }
  | { type: 'tool_end'; name: string; result: string; isError: boolean }
  | { type: 'context_trimmed'; removed: number }
  | { type: 'status'; text: string }
  | { type: 'approval_required'; approval: Approval }
  | { type: 'approval_resolved'; approval: Approval }
  | { type: 'task_status'; status: TaskStatus }
  | { type: 'done'; reason: string }
  | { type: 'error'; message: string };

export type TimedEvent = ServiceEvent & { taskId: string; seq: number; at: string };

declare global {
  interface Window {
    desktop?: {
      chooseDirectory(): Promise<string | null>;
      windowControls?: {
        minimize(): void;
        toggleMaximize(): void;
        close(): void;
      };
    };
  }
}
