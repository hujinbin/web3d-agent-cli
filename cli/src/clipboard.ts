import { spawn } from 'node:child_process';
import type { Message } from './types.js';

export interface ClipboardCandidate {
  command: string;
  args: string[];
}

// 仅列出各平台的剪贴板写入程序，全部通过 argv 与 stdin 传递内容，不经过 shell。
export function clipboardCandidates(platform: NodeJS.Platform): ClipboardCandidate[] {
  if (platform === 'win32') return [{ command: 'clip.exe', args: [] }];
  if (platform === 'darwin') return [{ command: 'pbcopy', args: [] }];
  return [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  ];
}

// 取最近一条带正文的助手回复，跳过仅包含工具调用的空正文消息。
export function lastAssistantReply(messages: readonly Message[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== 'assistant' || typeof message.content !== 'string') continue;
    if (message.content.trim()) return message.content;
  }
  return null;
}

function runCandidate(candidate: ClipboardCandidate, text: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(candidate.command, candidate.args, {
      shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    let settled = false;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${candidate.command} 超时`));
    }, timeoutMs);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(0, 500); });
    // 找不到程序时保留 ENOENT 交由调用方尝试下一个候选，其余错误直接报告。
    child.on('error', error => finish(error));
    child.on('close', code => {
      if (code === 0) finish();
      else finish(new Error(`退出码 ${code}${stderr.trim() ? `：${stderr.trim()}` : ''}`));
    });
    child.stdin.on('error', () => { /* 程序提前退出时由 close 或超时给出结果。 */ });
    child.stdin.end(text, 'utf8');
  });
}

export async function copyWithCandidates(text: string, candidates: readonly ClipboardCandidate[], timeoutMs = 5_000): Promise<ClipboardCandidate> {
  let lastError: Error | null = null;
  for (const candidate of candidates) {
    try {
      await runCandidate(candidate, text, timeoutMs);
      return candidate;
    } catch (error) {
      lastError = error as Error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw new Error(lastError ? `未找到可用的剪贴板程序（已尝试 ${candidates.map(item => item.command).join('、')}）` : '没有可用的剪贴板程序');
}

export async function copyToClipboard(text: string): Promise<ClipboardCandidate> {
  return copyWithCandidates(text, clipboardCandidates(process.platform));
}
