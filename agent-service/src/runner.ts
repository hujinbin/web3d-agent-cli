import { realpath } from 'node:fs/promises';
import { runAgent } from '../../cli/src/agent.js';
import { loadConfig } from '../../cli/src/config.js';
import { loadApiKey } from '../../cli/src/credentials.js';
import { DemoProvider } from '../../cli/src/providers/demo.js';
import { OpenAICompatibleProvider } from '../../cli/src/providers/openai.js';
import { buildSystemPrompt, loadRules } from '../../cli/src/rules/index.js';
import { lastAssistantReply } from '../../cli/src/clipboard.js';
import { recordPlan } from '../../cli/src/plans.js';
import { readSession, saveSession } from '../../cli/src/session.js';
import { createTools } from '../../cli/src/tools/index.js';
import type { AgentEvent, ApprovalRequest, PermissionMode, PlanDocument } from '../../cli/src/types.js';
import { withChangeJournal } from './changes.js';
import { applyPolicy } from './policy.js';
import { DesktopStore, type ApprovalDecision, type ApprovalRecord, type TaskStatus } from './store.js';

export type ServiceEvent =
  | AgentEvent
  | { type: 'approval_required'; approval: ApprovalRecord }
  | { type: 'approval_resolved'; approval: ApprovalRecord }
  | { type: 'task_status'; status: TaskStatus }
  | { type: 'file_change'; change: { id: string; taskId: string; path: string; tool: string; status: 'applied' | 'accepted' | 'rolled_back' } }
  | { type: 'plan_created'; plan: PlanDocument }
  | { type: 'plan_updated'; plan: PlanDocument }
  | { type: 'done'; reason: string }
  | { type: 'error'; message: string };

export type Emit = (event: ServiceEvent & { taskId?: string }) => void;

// 事件带上任务 ID 后，HTTP 层才能把流投递给正确的 SSE 订阅者。
export function scopeEmit(emit: Emit, taskId: string): Emit {
  return (event) => emit({ ...event, taskId });
}

export interface StartTaskInput {
  sessionId: string;
  projectId: string;
  prompt: string;
  mode: PermissionMode;
  demo: boolean;
  depth?: number;
}

interface PendingApproval {
  resolve: (approved: boolean) => void;
  finish: () => void;
}

const controllers = new Map<string, AbortController>();
const pendingApprovals = new Map<string, PendingApproval>();
const modifyComments = new Map<string, string>();

function approvalTimeoutMs(): number {
  const configured = Number(process.env.WEB3D_APPROVAL_TIMEOUT_MS ?? 600_000);
  return Number.isFinite(configured) && configured >= 1000 ? configured : 600_000;
}

function setStatus(store: DesktopStore, emit: Emit, taskId: string, status: TaskStatus): void {
  void store.mutate(state => {
    const task = state.findTask(taskId);
    if (task) { task.status = status; task.updatedAt = new Date().toISOString(); }
  }).then(() => emit({ type: 'task_status', status }));
}

function releaseApproval(store: DesktopStore, emit: Emit, approval: ApprovalRecord, decision: ApprovalDecision, comment?: string): ApprovalRecord | undefined {
  const current = store.findApproval(approval.id);
  if (!current || current.status !== 'pending') return undefined;
  const pending = pendingApprovals.get(current.id);
  pending?.finish();
  let updated!: ApprovalRecord;
  void store.mutate(state => {
    const record = state.findApproval(current.id)!;
    record.status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'modified';
    record.resolvedAt = new Date().toISOString();
    if (comment?.trim()) record.comment = comment.trim().slice(0, 4000);
    const task = state.findTask(record.taskId);
    if (task && task.status === 'awaiting_approval') { task.status = 'running'; task.updatedAt = new Date().toISOString(); }
    updated = structuredClone(record);
  }).then(() => {
    emit({ type: 'approval_resolved', approval: updated });
    emit({ type: 'task_status', status: 'running' });
  });
  if (decision === 'modify' && comment?.trim()) modifyComments.set(current.taskId, comment.trim().slice(0, 4000));
  pending?.resolve(decision === 'approve');
  pendingApprovals.delete(current.id);
  return updated;
}

// 用户操作到达时唤醒正在等待的 approve 回调，Agent 循环随后继续。
export function decideApproval(store: DesktopStore, emit: Emit, id: string, decision: ApprovalDecision, comment?: string): ApprovalRecord | undefined {
  const approval = store.findApproval(id);
  if (!approval || approval.status !== 'pending') return undefined;
  return releaseApproval(store, scopeEmit(emit, approval.taskId), approval, decision, comment);
}

export function cancelTask(store: DesktopStore, emit: Emit, taskId: string): boolean {
  const controller = controllers.get(taskId);
  if (!controller || controller.signal.aborted) return false;
  controller.abort(new Error('用户在桌面端取消任务'));
  const scoped = scopeEmit(emit, taskId);
  for (const approval of store.snapshot().approvals) {
    if (approval.taskId === taskId && approval.status === 'pending') releaseApproval(store, scoped, approval, 'reject', '任务已取消');
  }
  setStatus(store, scoped, taskId, 'cancelled');
  return true;
}

async function executeTask(store: DesktopStore, emit: Emit, taskId: string): Promise<void> {
  const scoped = scopeEmit(emit, taskId);
  const task = store.findTask(taskId);
  const session = task ? store.findSession(task.sessionId) : undefined;
  const project = session ? store.findProject(session.projectId) : undefined;
  if (!task || !session || !project) {
    scoped({ type: 'error', message: '任务、会话或项目不存在' });
    setStatus(store, scoped, taskId, 'failed');
    return;
  }

  const controller = new AbortController();
  controllers.set(taskId, controller);
  let reason = 'completed';
  try {
    const cwd = await realpath(project.cwd);
    const loaded = await loadRules(cwd);
    const config = await loadConfig(cwd);
    if (!task.demo && !config.model) throw new Error('未配置模型。请在 CLI 中执行 setup，或勾选离线演示模式。');
    const apiKey = task.demo ? undefined : process.env[config.apiKeyEnv] || process.env.OPENAI_API_KEY || await loadApiKey(config.baseUrl).catch(() => undefined);
    const provider = task.demo ? new DemoProvider() : new OpenAICompatibleProvider(config, apiKey);
    const chatSession = await readSession(cwd, session.id);

    const approve = (request: ApprovalRequest): Promise<boolean> => new Promise(resolve => {
      if (controller.signal.aborted) { resolve(false); return; }
      void store.mutate(state => {
        const approval = state.createApproval({
          taskId, sessionId: session.id, tool: request.tool, kind: request.kind, input: request.input,
        });
        const timer = setTimeout(() => {
          releaseApproval(store, scoped, approval, 'reject', '审批超时，已自动拒绝');
        }, approvalTimeoutMs());
        pendingApprovals.set(approval.id, {
          resolve,
          finish: () => clearTimeout(timer),
        });
        const current = state.findTask(taskId);
        if (current) { current.status = 'awaiting_approval'; current.updatedAt = new Date().toISOString(); }
        scoped({ type: 'approval_required', approval: structuredClone(approval) });
        scoped({ type: 'task_status', status: 'awaiting_approval' });
      });
    });

    reason = await runAgent({
      provider,
      model: task.demo ? 'demo' : config.model,
      tools: withChangeJournal(applyPolicy(createTools()), {
        cwd,
        onChange: async (change) => {
          let id = '';
          await store.mutate(state => {
            id = state.createChange({ taskId, sessionId: session.id, projectId: project.id, ...change }).id;
          });
          scoped({ type: 'file_change', change: { id, taskId, path: change.path, tool: change.tool, status: 'applied' } });
        },
      }),
      session: chatSession,
      prompt: task.prompt,
      systemPrompt: buildSystemPrompt({ cwd, mode: task.mode as PermissionMode, rules: loaded.rules }),
      mode: task.mode as PermissionMode,
      maxSteps: config.maxSteps,
      contextChars: config.contextChars,
      allowRun: false,
      signal: controller.signal,
      approve,
      onEvent: (event: AgentEvent) => scoped(event),
      onSave: async () => {
        await saveSession(chatSession);
        await store.mutate(state => {
          const current = state.findSession(session.id);
          if (current) current.updatedAt = new Date().toISOString();
        });
      },
      readState: new Map(),
    });
    if (task.mode === 'plan' && reason === 'completed') {
      const reply = lastAssistantReply(chatSession.messages);
      if (reply) {
        const plan = await recordPlan({ cwd, sessionId: session.id, reply });
        scoped({ type: 'plan_created', plan });
      }
    }
    scoped({ type: 'done', reason });
  } catch (error) {
    if (!controller.signal.aborted) scoped({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    reason = controller.signal.aborted ? 'aborted' : 'failed';
  } finally {
    controllers.delete(taskId);
    for (const [id, pending] of pendingApprovals) {
      if (store.findApproval(id)?.taskId === taskId) { pending.finish(); pendingApprovals.delete(id); }
    }
    const status: TaskStatus = reason === 'aborted' ? 'cancelled' : reason === 'failed' ? 'failed' : 'completed';
    setStatus(store, scoped, taskId, status);
    const comment = modifyComments.get(taskId);
    modifyComments.delete(taskId);
    if (comment && status === 'completed' && task.depth < 3) {
      setImmediate(() => {
        void startTask(store, emit, {
          sessionId: session.id, projectId: project.id, mode: task.mode, demo: task.demo, depth: task.depth + 1,
          prompt: `用户要求继续修改，请依据反馈调整：${comment}`,
        });
      });
    }
  }
}

export function startTask(store: DesktopStore, emit: Emit, input: StartTaskInput): string | undefined {
  const session = store.findSession(input.sessionId);
  const project = session ? store.findProject(session.projectId) : undefined;
  if (!session || !project || project.id !== input.projectId) return undefined;
  const running = store.snapshot().tasks.some(item => item.sessionId === input.sessionId && (item.status === 'running' || item.status === 'awaiting_approval'));
  if (running) return undefined;
  const prompt = input.prompt.trim().slice(0, 20_000);
  if (!prompt) return undefined;
  let taskId = '';
  void store.mutate(state => {
    const task = state.createTask({ ...input, prompt, depth: input.depth ?? 0 });
    taskId = task.id;
  }).then(() => {
    const scoped = scopeEmit(emit, taskId);
    scoped({ type: 'task_status', status: 'running' });
    void executeTask(store, scoped, taskId);
  });
  return taskId;
}
