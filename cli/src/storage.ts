import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

// 工作区内部状态目录（会话、计划等）必须是普通目录，不能跟随符号链接写到工作区外。
export async function ensurePrivateDir(cwd: string, ...parts: string[]): Promise<string> {
  const root = await realpath(cwd);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('私有状态目录必须是普通目录');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(current, { mode: 0o700 });
    }
  }
  return current;
}
