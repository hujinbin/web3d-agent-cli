import * as fs from 'node:fs/promises';
import path from 'node:path';
import { IGNORED_DIRECTORIES, isBlocked, resolveInWorkspace } from '../../cli/src/tools/workspace.js';

// 桌面端只做只读浏览与预览，写入仍必须回到 Agent 工具与审批流程。
export const MAX_PREVIEW_BYTES = 512 * 1024;
export const MAX_TREE_ENTRIES = 2000;

export interface FileTreeEntry {
  path: string;
  type: 'file' | 'dir';
  size?: number;
}

export interface FilePreview {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
}

export async function listProjectFiles(cwd: string): Promise<{ entries: FileTreeEntry[]; truncated: boolean }> {
  const root = await fs.realpath(cwd);
  const entries: FileTreeEntry[] = [];
  let truncated = false;

  const visit = async (directory: string): Promise<void> => {
    const items = (await fs.readdir(directory, { withFileTypes: true }))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (entries.length >= MAX_TREE_ENTRIES) { truncated = true; return; }
      // 与 CLI 工具保持一致：跳过符号链接、版本库内部、凭据与依赖目录。
      if (item.isSymbolicLink()) continue;
      const full = path.join(directory, item.name);
      const relative = path.relative(root, full).replaceAll('\\', '/');
      if (isBlocked(relative)) continue;
      if (item.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(item.name)) continue;
        entries.push({ path: relative, type: 'dir' });
        await visit(full);
      } else if (item.isFile()) {
        const info = await fs.stat(full).catch(() => undefined);
        if (info?.isFile()) entries.push({ path: relative, type: 'file', size: info.size });
      }
    }
  };

  await visit(root);
  return { entries, truncated };
}

export async function readProjectFile(cwd: string, relative: string): Promise<FilePreview> {
  const target = await resolveInWorkspace(cwd, relative);
  const handle = await fs.open(target, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('目标不是普通文件');
    // 只读预览允许截断，但必须先排除二进制内容。
    const buffer = Buffer.alloc(MAX_PREVIEW_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const result = await handle.read(buffer, total, buffer.length - total, null);
      if (!result.bytesRead) break;
      total += result.bytesRead;
    }
    const data = buffer.subarray(0, Math.min(total, MAX_PREVIEW_BYTES));
    if (data.includes(0)) throw new Error('二进制文件不支持预览');
    return {
      path: relative.replaceAll('\\', '/'),
      content: data.toString('utf8'),
      size: info.size,
      truncated: total > MAX_PREVIEW_BYTES || info.size > MAX_PREVIEW_BYTES,
    };
  } finally {
    await handle.close();
  }
}
