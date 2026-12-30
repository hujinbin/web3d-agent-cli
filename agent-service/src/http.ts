import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { createSession, listSessions, readSession, saveSession } from '../../cli/src/session.js';
import { approvePlan, listPlans, markPlanExecuted, planExecutionPrompt, readPlan, rejectPlan } from '../../cli/src/plans.js';
import type { PermissionMode } from '../../cli/src/types.js';
import { acceptableChange, changeStatus, groupChangesByFile, rollbackChangeBatch, rollbackFile, type ChangeStatus } from './changes.js';
import { listProjectFiles, readProjectFile } from './files.js';
import { cancelTask, decideApproval, startTask, type Emit, type ServiceEvent } from './runner.js';
import { DesktopStore, type ApprovalDecision, type TaskRecord } from './store.js';

type TimedEvent = ServiceEvent & {
  taskId: string;
  seq: number;
  at: string;
};

interface TaskStream {
  seq: number;
  events: TimedEvent[];
  subscribers: Set<ServerResponse>;
}

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_EVENTS_PER_TASK = 2000;
const streams = new Map<string, TaskStream>();

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': process.env.WEB3D_AGENT_SERVICE_CORS_ORIGIN?.trim() || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text), ...corsHeaders() });
  response.end(text);
}

function sendError(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { error: message });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求体超过 1 MiB');
    chunks.push(buffer);
  }
  if (!chunks.length) return {};
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求体必须是 JSON 对象');
  return value as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, key: string, max = 2000): string {
  const value = body[key];
  if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`);
  return value.trim().slice(0, max);
}

function streamFor(taskId: string): TaskStream {
  let stream = streams.get(taskId);
  if (!stream) { stream = { seq: 0, events: [], subscribers: new Set() }; streams.set(taskId, stream); }
  return stream;
}

// 任务事件既缓存给迟到的订阅者，也实时推给当前连接。
export function createEmitter(): Emit {
  return (event: ServiceEvent) => {
    const taskId = 'taskId' in event && typeof event.taskId === 'string' ? event.taskId : undefined;
    if (!taskId) return;
    const stream = streamFor(taskId);
    const timed: TimedEvent = { ...event, taskId, seq: ++stream.seq, at: new Date().toISOString() } as TimedEvent;
    stream.events.push(timed);
    if (stream.events.length > MAX_EVENTS_PER_TASK) stream.events.splice(0, stream.events.length - MAX_EVENTS_PER_TASK);
    const data = `data: ${JSON.stringify(timed)}\n\n`;
    for (const subscriber of stream.subscribers) subscriber.write(data);
  };
}

async function openSse(response: ServerResponse, taskId: string, after: number): Promise<void> {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...corsHeaders(),
  });
  const stream = streamFor(taskId);
  for (const event of stream.events) if (event.seq > after) response.write(`data: ${JSON.stringify(event)}\n\n`);
  stream.subscribers.add(response);
  const heartbeat = setInterval(() => response.write(': ping\n\n'), 15_000);
  response.on('close', () => { clearInterval(heartbeat); stream.subscribers.delete(response); });
}

export function createHttpServer(store: DesktopStore): ReturnType<typeof createServer> {
  const emit = createEmitter();

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      if (request.method === 'OPTIONS') { response.writeHead(204, corsHeaders()); response.end(); return; }

      if (request.method === 'GET' && url.pathname === '/api/health') {
        sendJson(response, 200, { ok: true, service: 'web3d-agent-service', node: process.version });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/projects') {
        sendJson(response, 200, { projects: store.snapshot().projects });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/projects') {
        const body = await readBody(request);
        const name = stringField(body, 'name', 120);
        const cwd = stringField(body, 'cwd', 1000);
        if (!path.isAbsolute(cwd)) throw new Error('cwd 必须是绝对路径');
        const resolved = await realpath(cwd);
        if (!(await stat(resolved)).isDirectory()) throw new Error('cwd 必须是目录');
        const existing = store.snapshot().projects.find(item => item.cwd === resolved);
        if (existing) { sendJson(response, 200, { project: existing }); return; }
        // 先收集 CLI 历史会话，再一次性写入状态。
        const imported = await listSessions(resolved);
        let projectId = '';
        await store.mutate(state => {
          state.projects.unshift({ id: randomUUID(), name: name || path.basename(resolved), cwd: resolved, createdAt: new Date().toISOString() });
          projectId = state.projects[0]!.id;
        });
        await store.mutate(state => {
          const project = state.findProject(projectId)!;
          for (const old of imported) {
            if (state.sessions.some(item => item.id === old.id)) continue;
            const firstUser = old.messages.find(message => message.role === 'user');
            state.sessions.unshift({
              id: old.id, projectId,
              title: (typeof firstUser?.content === 'string' ? firstUser.content : '历史会话').slice(0, 60),
              createdAt: old.createdAt, updatedAt: old.updatedAt,
            });
          }
        });
        sendJson(response, 201, { project: store.findProject(projectId) });
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'files') {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        sendJson(response, 200, await listProjectFiles(project.cwd));
        return;
      }

      // 计划文档：plan 模式任务完成后保存待确认计划，确认后在原会话发起执行。
      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'plans' && parts.length === 4) {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        sendJson(response, 200, { plans: await listPlans(project.cwd) });
        return;
      }

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'plans' && parts.length === 6) {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const planId = parts[4] ?? '';
        const action = parts[5];
        if (!['approve', 'reject', 'execute'].includes(action ?? '')) {
          sendError(response, 400, '计划操作必须是 approve、reject 或 execute');
          return;
        }
        try {
          if (action === 'approve') {
            const plan = await approvePlan(project.cwd, planId);
            sendJson(response, 200, { plan });
            return;
          }
          if (action === 'reject') {
            const plan = await rejectPlan(project.cwd, planId);
            sendJson(response, 200, { plan });
            return;
          }
          const plan = await readPlan(project.cwd, planId);
          if (plan.status !== 'approved') { sendError(response, 409, '计划尚未批准'); return; }
          const session = store.findSession(plan.sessionId);
          if (!session || session.projectId !== project.id) { sendError(response, 409, '计划所属会话不属于该项目'); return; }
          const body = await readBody(request);
          const mode = body.mode === 'auto-edit' ? 'auto-edit' : 'ask';
          const taskId = startTask(store, emit, {
            sessionId: plan.sessionId, projectId: project.id, prompt: planExecutionPrompt(plan),
            mode, demo: body.demo === true,
          });
          if (!taskId) { sendError(response, 409, '计划所属会话已有运行中的任务，无法开始执行'); return; }
          const updated = await markPlanExecuted(project.cwd, plan.id);
          emit({ type: 'plan_updated', plan: updated, taskId });
          sendJson(response, 201, { taskId, plan: updated });
        } catch (error) {
          sendError(response, 409, error instanceof Error ? error.message : String(error));
        }
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'file') {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const filePath = url.searchParams.get('path') ?? '';
        if (!filePath) { sendError(response, 400, 'path 不能为空'); return; }
        sendJson(response, 200, await readProjectFile(project.cwd, filePath));
        return;
      }

      // 跨任务聚合：返回项目内所有变更的扁平列表与按文件分组的审阅视图。
      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'changes' && parts.length === 4) {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const status = url.searchParams.get('status') ?? 'all';
        if (!['all', 'pending', 'accepted', 'rolled_back'].includes(status)) {
          sendError(response, 400, 'status 必须是 all、pending、accepted 或 rolled_back');
          return;
        }
        const all = store.snapshot().changes.filter(item => item.projectId === project.id);
        const changes = status === 'all' ? all : all.filter(item => changeStatus(item) === status);
        sendJson(response, 200, { changes, files: groupChangesByFile(all, status as ChangeStatus | 'all') });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/sessions') {
        const projectId = url.searchParams.get('projectId') ?? '';
        sendJson(response, 200, { sessions: store.snapshot().sessions.filter(item => !projectId || item.projectId === projectId) });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/sessions') {
        const body = await readBody(request);
        const project = store.findProject(stringField(body, 'projectId'));
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const title = stringField(body, 'title', 120) || '新会话';
        const cliSession = createSession(project.cwd);
        await saveSession(cliSession);
        let sessionId = '';
        await store.mutate(state => {
          const now = new Date().toISOString();
          state.sessions.unshift({ id: cliSession.id, projectId: project.id, title, createdAt: now, updatedAt: now });
          sessionId = cliSession.id;
        });
        sendJson(response, 201, { session: store.findSession(sessionId) });
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'sessions' && parts[3] === 'messages') {
        const session = store.findSession(parts[2] ?? '');
        const project = session ? store.findProject(session.projectId) : undefined;
        if (!session || !project) { sendError(response, 404, '会话不存在'); return; }
        const messages = (await readSession(project.cwd, session.id)).messages;
        sendJson(response, 200, { sessionId: session.id, messages });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/tasks') {
        const sessionId = url.searchParams.get('sessionId') ?? '';
        const tasks: TaskRecord[] = store.snapshot().tasks.filter(item => !sessionId || item.sessionId === sessionId);
        sendJson(response, 200, { tasks });
        return;
      }

      if (request.method === 'POST' && url.pathname === '/api/tasks') {
        const body = await readBody(request);
        const mode = typeof body.mode === 'string' && ['ask', 'auto-edit', 'plan'].includes(body.mode) ? body.mode as PermissionMode : 'ask';
        const taskId = startTask(store, emit, {
          sessionId: stringField(body, 'sessionId'), projectId: stringField(body, 'projectId'),
          prompt: stringField(body, 'prompt', 20_000), mode, demo: body.demo === true,
        });
        if (!taskId) { sendError(response, 409, '会话不存在、任务文本为空或该会话已有运行中的任务'); return; }
        sendJson(response, 201, { taskId });
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'events') {
        const taskId = parts[2] ?? '';
        if (!store.findTask(taskId)) { sendError(response, 404, '任务不存在'); return; }
        const after = Number(url.searchParams.get('after') ?? 0);
        await openSse(response, taskId, Number.isFinite(after) && after > 0 ? Math.floor(after) : 0);
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'tasks' && parts.length === 3) {
        const task = store.findTask(parts[2] ?? '');
        if (!task) { sendError(response, 404, '任务不存在'); return; }
        sendJson(response, 200, { task });
        return;
      }

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'cancel') {
        if (!cancelTask(store, emit, parts[2] ?? '')) { sendError(response, 409, '任务未在运行'); return; }
        sendJson(response, 200, { ok: true });
        return;
      }

      if (request.method === 'GET' && parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'changes') {
        const taskId = parts[2] ?? '';
        if (!store.findTask(taskId)) { sendError(response, 404, '任务不存在'); return; }
        sendJson(response, 200, { changes: store.snapshot().changes.filter(item => item.taskId === taskId) });
        return;
      }

      // 回滚由用户显式触发；仍要求快照完整且文件内容与写入结果一致。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'changes' && parts[3] === 'rollback') {
        const change = store.findChange(parts[2] ?? '');
        if (!change) { sendError(response, 404, '变更不存在'); return; }
        if (change.rolledBackAt) { sendError(response, 409, '该变更已回滚'); return; }
        if (!change.rollbackable) { sendError(response, 409, '变更快照不完整，无法安全回滚'); return; }
        const task = store.findTask(change.taskId);
        const session = task ? store.findSession(task.sessionId) : undefined;
        const project = session ? store.findProject(session.projectId) : undefined;
        if (!task || !session || !project) { sendError(response, 404, '变更所属项目不存在'); return; }
        try {
          await rollbackFile(await realpath(project.cwd), change);
        } catch (error) {
          sendError(response, 409, error instanceof Error ? error.message : String(error));
          return;
        }
        await store.mutate(state => {
          const record = state.findChange(change.id);
          if (record) {
            record.rolledBackAt = new Date().toISOString();
            // 回滚后该写入已撤销，此前的接受状态随之失效。
            record.acceptedAt = undefined;
          }
        });
        emit({ type: 'file_change', change: { id: change.id, taskId: change.taskId, path: change.path, tool: change.tool, status: 'rolled_back' }, taskId: change.taskId });
        sendJson(response, 200, { change: store.findChange(change.id) });
        return;
      }

      // 接受表示用户确认保留写入结果，只记录状态，不改动文件。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'changes' && parts[3] === 'accept') {
        const change = store.findChange(parts[2] ?? '');
        if (!change) { sendError(response, 404, '变更不存在'); return; }
        if (change.rolledBackAt) { sendError(response, 409, '该变更已回滚，不能再接受'); return; }
        if (acceptableChange(change)) {
          await store.mutate(state => {
            const record = state.findChange(change.id);
            if (record) record.acceptedAt = new Date().toISOString();
          });
          emit({ type: 'file_change', change: { id: change.id, taskId: change.taskId, path: change.path, tool: change.tool, status: 'accepted' }, taskId: change.taskId });
        }
        sendJson(response, 200, { change: store.findChange(change.id) });
        return;
      }

      // 批量回滚：按写入时间倒序处理该任务尚未回滚的变更，遇冲突即停止并返回失败项。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'changes' && parts[4] === 'rollback') {
        const task = store.findTask(parts[2] ?? '');
        const session = task ? store.findSession(task.sessionId) : undefined;
        const project = session ? store.findProject(session.projectId) : undefined;
        if (!task || !session || !project) { sendError(response, 404, '任务或所属项目不存在'); return; }
        const pending = store.snapshot().changes.filter(item => item.taskId === task.id && !item.rolledBackAt);
        if (!pending.length) { sendError(response, 409, '没有可回滚的变更'); return; }
        const outcome = await rollbackChangeBatch(await realpath(project.cwd), pending);
        const rolledAt = new Date().toISOString();
        await store.mutate(state => {
          for (const id of outcome.rolledBack) {
            const record = state.findChange(id);
            if (record) { record.rolledBackAt = rolledAt; record.acceptedAt = undefined; }
          }
        });
        for (const id of outcome.rolledBack) {
          const record = store.findChange(id);
          if (record) emit({ type: 'file_change', change: { id, taskId: record.taskId, path: record.path, tool: record.tool, status: 'rolled_back' }, taskId: record.taskId });
        }
        sendJson(response, 200, outcome);
        return;
      }

      // 批量接受：只标记尚未回滚、尚未接受的变更，重复调用不会再产生事件。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'tasks' && parts[3] === 'changes' && parts[4] === 'accept') {
        const task = store.findTask(parts[2] ?? '');
        if (!task) { sendError(response, 404, '任务不存在'); return; }
        const accepted: string[] = [];
        await store.mutate(state => {
          const now = new Date().toISOString();
          for (const record of state.changes) {
            if (record.taskId !== task.id || !acceptableChange(record)) continue;
            record.acceptedAt = now;
            accepted.push(record.id);
          }
        });
        for (const id of accepted) {
          const record = store.findChange(id);
          if (record) emit({ type: 'file_change', change: { id, taskId: record.taskId, path: record.path, tool: record.tool, status: 'accepted' }, taskId: record.taskId });
        }
        sendJson(response, 200, { accepted });
        return;
      }

      // 项目级按文件接受：可只处理指定路径，未指定时接受项目内全部待处理变更。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'changes' && parts[4] === 'accept' && parts.length === 5) {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const body = await readBody(request);
        if (body.path !== undefined && (typeof body.path !== 'string' || !body.path.trim())) {
          sendError(response, 400, 'path 必须是非空字符串');
          return;
        }
        const targetPath = typeof body.path === 'string' ? body.path.trim() : undefined;
        const accepted: string[] = [];
        await store.mutate(state => {
          const now = new Date().toISOString();
          for (const record of state.changes) {
            if (record.projectId !== project.id || !acceptableChange(record)) continue;
            if (targetPath !== undefined && record.path !== targetPath) continue;
            record.acceptedAt = now;
            accepted.push(record.id);
          }
        });
        for (const id of accepted) {
          const record = store.findChange(id);
          if (record) emit({ type: 'file_change', change: { id, taskId: record.taskId, path: record.path, tool: record.tool, status: 'accepted' }, taskId: record.taskId });
        }
        sendJson(response, 200, { accepted });
        return;
      }

      // 项目级按文件回滚：必须指定 path，跨任务按写入时间倒序执行，遇冲突即停。
      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'projects' && parts[3] === 'changes' && parts[4] === 'rollback' && parts.length === 5) {
        const project = store.findProject(parts[2] ?? '');
        if (!project) { sendError(response, 404, '项目不存在'); return; }
        const body = await readBody(request);
        if (typeof body.path !== 'string' || !body.path.trim()) { sendError(response, 400, 'path 不能为空'); return; }
        const targetPath = body.path.trim();
        const pending = store.snapshot().changes.filter(item =>
          item.projectId === project.id && item.path === targetPath && !item.rolledBackAt);
        if (!pending.length) { sendError(response, 409, '没有可回滚的变更'); return; }
        const outcome = await rollbackChangeBatch(await realpath(project.cwd), pending);
        const rolledAt = new Date().toISOString();
        await store.mutate(state => {
          for (const id of outcome.rolledBack) {
            const record = state.findChange(id);
            if (record) { record.rolledBackAt = rolledAt; record.acceptedAt = undefined; }
          }
        });
        for (const id of outcome.rolledBack) {
          const record = store.findChange(id);
          if (record) emit({ type: 'file_change', change: { id, taskId: record.taskId, path: record.path, tool: record.tool, status: 'rolled_back' }, taskId: record.taskId });
        }
        sendJson(response, 200, outcome);
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/approvals') {
        const status = url.searchParams.get('status') ?? 'pending';
        const approvals = store.snapshot().approvals.filter(item => status === 'all' || item.status === status);
        sendJson(response, 200, { approvals });
        return;
      }

      if (request.method === 'POST' && parts[0] === 'api' && parts[1] === 'approvals' && parts[3] === 'decide') {
        const body = await readBody(request);
        const decision = body.decision as ApprovalDecision;
        if (!['approve', 'reject', 'modify'].includes(decision)) { sendError(response, 400, 'decision 必须是 approve、reject 或 modify'); return; }
        const comment = typeof body.comment === 'string' ? body.comment.slice(0, 4000) : undefined;
        const approval = decideApproval(store, emit, parts[2] ?? '', decision, comment);
        if (!approval) { sendError(response, 409, '审批不存在或已处理'); return; }
        sendJson(response, 200, { approval });
        return;
      }

      sendError(response, 404, '未知接口');
    } catch (error) {
      sendError(response, 500, error instanceof Error ? error.message : String(error));
    }
  });
}
