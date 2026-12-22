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

export interface BatchChange {
  id: string;
  path: string;
  before: string | null;
  after: string | null;
  rollbackable: boolean;
  createdAt: string;
}

export interface RollbackOutcome {
  rolledBack: string[];
  failed: { id: string; path: string; error: string }[];
}

export type ChangeStatus = 'pending' | 'accepted' | 'rolled_back';

// 接受只记录用户确认状态；已回滚的变更不可再接受，重复接受保持幂等。
export function acceptableChange(change: { acceptedAt?: string; rolledBackAt?: string }): boolean {
  return !change.rolledBackAt && !change.acceptedAt;
}

// 回滚优先于接受：回滚代表写入已撤销，清空接受状态后统一归为 rolled_back。
export function changeStatus(change: { acceptedAt?: string; rolledBackAt?: string }): ChangeStatus {
  if (change.rolledBackAt) return 'rolled_back';
  if (change.acceptedAt) return 'accepted';
  return 'pending';
}

export interface ChangeFileGroup<T> {
  path: string;
  pending: number;
  accepted: number;
  rolledBack: number;
  changes: T[];
}

// 跨任务聚合：同一路径的多次写入归为一组，组按最近一次写入时间倒序，
// 组内保持传入顺序（调用方按最新在前传入），便于用户从文件维度审阅。
export function groupChangesByFile<T extends { path: string; createdAt: string; acceptedAt?: string; rolledBackAt?: string }>(
  changes: T[],
  status: ChangeStatus | 'all' = 'all',
): ChangeFileGroup<T>[] {
  const groups = new Map<string, ChangeFileGroup<T>>();
  for (const change of changes) {
    const state = changeStatus(change);
    if (status !== 'all' && state !== status) continue;
    let group = groups.get(change.path);
    if (!group) {
      group = { path: change.path, pending: 0, accepted: 0, rolledBack: 0, changes: [] };
      groups.set(change.path, group);
    }
    group.changes.push(change);
    if (state === 'pending') group.pending += 1;
    else if (state === 'accepted') group.accepted += 1;
    else group.rolledBack += 1;
  }
  // 组内最新写入时间取最大值，不依赖调用方传入顺序。
  const latestOf = (group: ChangeFileGroup<T>) =>
    group.changes.reduce((latest, change) => (change.createdAt > latest ? change.createdAt : latest), '');
  return [...groups.values()].sort((a, b) => latestOf(b).localeCompare(latestOf(a)));
}

// 批量回滚按写入时间倒序执行，遇到冲突立即停止：后一次写入依赖前一次结果，
// 中途继续只会留下顺序错乱的半途状态。
export async function rollbackChangeBatch(root: string, changes: BatchChange[]): Promise<RollbackOutcome> {
  const outcome: RollbackOutcome = { rolledBack: [], failed: [] };
  const ordered = [...changes].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const change of ordered) {
    if (!change.rollbackable) {
      outcome.failed.push({ id: change.id, path: change.path, error: '快照不完整，无法安全回滚' });
      break;
    }
    try {
      await rollbackFile(root, change);
      outcome.rolledBack.push(change.id);
    } catch (error) {
      outcome.failed.push({ id: change.id, path: change.path, error: error instanceof Error ? error.message : String(error) });
      break;
    }
  }
  return outcome;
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
