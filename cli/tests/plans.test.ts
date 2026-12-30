import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  approvePlan, createPlanDocument, formatPlanMarkdown, listPlans, markPlanExecuted,
  planExecutionPrompt, readPlan, recordPlan, rejectPlan, savePlan,
} from '../src/plans.js';
import { createTools } from '../src/tools/index.js';
import type { ToolContext } from '../src/types.js';

const PLAN_REPLY = `# 修复场景销毁泄漏

## 目标

修复 Three.js 场景卸载后动画循环与材质未释放的问题，保持现有架构。

## 步骤

1. 调整 \`src/scene.ts\` 渲染循环并补充 dispose
   停止 requestAnimationFrame，释放独占 geometry 与 material。
2. 更新 \`README.md\` 与 .env 示例说明
   记录验证方式，忽略受保护的文件 .env。

## 验证

- 运行 npm test 核查场景清理用例
- 浏览器中卸载场景后确认动画停止

## 风险与注意事项

- 共享材质不能在局部组件卸载时释放
`;

test('规划回复解析为结构化计划，过滤受保护路径并支持无小节回退', () => {
  const plan = createPlanDocument({ cwd: process.cwd(), sessionId: 'session-plan-1', reply: PLAN_REPLY });
  assert.equal(plan.version, 1);
  assert.equal(plan.title, '修复场景销毁泄漏');
  assert.match(plan.goal, /修复 Three\.js 场景卸载/);
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0]!.title, '调整 src/scene.ts 渲染循环并补充 dispose');
  assert.deepEqual(plan.steps[0]!.files, ['src/scene.ts']);
  assert.match(plan.steps[0]!.detail, /geometry 与 material/);
  assert.deepEqual(plan.steps[1]!.files, ['README.md']);
  assert.deepEqual(plan.verification, ['运行 npm test 核查场景清理用例', '浏览器中卸载场景后确认动画停止']);
  assert.deepEqual(plan.risks, ['共享材质不能在局部组件卸载时释放']);
  assert.equal(plan.status, 'pending');
  assert.ok(plan.cwd);
  assert.doesNotMatch(JSON.stringify(plan.steps), /"\.env"/);
  assert.throws(() => createPlanDocument({ cwd: process.cwd(), sessionId: 'session-plan-2', reply: '  \n ' }), /规划回复为空/);
  const fallback = createPlanDocument({ cwd: process.cwd(), sessionId: 'session-plan-3', reply: '先核对 src/main.ts 再给出结论。' });
  assert.equal(fallback.steps.length, 1);
  assert.deepEqual(fallback.steps[0]!.files, ['src/main.ts']);
});

test('计划保存、查询、批准、拒绝与执行完成状态流转受约束', async () => {
  const root = await fsRealpath(await mkdtemp(path.join(os.tmpdir(), 'web3d-plans-')));
  try {
    const plan = await recordPlan({ cwd: root, sessionId: 'session-plan-flow', reply: PLAN_REPLY });
    const file = path.join(root, '.web3d-agent', 'plans', `${plan.id}.json`);
    const stored = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(stored.status, 'pending');
    assert.equal((await readPlan(root, plan.id)).title, plan.title);
    assert.equal((await listPlans(root)).length, 1);
    await assert.rejects(readPlan(root, '../outside'), /计划 ID 无效/);
    await assert.rejects(markPlanExecuted(root, plan.id), /只有已批准计划/);

    const approved = await approvePlan(root, plan.id);
    assert.equal(approved.status, 'approved');
    assert.ok(approved.approvedAt);
    await assert.rejects(approvePlan(root, plan.id), /只有待确认计划/);
    await assert.rejects(rejectPlan(root, plan.id), /只有待确认计划/);

    const prompt = planExecutionPrompt(approved);
    assert.match(prompt, /用户已确认以下计划/);
    assert.match(prompt, /src\/scene\.ts/);
    assert.match(prompt, /浏览器中卸载场景后确认动画停止/);
    assert.match(formatPlanMarkdown(approved), /## 步骤/);

    const executed = await markPlanExecuted(root, plan.id);
    assert.equal(executed.status, 'executed');
    const second = await recordPlan({ cwd: root, sessionId: 'session-plan-flow', reply: PLAN_REPLY });
    assert.equal((await rejectPlan(root, second.id)).status, 'rejected');
    assert.equal((await listPlans(root)).length, 2);
    await assert.rejects(savePlan({ ...plan, id: '../bad' }), /计划文档格式不正确/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('计划目录属于内部状态，模型只读工具不能直接读取计划文件', async () => {
  const root = await fsRealpath(await mkdtemp(path.join(os.tmpdir(), 'web3d-plans-tools-')));
  try {
    const plan = await recordPlan({ cwd: root, sessionId: 'session-plan-tools', reply: PLAN_REPLY });
    const context: ToolContext = { cwd: root, signal: new AbortController().signal, readState: new Map() };
    const readFileTool = createTools().find(tool => tool.name === 'read_file');
    assert.ok(readFileTool);
    await assert.rejects(
      readFileTool.execute({ path: `.web3d-agent/plans/${plan.id}.json` }, context),
      /禁止访问|内部/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function fsRealpath(target: string): Promise<string> {
  const { realpath } = await import('node:fs/promises');
  return realpath(target);
}
