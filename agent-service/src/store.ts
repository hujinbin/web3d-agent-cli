import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PermissionMode } from '../../cli/src/types.js';

export interface ProjectRecord {
  id: string;
  name: string;
  cwd: string;
  createdAt: string;
}

export interface SessionRecord {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export type TaskStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';

export interface TaskRecord {
  id: string;
  sessionId: string;
  projectId: string;
  prompt: string;
  mode: PermissionMode;
  demo: boolean;
  depth: number;
  status: TaskStatus;
  reason?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApprovalDecision = 'approve' | 'reject' | 'modify';

export interface ApprovalRecord {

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

// 一次写入的文本快照；回滚依赖它与当前文件内容的一致性检查。
export interface FileChangeRecord {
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

interface RawState {
  version: 1;
  projects: ProjectRecord[];
  sessions: SessionRecord[];
  tasks: TaskRecord[];
  approvals: ApprovalRecord[];
  changes: FileChangeRecord[];
}

export const MAX_CHANGES = 200;

// 帮助方法挂在状态对象上，mutate 回调可以直接读写同一份内存状态；函数不进入 JSON。
export interface DesktopState extends RawState {
  createProject(name: string, cwd: string): ProjectRecord;
  createSession(projectId: string, title: string): SessionRecord;
  createTask(input: Pick<TaskRecord, 'sessionId' | 'projectId' | 'prompt' | 'mode' | 'demo' | 'depth'>): TaskRecord;
  createApproval(input: Pick<ApprovalRecord, 'taskId' | 'sessionId' | 'tool' | 'kind' | 'input'>): ApprovalRecord;
  createChange(input: Pick<FileChangeRecord, 'taskId' | 'sessionId' | 'projectId' | 'tool' | 'path' | 'before' | 'after' | 'rollbackable'>): FileChangeRecord;
  findProject(id: string): ProjectRecord | undefined;
  findSession(id: string): SessionRecord | undefined;
  findTask(id: string): TaskRecord | undefined;
  findApproval(id: string): ApprovalRecord | undefined;
  findChange(id: string): FileChangeRecord | undefined;
  pendingApprovals(): ApprovalRecord[];
}

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_STATE_BYTES = 8 * 1024 * 1024;

function dataDirectory(): string {
  return process.env.WEB3D_AGENT_SERVICE_DATA?.trim()
    ? path.resolve(process.env.WEB3D_AGENT_SERVICE_DATA)
    : path.join(os.homedir(), '.web3d-agent-desktop');
}

function attachHelpers(raw: RawState): DesktopState {
  return Object.assign(raw, {
    createProject(this: DesktopState, name: string, cwd: string): ProjectRecord {
      const project: ProjectRecord = { id: randomUUID(), name, cwd, createdAt: new Date().toISOString() };
      this.projects.unshift(project);
      return project;
    },
    createSession(this: DesktopState, projectId: string, title: string): SessionRecord {
      const now = new Date().toISOString();
      const session: SessionRecord = { id: randomUUID(), projectId, title, createdAt: now, updatedAt: now };
      this.sessions.unshift(session);
      return session;
    },
    createTask(this: DesktopState, input: Pick<TaskRecord, 'sessionId' | 'projectId' | 'prompt' | 'mode' | 'demo' | 'depth'>): TaskRecord {
      const now = new Date().toISOString();
      const task: TaskRecord = { ...input, id: randomUUID(), status: 'running', createdAt: now, updatedAt: now };
      this.tasks.unshift(task);
      return task;
    },
    createApproval(this: DesktopState, input: Pick<ApprovalRecord, 'taskId' | 'sessionId' | 'tool' | 'kind' | 'input'>): ApprovalRecord {
      const approval: ApprovalRecord = { ...input, id: randomUUID(), status: 'pending', createdAt: new Date().toISOString() };
      this.approvals.unshift(approval);
      return approval;
    },
    createChange(this: DesktopState, input: Pick<FileChangeRecord, 'taskId' | 'sessionId' | 'projectId' | 'tool' | 'path' | 'before' | 'after' | 'rollbackable'>): FileChangeRecord {
      const change: FileChangeRecord = { ...input, id: randomUUID(), createdAt: new Date().toISOString() };
      this.changes.unshift(change);
      // 只保留最近的变更，避免状态文件随长任务无限增长。
      if (this.changes.length > MAX_CHANGES) this.changes.length = MAX_CHANGES;
      return change;
    },
    findProject(this: DesktopState, id: string): ProjectRecord | undefined { return this.projects.find(item => item.id === id); },
    findSession(this: DesktopState, id: string): SessionRecord | undefined { return this.sessions.find(item => item.id === id); },
    findTask(this: DesktopState, id: string): TaskRecord | undefined { return this.tasks.find(item => item.id === id); },
    findApproval(this: DesktopState, id: string): ApprovalRecord | undefined { return this.approvals.find(item => item.id === id); },
    findChange(this: DesktopState, id: string): FileChangeRecord | undefined { return this.changes.find(item => item.id === id); },
    pendingApprovals(this: DesktopState): ApprovalRecord[] { return this.approvals.filter(item => item.status === 'pending'); },
  });
}

function emptyState(): DesktopState {
  return attachHelpers({ version: 1, projects: [], sessions: [], tasks: [], approvals: [], changes: [] });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateState(value: unknown): DesktopState {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.projects) ||
      !Array.isArray(value.sessions) || !Array.isArray(value.tasks) || !Array.isArray(value.approvals)) return emptyState();
  const projects = value.projects.filter((item): item is ProjectRecord =>
    isRecord(item) && typeof item.id === 'string' && ID.test(item.id) && typeof item.name === 'string' &&
    typeof item.cwd === 'string' && typeof item.createdAt === 'string');
  const sessions = value.sessions.filter((item): item is SessionRecord =>
    isRecord(item) && typeof item.id === 'string' && ID.test(item.id) && typeof item.projectId === 'string' &&
    typeof item.title === 'string' && typeof item.createdAt === 'string' && typeof item.updatedAt === 'string');
  const tasks = value.tasks.filter((item): item is TaskRecord =>
    isRecord(item) && typeof item.id === 'string' && ID.test(item.id) && typeof item.sessionId === 'string' &&
    typeof item.projectId === 'string' && typeof item.prompt === 'string' && typeof item.createdAt === 'string' &&
    typeof item.updatedAt === 'string' && ['ask', 'auto-edit', 'plan'].includes(String(item.mode)) &&
    ['running', 'awaiting_approval', 'completed', 'failed', 'cancelled'].includes(String(item.status)));
  const approvals = value.approvals.filter((item): item is ApprovalRecord =>
    isRecord(item) && typeof item.id === 'string' && ID.test(item.id) && typeof item.taskId === 'string' &&
    typeof item.sessionId === 'string' && typeof item.tool === 'string' && isRecord(item.input) &&
    typeof item.createdAt === 'string' && ['pending', 'approved', 'rejected', 'modified', 'cancelled'].includes(String(item.status)));
  const changes = Array.isArray(value.changes) ? value.changes.filter((item): item is FileChangeRecord =>
    isRecord(item) && typeof item.id === 'string' && ID.test(item.id) && typeof item.taskId === 'string' &&
    typeof item.sessionId === 'string' && typeof item.projectId === 'string' && typeof item.tool === 'string' &&
    typeof item.path === 'string' && typeof item.rollbackable === 'boolean' && typeof item.createdAt === 'string' &&
    (item.before === null || typeof item.before === 'string') && (item.after === null || typeof item.after === 'string')
  ).slice(0, MAX_CHANGES) : [];
  return attachHelpers({ version: 1, projects, sessions, tasks, approvals, changes });
}

// 单进程内的桌面状态：CLI 会话正文仍由 src/session.ts 保存在目标项目中。
export class DesktopStore {
  private readonly file: string;
  private state: DesktopState = emptyState();
  private pending: Promise<void> = Promise.resolve();

  constructor() {
    this.file = path.join(dataDirectory(), 'state.json');
  }

  async load(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      const info = await stat(this.file);
      if (!info.isFile() || info.size > MAX_STATE_BYTES) throw new Error('桌面状态文件无效或过大');
      this.state = validateState(JSON.parse(await readFile(this.file, 'utf8')) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.state = emptyState();
      else throw error;
    }
  }

  snapshot(): DesktopState {
    const { version, projects, sessions, tasks, approvals, changes } = this.state;
    return attachHelpers(structuredClone({ version, projects, sessions, tasks, approvals, changes }));
  }

  async mutate<T>(change: (state: DesktopState) => T): Promise<T> {
    const result = change(this.state);
    const text = `${JSON.stringify(this.state, null, 2)}\n`;
    const temporary = path.join(path.dirname(this.file), `.state-${randomUUID()}.tmp`);
    const operation = this.pending.catch(() => undefined).then(async () => {
      await writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
      await rename(temporary, this.file);
    });
    this.pending = operation;
    await operation;
    return result;
  }

  createProject(name: string, cwd: string): ProjectRecord { return this.state.createProject(name, cwd); }
  createSession(projectId: string, title: string): SessionRecord { return this.state.createSession(projectId, title); }
  createTask(input: Pick<TaskRecord, 'sessionId' | 'projectId' | 'prompt' | 'mode' | 'demo' | 'depth'>): TaskRecord { return this.state.createTask(input); }
  createApproval(input: Pick<ApprovalRecord, 'taskId' | 'sessionId' | 'tool' | 'kind' | 'input'>): ApprovalRecord { return this.state.createApproval(input); }
  createChange(input: Pick<FileChangeRecord, 'taskId' | 'sessionId' | 'projectId' | 'tool' | 'path' | 'before' | 'after' | 'rollbackable'>): FileChangeRecord { return this.state.createChange(input); }
  findProject(id: string): ProjectRecord | undefined { return this.state.findProject(id); }
  findSession(id: string): SessionRecord | undefined { return this.state.findSession(id); }
  findTask(id: string): TaskRecord | undefined { return this.state.findTask(id); }
  findApproval(id: string): ApprovalRecord | undefined { return this.state.findApproval(id); }
  findChange(id: string): FileChangeRecord | undefined { return this.state.findChange(id); }
  pendingApprovals(): ApprovalRecord[] { return this.state.pendingApprovals(); }
}
