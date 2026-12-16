import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTools } from '../src/tools/index.js';
import type { ToolContext } from '../src/types.js';
import { listProjectFiles, readProjectFile, MAX_PREVIEW_BYTES } from '../../agent-service/src/files.js';
import { rollbackFile, withChangeJournal, type FileSnapshot } from '../../agent-service/src/changes.js';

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
