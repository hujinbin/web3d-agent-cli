import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolDefinition } from '../../cli/src/types.js';
import { readText, resolveInWorkspace } from '../../cli/src/tools/workspace.js';

// 变更日志保留写入前后的文本快照，供桌面端展示 diff 并在用户要求时回滚。
export const MAX_SNAPSHOT_CHARS = 128_000;

export interface FileSnapshot {
  tool: string;
  path: string;
  before: string | null;
  after: string | null;
  rollbackable: boolean;
}

export interface WriteJournalOptions {
  cwd: string;
  onChange: (change: FileSnapshot) => Promise<void>;
}

function snap(text: string): { value: string; complete: boolean } {
  return text.length <= MAX_SNAPSHOT_CHARS
    ? { value: text, complete: true }
    : { value: text.slice(0, MAX_SNAPSHOT_CHARS), complete: false };
}

async function snapshotFile(cwd: string, relative: string | undefined): Promise<{ text: string | null; complete: boolean }> {
  if (!relative) return { text: null, complete: false };
  try {
    const target = await resolveInWorkspace(cwd, relative);
    const text = await readText(target);
    return { text: snap(text).value, complete: text.length <= MAX_SNAPSHOT_CHARS };
  } catch (error) {
    // 新文件没有基线，回滚即删除；其余读取失败（超限、二进制、受限路径）视为不可回滚。
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, complete: true };
    return { text: null, complete: false };
  }
}

// 包装写工具而不改动 CLI 实现：执行前抓基线，成功后抓结果，交给上层落库并推送事件。
export function withChangeJournal(tools: ToolDefinition[], options: WriteJournalOptions): ToolDefinition[] {
  return tools.map(tool => {
    if (tool.kind !== 'write') return tool;
    return {
      ...tool,
      async execute(input, context) {
        const relative = typeof input.path === 'string' ? input.path : undefined;
        const base = await snapshotFile(options.cwd, relative);
        const result = await tool.execute(input, context);
        const after = await snapshotFile(options.cwd, relative);
        const resultPath = typeof (result as { path?: unknown })?.path === 'string'
          ? (result as { path: string }).path
          : (relative ?? '');
        await options.onChange({
          tool: tool.name,
          path: resultPath,
          before: base.text,
          after: after.text,
          rollbackable: base.complete && after.complete && (base.text !== null || after.text !== null),
        });
        return result;
      },
    };
  });
}

async function writeAtomic(target: string, content: string): Promise<void> {
  const temporary = path.join(path.dirname(target), `.verin-restore-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, target);
  } finally {
    await fs.unlink(temporary).catch(() => undefined);
  }
}

// 回滚只在文件内容仍等于写入结果时执行，避免覆盖用户或其它工具之后的改动。
export async function rollbackFile(root: string, change: { path: string; before: string | null; after: string | null }): Promise<void> {
  const target = await resolveInWorkspace(root, change.path);
  const current = await readText(target);
  if (change.after !== null && current !== change.after) throw new Error('文件已被后续修改改动，未执行回滚');
  if (change.before === null) {
    await fs.unlink(target);
    return;
  }
  await writeAtomic(target, change.before);
}
