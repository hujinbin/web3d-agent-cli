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

export interface FileTreeEntry {
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface FilePreview {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
}

// 与 agent-service 的变更日志一一对应；before/after 是写入前后的文本快照。
export interface FileChange {
  id: string;
  taskId: string;
  sessionId: string;
  projectId: string;
  tool: string;
  path: string;
  before: string | null;
  after: string | null;
  rollbackable: boolean;
  createdAt: string;
  acceptedAt?: string;
  rolledBackAt?: string;
}

// 项目级变更聚合：同一文件的多次写入归为一组，组按最近写入时间倒序。
export interface ChangeFileGroup {
  path: string;
  pending: number;
  accepted: number;
  rolledBack: number;
  changes: FileChange[];
}

export interface ProjectChanges {
  changes: FileChange[];
  files: ChangeFileGroup[];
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

export type ServiceEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_start'; name: string; input: Record<string, unknown> }
  | { type: 'tool_end'; name: string; result: string; isError: boolean }
  | { type: 'context_trimmed'; removed: number; summarized?: boolean }
  | { type: 'status'; text: string }
  | { type: 'approval_required'; approval: Approval }
  | { type: 'approval_resolved'; approval: Approval }
  | { type: 'task_status'; status: TaskStatus }
  | { type: 'file_change'; change: { id: string; taskId: string; path: string; tool: string; status: 'applied' | 'accepted' | 'rolled_back' } }
  | { type: 'plan_created'; plan: PlanDocument }
  | { type: 'plan_updated'; plan: PlanDocument }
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
