import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHttpServer } from '../../agent-service/src/http.js';
import { startTask, type Emit, type ServiceEvent } from '../../agent-service/src/runner.js';
import { DesktopStore } from '../../agent-service/src/store.js';
import { listPlans, recordPlan } from '../src/plans.js';
import { createSession, saveSession } from '../src/session.js';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))); });

async function waitTask(store: DesktopStore, taskId: string, status: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (store.findTask(taskId)?.status === status) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`任务 ${taskId} 未在预期时间进入 ${status}`);
}

test('服务端 plan 模式保存待确认计划，批准后经 HTTP 在原会话发起执行', async () => {
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'verin-plan-project-')));
  temporary.push(cwd);
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'verin-plan-state-'));
  temporary.push(dataDir);
  const previousData = process.env.WEB3D_AGENT_SERVICE_DATA;
  process.env.WEB3D_AGENT_SERVICE_DATA = dataDir;
  const store = new DesktopStore();
  await store.load();

  const events: Array<ServiceEvent & { taskId?: string }> = [];
  const emit: Emit = event => { events.push(event); };
  let projectId = '';
  const cliSession = createSession(cwd);
  const sessionId = cliSession.id;
  await saveSession(cliSession);
  await store.mutate(state => {
    const project = state.createProject('plan-demo', cwd);
    projectId = project.id;
    const now = new Date().toISOString();
    state.sessions.unshift({ id: sessionId, projectId: project.id, title: '计划会话', createdAt: now, updatedAt: now });
  });

  const server = createHttpServer(store);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const planTaskId = startTask(store, emit, { sessionId, projectId, prompt: '规划实现步骤', mode: 'plan', demo: true });
    assert.ok(planTaskId);
    await waitTask(store, planTaskId, 'completed');
    assert.ok(events.some(event => event.type === 'plan_created' && event.taskId === planTaskId));
    const plans = await listPlans(cwd);
    assert.equal(plans.length, 1);
    const plan = plans[0]!;
    assert.equal(plan.status, 'pending');
    assert.equal(plan.sessionId, sessionId);

    const listed = await fetch(`${base}/api/projects/${projectId}/plans`);
    assert.equal(listed.status, 200);
    assert.equal((await listed.json() as { plans: unknown[] }).plans.length, 1);

    const earlyExecute = await fetch(`${base}/api/projects/${projectId}/plans/${plan.id}/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ demo: true }),
    });
    assert.equal(earlyExecute.status, 409);
    const badAction = await fetch(`${base}/api/projects/${projectId}/plans/${plan.id}/done`, { method: 'POST', body: '{}' });
    assert.equal(badAction.status, 400);

    const approved = await fetch(`${base}/api/projects/${projectId}/plans/${plan.id}/approve`, { method: 'POST', body: '{}' });
    assert.equal(approved.status, 200);
    assert.equal((await approved.json() as { plan: { status: string } }).plan.status, 'approved');

    const executed = await fetch(`${base}/api/projects/${projectId}/plans/${plan.id}/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ demo: true }),
    });
    assert.equal(executed.status, 201);
    const execution = await executed.json() as { taskId: string; plan: { status: string } };
    assert.equal(execution.plan.status, 'executed');
    await waitTask(store, execution.taskId, 'completed');
    const controller = new AbortController();
    const sse = await fetch(`${base}/api/tasks/${execution.taskId}/events`, { signal: controller.signal });
    const reader = sse.body!.getReader();
    const decoder = new TextDecoder();
    let streamText = '';
    try {
      const deadline = Date.now() + 5000;
      while (!streamText.includes('"type":"plan_updated"') && Date.now() < deadline) {
        const { done, value } = await reader.read();
        if (done) break;
        streamText += decoder.decode(value, { stream: true });
      }
    } finally {
      controller.abort();
    }
    assert.match(streamText, /"type":"plan_updated"/);
    const sessionFile = JSON.parse(await fs.readFile(path.join(cwd, '.web3d-agent', 'sessions', `${sessionId}.json`), 'utf8'));
    const users = sessionFile.messages.filter((message: { role: string }) => message.role === 'user');
    assert.equal(users.length, 2);
    assert.match(users[1].content, /用户已确认以下计划/);

    const executedAgain = await fetch(`${base}/api/projects/${projectId}/plans/${plan.id}/execute`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ demo: true }),
    });
    assert.equal(executedAgain.status, 409);

    const second = await recordPlan({ cwd, sessionId, reply: '先核对 src/main.ts，再补充验证步骤。' });
    const rejected = await fetch(`${base}/api/projects/${projectId}/plans/${second.id}/reject`, { method: 'POST', body: '{}' });
    assert.equal(rejected.status, 200);
    assert.equal((await rejected.json() as { plan: { status: string } }).plan.status, 'rejected');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (previousData === undefined) delete process.env.WEB3D_AGENT_SERVICE_DATA;
    else process.env.WEB3D_AGENT_SERVICE_DATA = previousData;
  }
});
