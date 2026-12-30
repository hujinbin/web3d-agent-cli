import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('构建后的 CLI 可以在无项目依赖的独立目录使用 DSH 完成任务', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-standalone-'));
  try {
    const standalone = path.join(root, 'web3d-agent.mjs');
    await copyFile(cli, standalone);
    await writeFile(path.join(root, 'scene.ts'), "import * as THREE from 'three';\nrequestAnimationFrame(render);\n");
    const launch = (...args: string[]) => exec(process.execPath, [standalone, '-C', root, ...args], {
      timeout: 20_000, encoding: 'utf8', cwd: root, env: { ...process.env, NODE_PATH: '' },
    });
    assert.equal(JSON.parse((await launch('doctor', '--json')).stdout).runtime.version, '0.2.1-rc.5');
    const events = (await launch('run', '检查项目', '--demo', '--json')).stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.at(-1).reason, 'completed');
    assert.deepEqual(events.filter(event => event.type === 'tool_start').map(event => event.name), ['list_files', 'check_project']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI 初始化、JSONL 离线演示和会话恢复贯通', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-'));
  try {
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, ...args], { timeout: 20_000, encoding: 'utf8' });
    await launch('init');
    await writeFile(path.join(root, 'README.md'), '# Three.js / Python 项目');
    const config = JSON.parse(await readFile(path.join(root, 'web3d-agent.json'), 'utf8'));
    assert.equal(Object.hasOwn(config, 'model'), false);
    const result = await launch('run', '检查项目', '--demo', '--json');
    const events = result.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.at(-1).reason, 'completed');
    assert.deepEqual(events.filter(event => event.type === 'tool_start').map(event => event.name), ['list_files', 'check_project']);
    const id = events.at(-1).sessionId;
    const second = await launch('run', '再检查一次', '--demo', '--json', '--resume', id);
    const nextEvents = second.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(nextEvents.at(-1).sessionId, id);
    assert.equal(nextEvents.filter(event => event.type === 'tool_start').length, 2);
    const session = JSON.parse(await readFile(path.join(root, '.web3d-agent', 'sessions', `${id}.json`), 'utf8'));
    assert.equal(session.messages.filter((message: { role: string }) => message.role === 'user').length, 2);
    assert.match((await launch('rules')).stdout, /Three.js 场景开发规则/);
    assert.match((await launch('doctor')).stdout, /DeepSeek Harness 0\.2\.1-rc\.5/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI map 命令输出仓库地图文本与 JSON', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-map-'));
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({
      name: 'demo',
      main: 'src/index.ts',
      scripts: { build: 'vite build' },
      dependencies: { three: '^0.170.0' },
    }));
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'src', 'index.ts'), 'export {};\n');
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, 'map', ...args], { timeout: 20_000, encoding: 'utf8' });
    const text = (await launch()).stdout;
    assert.match(text, /## 仓库地图/);
    assert.match(text, /### 入口文件/);
    assert.match(text, /`src\/index\.ts`/);
    assert.match(text, /three@\^0\.170\.0/);
    const report = JSON.parse((await launch('--json')).stdout);
    assert.equal(report.schemaVersion, 1);
    assert.ok(report.ecosystem.includes('Three.js ^0.170.0'));
    assert.ok(report.entryFiles.some((entry: { path: string }) => entry.path === 'src/index.ts'));
    assert.equal(report.coverage.directoriesTruncated, false);
    assert.ok(report.scripts.some((script: { name: string }) => script.name === 'build'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI plan 模式生成待确认计划，批准后在同会话执行', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-plan-'));
  try {
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, ...args], { timeout: 20_000, encoding: 'utf8' });
    const planned = await launch('run', '规划项目清理', '--mode', 'plan', '--demo', '--json');
    const events = planned.stdout.trim().split('\n').map(line => JSON.parse(line));
    const created = events.find(event => event.type === 'plan_created');
    assert.ok(created);
    assert.equal(created.plan.status, 'pending');
    assert.equal(events.at(-1).reason, 'completed');
    const planId = created.plan.id as string;
    const sessionId = events.at(-1).sessionId as string;

    await assert.rejects(launch('plan', 'execute', planId, '--demo', '--json'), (error: unknown) => {
      const failure = error as { stdout: string };
      assert.match(JSON.parse(failure.stdout).message, /计划状态为 pending/);
      return true;
    });
    const listed = JSON.parse((await launch('plan', 'list', '--json')).stdout);
    assert.equal(listed.plans.length, 1);
    assert.match((await launch('plan', 'show', planId)).stdout, /# 计划：/);
    assert.match((await launch('plan', 'show', planId)).stdout, /## 步骤/);
    const approved = JSON.parse((await launch('plan', 'approve', planId, '--json')).stdout);
    assert.equal(approved.status, 'approved');
    assert.ok(approved.approvedAt);

    const executed = await launch('plan', 'execute', planId, '--demo', '--json');
    const executedEvents = executed.stdout.trim().split('\n').map(line => JSON.parse(line));
    const updated = executedEvents.find(event => event.type === 'plan_updated');
    assert.equal(updated.plan.status, 'executed');
    const done = executedEvents.find(event => event.type === 'done');
    assert.equal(done.reason, 'completed');
    assert.equal(done.sessionId, sessionId);
    const session = JSON.parse(await readFile(path.join(root, '.web3d-agent', 'sessions', `${sessionId}.json`), 'utf8'));
    const users = session.messages.filter((message: { role: string }) => message.role === 'user');
    assert.equal(users.length, 2);
    assert.match(users[1].content, /用户已确认以下计划/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI pr 命令输出 PR 描述 Markdown 与 JSON', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-pr-'));
  try {
    const runGit = (...args: string[]) => exec('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    await runGit('init', '-q', '-b', 'main');
    await writeFile(path.join(root, 'a.txt'), 'one\n');
    await runGit('add', 'a.txt');
    await runGit('commit', '-q', '-m', 'init');
    await runGit('switch', '-q', '-c', 'feature/pr');
    await writeFile(path.join(root, 'a.txt'), 'one\ntwo\n');
    await runGit('add', 'a.txt');
    await runGit('commit', '-q', '-m', 'feat: 增加内容');
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, 'pr', ...args], { timeout: 20_000, encoding: 'utf8' });
    const text = (await launch()).stdout;
    assert.match(text, /## 建议标题/);
    assert.match(text, /feat: 增加内容/);
    assert.match(text, /`a\.txt`（\+1 \/ -0）/);
    const report = JSON.parse((await launch('--json', '--base', 'main')).stdout);
    assert.equal(report.base, 'main');
    assert.equal(report.empty, false);
    assert.equal(report.commits[0].subject, 'feat: 增加内容');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI review 命令输出评审报告 Markdown 与 JSON', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-review-'));
  try {
    const runGit = (...args: string[]) => exec('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    await runGit('init', '-q', '-b', 'main');
    await writeFile(path.join(root, 'base.txt'), 'base\n');
    await runGit('add', 'base.txt');
    await runGit('commit', '-q', '-m', 'init');
    await runGit('switch', '-q', '-c', 'feature/review');
    await writeFile(path.join(root, 'danger.js'), 'debugger;\n');
    await runGit('add', 'danger.js');
    await runGit('commit', '-q', '-m', 'chore: 添加调试');
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, 'review', ...args], { timeout: 20_000, encoding: 'utf8' });
    const text = (await launch()).stdout;
    assert.match(text, /## 代码评审报告/);
    assert.match(text, /规则 `debugger`/);
    assert.match(text, /测试建议/);
    const report = JSON.parse((await launch('--json', '--base', 'main')).stdout);
    assert.equal(report.base, 'main');
    assert.equal(report.empty, false);
    assert.ok(report.findings.some((finding: { rule: string }) => finding.rule === 'debugger'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('本地 check 无需模型配置，JSON 与文本均返回实际逐文件诊断', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-check-'));
  try {
    await writeFile(path.join(root, 'scene.ts'), "import * as THREE from 'three';\nconst renderer = new THREE.WebGLRenderer();\nrequestAnimationFrame(render);\n");
    await writeFile(path.join(root, 'backend.py'), 'async def load():\n    return requests.get(url)\n');
    await writeFile(path.join(root, 'web3d-agent.json'), 'invalid config should not prevent a local source check');
    const launch = (...args: string[]) => exec(process.execPath, [cli, '-C', root, 'check', ...args], { timeout: 20_000, encoding: 'utf8' });
    const report = JSON.parse((await launch('--json')).stdout);
    assert.equal(report.schemaVersion, 1);
    assert.equal(report.summary.scannedFiles, 2);
    assert.equal(report.summary.skippedFiles, 0);
    assert.ok(report.diagnostics.some((item: { code: string; file: string; line: number; evidence: string }) =>
      item.code === 'threejs.cleanup-review' && item.file === 'scene.ts' && item.line > 0 && item.evidence));
    assert.ok(report.diagnostics.some((item: { code: string }) => item.code === 'python.async-blocking-review'));
    const text = (await launch()).stdout;
    assert.match(text, /读取源码 2/);
    assert.match(text, /scene.ts:\d+/);
    assert.doesNotMatch(text, /undefined/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('doctor --json 报告 DSH 版本并只公开密钥设置状态', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-doctor-'));
  try {
    const fakeKey = 'local-fixture-key-only';
    const result = await exec(process.execPath, [cli, '-C', root, 'doctor', '--json'], {
      timeout: 20_000, encoding: 'utf8', env: { ...process.env, WEB3D_API_KEY: fakeKey },
    });
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.runtime, { name: 'DeepSeek Harness', version: '0.2.1-rc.5' });
    assert.equal(report.apiKeyConfigured, true);
    assert.equal(report.modelRequestPerformed, false);
    assert.equal(report.rules.count, 3);
    assert.ok(Array.isArray(report.rules.sources));
    assert.ok(!result.stdout.includes(fakeKey));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('CLI 没有模型配置时明确失败，不假装执行；帮助不需要配置', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-invalid-'));
  try {
    assert.match((await exec(process.execPath, [cli, '--help'], { cwd: root, encoding: 'utf8' })).stdout, /--base-url/);
    const env = { ...process.env }; delete env.WEB3D_MODEL;
    await assert.rejects(exec(process.execPath, [cli, '-C', root, 'run', '测试', '--json'], { env, encoding: 'utf8' }), (error: unknown) => {
      const failure = error as { code: number; stdout: string };
      assert.equal(failure.code, 1);
      assert.match(JSON.parse(failure.stdout).message, /模型名/);
      return true;
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('真实 CLI 经本机模型接口读取并编辑 Three.js 和 Python 文件', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-cli-api-'));
  let step = 0;
  const requests: { messages: { role: string; content: string }[]; tools: unknown[] }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    const files = ['scene.ts', 'api.py'];
    let message: unknown;
    if (step < 2) {
      const tool = step === 0 ? 'read_file' : 'edit_file';
      message = { role: 'assistant', content: null, tool_calls: files.map((file, index) => ({
        // 模拟每轮重复使用 ID 的兼容网关。
        id: `call_${index}`, type: 'function', function: { name: tool, arguments: JSON.stringify(step === 0 ? { path: file } : {
          path: file, old_text: index === 0 ? 'const pixelRatio = 4;' : 'timeout = None',
          new_text: index === 0 ? 'const pixelRatio = 2;' : 'timeout = 30',
        }) },
      })) };
    } else message = { role: 'assistant', content: '已调整像素比和后端超时，尚未运行浏览器或 Python 测试。' };
    step++;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: step <= 2 ? 'tool_calls' : 'stop' }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await writeFile(path.join(root, 'scene.ts'), "import * as THREE from 'three';\nconst pixelRatio = 4;\n");
    await writeFile(path.join(root, 'api.py'), 'timeout = None\n');
    const address = server.address() as { port: number };
    const result = await exec(process.execPath, [cli, '-C', root, 'run', '调整场景与接口', '--json', '--mode', 'auto-edit', '--no-stream', '--model', 'test-model', '--base-url', `http://127.0.0.1:${address.port}/v1`], { timeout: 20_000, encoding: 'utf8' });
    assert.match(await readFile(path.join(root, 'scene.ts'), 'utf8'), /pixelRatio = 2/);
    assert.match(await readFile(path.join(root, 'api.py'), 'utf8'), /timeout = 30/);
    assert.equal(requests.length, 3);
    assert.equal(requests[0]!.tools.length, 14);
    assert.match(requests[0]!.messages[0]!.content, /Three.js 场景开发规则/);
    assert.equal(JSON.parse(result.stdout.trim().split('\n').at(-1)!).reason, 'completed');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
