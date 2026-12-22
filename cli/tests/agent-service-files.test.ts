import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools/index.js';
import type { ToolContext } from '../src/types.js';
import type { AddressInfo } from 'node:net';
import { listProjectFiles, readProjectFile, MAX_PREVIEW_BYTES } from '../../agent-service/src/files.js';
import { acceptableChange, changeStatus, groupChangesByFile, rollbackChangeBatch, rollbackFile, withChangeJournal, type BatchChange, type FileSnapshot } from '../../agent-service/src/changes.js';
import { createHttpServer } from '../../agent-service/src/http.js';
import { DesktopStore } from '../../agent-service/src/store.js';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))); });

async function setup(): Promise<ToolContext> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'verin-service-files-'));
  temporary.push(cwd);
  return { cwd, signal: new AbortController().signal, readState: new Map() };
}

function toolOf(tools: ReturnType<typeof createTools>, name: string) {
  const tool = tools.find(candidate => candidate.name === name);
  assert.ok(tool, `缺少工具 ${name}`);
  return tool;
}

test('文件树跳过依赖、版本库与凭据，按目录先序列出', async () => {
  const context = await setup();
  await fs.mkdir(path.join(context.cwd, 'src', 'scene'), { recursive: true });
  await fs.mkdir(path.join(context.cwd, 'node_modules', 'three'), { recursive: true });
  await fs.mkdir(path.join(context.cwd, '.git'), { recursive: true });
  await fs.writeFile(path.join(context.cwd, 'src', 'scene', 'main.ts'), 'export {}');
  await fs.writeFile(path.join(context.cwd, 'README.md'), '# demo');
  await fs.writeFile(path.join(context.cwd, '.env'), 'KEY=x');
  await fs.writeFile(path.join(context.cwd, 'node_modules', 'three', 'index.js'), 'module.exports = 1;');
  await fs.writeFile(path.join(context.cwd, '.git', 'config'), '[core]');

  const { entries, truncated } = await listProjectFiles(context.cwd);
  assert.equal(truncated, false);
  const paths = entries.map(entry => `${entry.type}:${entry.path}`);
  assert.deepEqual(paths, ['file:README.md', 'dir:src', 'dir:src/scene', 'file:src/scene/main.ts']);
  const file = entries.find(entry => entry.path === 'README.md');
  assert.equal(file?.size, 6);
});

test('只读预览拒绝越界路径与二进制，并标记超限截断', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'ok.txt'), 'hello');
  await assert.rejects(readProjectFile(context.cwd, '../outside.txt'), /路径|工作区/);
  await assert.rejects(readProjectFile(context.cwd, '.env'), /禁止访问/);
  await fs.writeFile(path.join(context.cwd, 'image.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
  await assert.rejects(readProjectFile(context.cwd, 'image.bin'), /二进制/);

  const large = 'a'.repeat(MAX_PREVIEW_BYTES + 1024);
  await fs.writeFile(path.join(context.cwd, 'large.txt'), large);
  const preview = await readProjectFile(context.cwd, 'large.txt');
  assert.equal(preview.truncated, true);
  assert.equal(preview.size, large.length);
  assert.equal(preview.content.length, MAX_PREVIEW_BYTES);
});

test('写入会记录前后快照，回滚可新建文件删除与改动还原', async () => {
  const context = await setup();
  const changes: FileSnapshot[] = [];
  const tools = withChangeJournal(createTools(), { cwd: context.cwd, onChange: async change => { changes.push(change); } });

  await toolOf(tools, 'write_file').execute({ path: 'new.ts', content: 'export const size = 1;' }, context);
  const created = changes.at(-1);
  assert.equal(created?.before, null);
  assert.equal(created?.after, 'export const size = 1;');
  assert.equal(created?.rollbackable, true);
  assert.equal(created?.path, 'new.ts');

  await rollbackFile(context.cwd, created!);
  await assert.rejects(fs.stat(path.join(context.cwd, 'new.ts')), /ENOENT/);

  await fs.writeFile(path.join(context.cwd, 'scene.ts'), 'const size = 1;');
  await toolOf(tools, 'read_file').execute({ path: 'scene.ts' }, context);
  await toolOf(tools, 'edit_file').execute({ path: 'scene.ts', old_text: 'size = 1', new_text: 'size = 2' }, context);
  const edited = changes.at(-1);
  assert.equal(edited?.before, 'const size = 1;');
  assert.equal(edited?.after, 'const size = 2;');

  await rollbackFile(context.cwd, edited!);
  assert.equal(await fs.readFile(path.join(context.cwd, 'scene.ts'), 'utf8'), 'const size = 1;');
});

test('文件在写入后又被改动时拒绝回滚', async () => {
  const context = await setup();
  const changes: FileSnapshot[] = [];
  const tools = withChangeJournal(createTools(), { cwd: context.cwd, onChange: async change => { changes.push(change); } });
  await fs.writeFile(path.join(context.cwd, 'scene.ts'), 'const size = 1;');
  await toolOf(tools, 'read_file').execute({ path: 'scene.ts' }, context);
  await toolOf(tools, 'edit_file').execute({ path: 'scene.ts', old_text: 'size = 1', new_text: 'size = 2' }, context);
  await fs.writeFile(path.join(context.cwd, 'scene.ts'), 'const size = 3;');
  await assert.rejects(rollbackFile(context.cwd, changes.at(-1)!), /已被后续修改/);
});

test('只包装写工具，读工具保持原对象', async () => {
  const context = await setup();
  const base = createTools();
  const tools = withChangeJournal(base, { cwd: context.cwd, onChange: async () => undefined });
  assert.equal(toolOf(tools, 'read_file'), toolOf(base, 'read_file'));
  assert.notEqual(toolOf(tools, 'write_file'), toolOf(base, 'write_file'));
  assert.notEqual(toolOf(tools, 'edit_file'), toolOf(base, 'edit_file'));
});

// 同一文件连续写入时，batch 记录的时间戳决定回滚顺序；倒序才能逐层还原。
function sceneBatch(): BatchChange[] {
  return [
    { id: 'first', path: 'scene.ts', before: 'const size = 1;', after: 'const size = 2;', rollbackable: true, createdAt: '2026-01-01T00:00:01.000Z' },
    { id: 'second', path: 'scene.ts', before: 'const size = 2;', after: 'const size = 3;', rollbackable: true, createdAt: '2026-01-01T00:00:02.000Z' },
  ];
}

test('批量回滚按写入时间倒序执行，逐层还原同一文件', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'scene.ts'), 'const size = 3;');
  const outcome = await rollbackChangeBatch(context.cwd, sceneBatch());
  assert.deepEqual(outcome.rolledBack, ['second', 'first']);
  assert.deepEqual(outcome.failed, []);
  assert.equal(await fs.readFile(path.join(context.cwd, 'scene.ts'), 'utf8'), 'const size = 1;');
});

test('批量回滚遇到冲突立即停止，保留更早变更的现场', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'scene.ts'), 'const size = 4;');
  const outcome = await rollbackChangeBatch(context.cwd, sceneBatch());
  assert.deepEqual(outcome.rolledBack, []);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0]?.id, 'second');
  assert.match(outcome.failed[0]?.error ?? '', /已被后续修改/);
  // 冲突后不应继续回滚更早的记录，文件保持用户改动。
  assert.equal(await fs.readFile(path.join(context.cwd, 'scene.ts'), 'utf8'), 'const size = 4;');
});

test('快照不完整的变更阻断批量回滚', async () => {
  const context = await setup();
  const outcome = await rollbackChangeBatch(context.cwd, [
    { id: 'big', path: 'big.ts', before: null, after: 'x', rollbackable: false, createdAt: '2026-01-01T00:00:01.000Z' },
  ]);
  assert.deepEqual(outcome.rolledBack, []);
  assert.match(outcome.failed[0]?.error ?? '', /快照不完整/);
});

test('接受状态幂等，已回滚的变更不可再接受', () => {
  assert.equal(acceptableChange({}), true);
  assert.equal(acceptableChange({ acceptedAt: '2026-01-01T00:00:00.000Z' }), false);
  assert.equal(acceptableChange({ rolledBackAt: '2026-01-01T00:00:00.000Z' }), false);
});

test('变更状态按回滚优先于接受，禁止状态组合归为已回滚', () => {
  assert.equal(changeStatus({}), 'pending');
  assert.equal(changeStatus({ acceptedAt: '2026-01-01T00:00:00.000Z' }), 'accepted');
  assert.equal(changeStatus({ rolledBackAt: '2026-01-01T00:00:00.000Z' }), 'rolled_back');
  assert.equal(changeStatus({ acceptedAt: '2026-01-01T00:00:00.000Z', rolledBackAt: '2026-01-01T00:00:02.000Z' }), 'rolled_back');
});

test('跨任务变更按文件分组，组按最新写入倒序并支持状态筛选', () => {
  const changes = [
    { id: 'c4', path: 'src/b.ts', createdAt: '2026-01-01T00:00:04.000Z', acceptedAt: '2026-01-01T00:00:05.000Z' },
    { id: 'c3', path: 'src/a.ts', createdAt: '2026-01-01T00:00:03.000Z' },
    { id: 'c2', path: 'src/a.ts', createdAt: '2026-01-01T00:00:02.000Z', rolledBackAt: '2026-01-01T00:00:06.000Z' },
    { id: 'c1', path: 'src/a.ts', createdAt: '2026-01-01T00:00:01.000Z' },
  ];
  const all = groupChangesByFile(changes);
  // src/b.ts 最新写入 c4 晚于 src/a.ts 的 c3，因此排在前面；组内保持最新在前。
  assert.deepEqual(all.map(group => group.path), ['src/b.ts', 'src/a.ts']);
  assert.deepEqual(all[1]?.changes.map(item => item.id), ['c3', 'c2', 'c1']);
  assert.deepEqual([all[1]?.pending, all[1]?.accepted, all[1]?.rolledBack], [2, 0, 1]);
  assert.deepEqual([all[0]?.pending, all[0]?.accepted, all[0]?.rolledBack], [0, 1, 0]);

  const pendingOnly = groupChangesByFile(changes, 'pending');
  assert.deepEqual(pendingOnly.map(group => group.path), ['src/a.ts']);
  assert.deepEqual(pendingOnly[0]?.changes.map(item => item.id), ['c3', 'c1']);
  assert.deepEqual(groupChangesByFile(changes, 'accepted')[0]?.changes.map(item => item.id), ['c4']);
  assert.deepEqual(groupChangesByFile(changes, 'rolled_back')[0]?.changes.map(item => item.id), ['c2']);
});

test('项目级变更接口跨任务聚合，按文件接受与回滚保持时间倒序与冲突停止', async () => {
  const cwd = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'verin-project-changes-')));
  temporary.push(cwd);
  await fs.writeFile(path.join(cwd, 'scene.ts'), 'const size = 3;');
  await fs.writeFile(path.join(cwd, 'extra.ts'), 'export const extra = 1;');

  const previousData = process.env.WEB3D_AGENT_SERVICE_DATA;
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'verin-project-state-'));
  temporary.push(dataDir);
  process.env.WEB3D_AGENT_SERVICE_DATA = dataDir;
  const store = new DesktopStore();
  await store.load();

  let projectId = '';
  let firstChangeId = '';
  let secondChangeId = '';
  let extraChangeId = '';
  await store.mutate(state => {
    const project = state.createProject('demo', cwd);
    projectId = project.id;
    const session = state.createSession(project.id, '会话');
    const firstTask = state.createTask({ sessionId: session.id, projectId: project.id, prompt: '第一次写入', mode: 'ask', demo: true, depth: 0 });
    const secondTask = state.createTask({ sessionId: session.id, projectId: project.id, prompt: '第二次写入', mode: 'ask', demo: true, depth: 0 });
    // 两次写入分别属于不同任务，且在同一文件上连续修改。
    const first = state.createChange({
      taskId: firstTask.id, sessionId: session.id, projectId: project.id, tool: 'edit_file',
      path: 'scene.ts', before: 'const size = 1;', after: 'const size = 2;', rollbackable: true,
    });
    first.createdAt = '2026-01-01T00:00:01.000Z';
    const second = state.createChange({
      taskId: secondTask.id, sessionId: session.id, projectId: project.id, tool: 'edit_file',
      path: 'scene.ts', before: 'const size = 2;', after: 'const size = 3;', rollbackable: true,
    });
    second.createdAt = '2026-01-01T00:00:02.000Z';
    const extra = state.createChange({
      taskId: secondTask.id, sessionId: session.id, projectId: project.id, tool: 'write_file',
      path: 'extra.ts', before: 'export const extra = 0;', after: 'export const extra = 1;', rollbackable: true,
    });
    extra.createdAt = '2026-01-01T00:00:03.000Z';
    firstChangeId = first.id;
    secondChangeId = second.id;
    extraChangeId = extra.id;
  });

  const server = createHttpServer(store);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const listResponse = await fetch(`${base}/api/projects/${projectId}/changes`);
    assert.equal(listResponse.status, 200);
    const listed = await listResponse.json() as {
      changes: Array<{ id: string }>;
      files: Array<{ path: string; pending: number; accepted: number; rolledBack: number; changes: Array<{ id: string }> }>;
    };
    assert.deepEqual(listed.files.map(group => group.path), ['extra.ts', 'scene.ts']);
    assert.equal(listed.files[1]?.pending, 2);
    assert.deepEqual(listed.files[1]?.changes.map(item => item.id), [secondChangeId, firstChangeId]);

    const badStatus = await fetch(`${base}/api/projects/${projectId}/changes?status=done`);
    assert.equal(badStatus.status, 400);

    // 按文件接受只影响目标文件，其余变更保持待处理。
    const acceptResponse = await fetch(`${base}/api/projects/${projectId}/changes/accept`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'extra.ts' }),
    });
    assert.deepEqual((await acceptResponse.json() as { accepted: string[] }).accepted, [extraChangeId]);
    const acceptedOnly = await (await fetch(`${base}/api/projects/${projectId}/changes?status=accepted`)).json() as {
      changes: Array<{ id: string }>; files: Array<{ path: string; pending: number }>;
    };
    assert.deepEqual(acceptedOnly.changes.map(item => item.id), [extraChangeId]);
    assert.equal(acceptedOnly.files[0]?.pending, 0);

    const missingPath = await fetch(`${base}/api/projects/${projectId}/changes/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(missingPath.status, 400);

    // 跨任务回滚同一文件：按写入时间倒序，先把 scene.ts 还原到 v1；extra.ts 不受影响。
    const rollbackResponse = await fetch(`${base}/api/projects/${projectId}/changes/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'scene.ts' }),
    });
    assert.equal(rollbackResponse.status, 200);
    assert.deepEqual(await rollbackResponse.json(), { rolledBack: [secondChangeId, firstChangeId], failed: [] });
    assert.equal(await fs.readFile(path.join(cwd, 'scene.ts'), 'utf8'), 'const size = 1;');
    assert.equal(await fs.readFile(path.join(cwd, 'extra.ts'), 'utf8'), 'export const extra = 1;');

    const rolled = await (await fetch(`${base}/api/projects/${projectId}/changes?status=rolled_back`)).json() as {
      files: Array<{ path: string; rolledBack: number }>;
    };
    assert.deepEqual(rolled.files.map(group => `${group.path}:${group.rolledBack}`), ['scene.ts:2']);

    // 已全部回滚的文件再次回滚返回 409，避免无效文件操作。
    const again = await fetch(`${base}/api/projects/${projectId}/changes/rollback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'scene.ts' }),
    });
    assert.equal(again.status, 409);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (previousData === undefined) delete process.env.WEB3D_AGENT_SERVICE_DATA;
    else process.env.WEB3D_AGENT_SERVICE_DATA = previousData;
  }
});
