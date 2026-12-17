import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools/index.js';
import type { ToolContext } from '../src/types.js';
import { listProjectFiles, readProjectFile, MAX_PREVIEW_BYTES } from '../../agent-service/src/files.js';
import { acceptableChange, rollbackChangeBatch, rollbackFile, withChangeJournal, type BatchChange, type FileSnapshot } from '../../agent-service/src/changes.js';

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
