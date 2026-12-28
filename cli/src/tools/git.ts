import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolContext, ToolDefinition } from '../types.js';
import { checkAbort, inputKeys, integerArg, MAX_OUTPUT_CHARS, textArg, workspacePath } from './workspace.js';
import { buildPrDescription, parseCommitLines, parseNumstat, refValueError, type PrDescription } from '../pr.js';
import { buildReviewReport, parseAddedLines, REVIEW_MAX_PATCH_FILES, type ReviewFileInput, type ReviewReport } from '../review.js';

const str = { type: 'string' };

interface GitRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut: boolean;
  aborted: boolean;
}

function joined(result: GitRunResult): string {
  return [result.stdout, result.stderr].map(text => text.trim()).filter(Boolean).join('\n').slice(0, MAX_OUTPUT_CHARS);
}

// 统一的 git 执行器：不经过 shell，关闭交互提示与分页器，输出上限与 run_command 保持一致。
async function runGit(context: ToolContext, args: string[], timeout: number): Promise<GitRunResult> {
  checkAbort(context);
  return await new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: context.cwd,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0' },
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    const collect = (chunk: string, target: 'stdout' | 'stderr'): void => {
      const remaining = MAX_OUTPUT_CHARS - stdout.length - stderr.length;
      if (remaining <= 0) { truncated = true; return; }
      const piece = chunk.slice(0, remaining);
      if (chunk.length > remaining) truncated = true;
      if (target === 'stdout') stdout += piece;
      else stderr += piece;
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => collect(chunk, 'stdout'));
    child.stderr.on('data', (chunk: string) => collect(chunk, 'stderr'));
    const terminate = (): void => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        // 只终止本次创建的进程树，不按进程名称批量操作。
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        killer.on('error', () => child.kill());
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    };
    const onAbort = (): void => { aborted = true; terminate(); };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeout);
    context.signal.addEventListener('abort', onAbort, { once: true });
    const cleanup = (): void => { clearTimeout(timer); context.signal.removeEventListener('abort', onAbort); };
    child.on('error', error => { cleanup(); reject(new Error(`git 无法启动：${error.message}`)); });
    child.on('close', (code) => {
      cleanup();
      resolve({ exitCode: code, stdout, stderr, truncated, timedOut, aborted });
    });
    if (context.signal.aborted) onAbort();
  });
}

// 只读工具遇到非零退出直接报错，让模型看到 git 的原始诊断。
function requireGit(result: GitRunResult, verb: string): GitRunResult {
  if (result.aborted) throw new Error(`git ${verb} 已取消`);
  if (result.timedOut) throw new Error(`git ${verb} 超时`);
  if (result.exitCode !== 0) throw new Error(`git ${verb} 失败（退出码 ${result.exitCode}）：${joined(result) || '无输出'}`);
  return result;
}

// 写入类工具失败时返回结构化结果，与 run_command 的 exitCode / isError 约定一致。
function writeOutcome(result: GitRunResult, verb: string, extra: Record<string, unknown>): Record<string, unknown> {
  if (result.aborted) return { ...extra, timedOut: false, aborted: true, truncated: result.truncated, isError: true };
  if (result.timedOut) return { ...extra, timedOut: true, aborted: false, truncated: result.truncated, isError: true };
  return {
    ...extra, exitCode: result.exitCode, output: joined(result), truncated: result.truncated,
    timedOut: false, aborted: false, isError: result.exitCode !== 0,
  };
}

export interface GitStatusChange {
  status: string;
  path: string;
  originalPath?: string;
}

export interface ParsedGitStatus {
  branch: string | null;
  detached: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  upstreamGone: boolean;
  changes: GitStatusChange[];
}

// 解析 `git status --porcelain=v1 -b -z`：-z 下重命名条目会在新路径后紧跟一个源路径字段。
export function parseStatusOutput(raw: string): ParsedGitStatus {
  const tokens = raw.split('\0');
  let branch: string | null = null;
  let detached = false;
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let upstreamGone = false;
  const changes: GitStatusChange[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (!token) continue;
    if (token.startsWith('## ')) {
      const header = token.slice(3).trim();
      if (header === 'HEAD (no branch)') { detached = true; continue; }
      if (header.startsWith('No commits yet on ')) { branch = header.slice('No commits yet on '.length); continue; }
      let head = header;
      let track = '';
      const bracket = header.lastIndexOf(' [');
      if (bracket !== -1 && header.endsWith(']')) { head = header.slice(0, bracket); track = header.slice(bracket + 2, -1); }
      const dots = head.indexOf('...');
      branch = dots === -1 ? head : head.slice(0, dots);
      if (dots !== -1) upstream = head.slice(dots + 3);
      if (track === 'gone') upstreamGone = true;
      ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
      continue;
    }
    if (token.length < 4 || token[2] !== ' ') continue;
    const status = token.slice(0, 2);
    const record: GitStatusChange = { status, path: token.slice(3) };
    if (/[RC]/.test(status)) {
      const original = tokens[index + 1];
      if (original !== undefined) { record.originalPath = original; index += 1; }
    }
    changes.push(record);
  }
  return { branch, detached, upstream, ahead, behind, upstreamGone, changes };
}

// 把工作区内任意合法路径转成相对工作区根目录的 git pathspec。
async function pathspecOf(context: ToolContext, input: string): Promise<string> {
  const target = await workspacePath(context, input);
  const root = await fs.realpath(context.cwd);
  const relative = path.relative(root, target);
  if (!relative) throw new Error('path 不能指向工作区根目录本身');
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('路径超出当前工作区');
  return relative.replaceAll('\\', '/');
}

async function gitStatus(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, []);
  const result = requireGit(await runGit(context, ['status', '--porcelain=v1', '-b', '-z'], 30_000), 'status');
  const parsed = parseStatusOutput(result.stdout);
  return {
    ...parsed,
    clean: parsed.changes.length === 0,
    truncated: result.truncated,
    ...(result.stderr.trim() ? { stderr: result.stderr.trim().slice(0, 1000) } : {}),
  };
}

async function gitDiff(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, ['path', 'staged']);
  checkAbort(context);
  if (input.staged !== undefined && typeof input.staged !== 'boolean') throw new Error('staged 必须为布尔值');
  const staged = input.staged === true;
  const relative = input.path === undefined ? undefined : await pathspecOf(context, textArg(input, 'path'));
  const args = ['--no-pager', 'diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (staged) args.push('--cached');
  if (relative) args.push('--', relative);
  const result = requireGit(await runGit(context, args, 30_000), 'diff');
  return {
    path: relative ?? null,
    staged,
    patch: result.stdout,
    truncated: result.truncated,
    ...(result.stderr.trim() ? { stderr: result.stderr.trim().slice(0, 1000) } : {}),
  };
}

async function gitCommit(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, ['message', 'files', 'timeout_ms']);
  checkAbort(context);
  const message = textArg(input, 'message').trim();
  if (!message) throw new Error('message 不能为空');
  if (message.length > 4000) throw new Error('message 不能超过 4000 字符');
  const timeout = integerArg(input, 'timeout_ms', 60_000, 1, 120_000);
  const rawFiles = input.files;
  if (rawFiles !== undefined && !Array.isArray(rawFiles)) throw new Error('files 必须为字符串数组');
  const pathspecs: string[] = [];
  if (Array.isArray(rawFiles)) {
    if (!rawFiles.length) throw new Error('files 不能为空数组；提交全部改动请省略 files');
    if (rawFiles.length > 100) throw new Error('files 最多 100 项');
    for (const item of rawFiles) {
      if (typeof item !== 'string' || !item.trim() || item.includes('\0')) throw new Error('files 必须为非空字符串数组');
      pathspecs.push(await pathspecOf(context, item.trim()));
    }
  }
  // 指定 files 时只暂存并提交这些路径，未列出的工作区改动保持原样。
  const addArgs = pathspecs.length ? ['add', '-A', '--', ...pathspecs] : ['add', '-A'];
  const add = await runGit(context, addArgs, timeout);
  if (add.aborted || add.timedOut || add.exitCode !== 0) return writeOutcome(add, 'add', { committed: false, stage: 'add' });
  const commit = await runGit(context, ['commit', '-m', message, ...(pathspecs.length ? ['--', ...pathspecs] : [])], timeout);
  if (commit.aborted || commit.timedOut || commit.exitCode !== 0) {
    const failed = writeOutcome(commit, 'commit', { committed: false, stage: 'commit' });
    return { ...failed, output: [joined(add), failed.output].filter(Boolean).join('\n') };
  }
  let hash: string | undefined;
  const head = await runGit(context, ['rev-parse', '--short', 'HEAD'], timeout);
  if (head.exitCode === 0) hash = head.stdout.trim() || undefined;
  return {
    committed: true,
    stage: 'commit',
    exitCode: 0,
    commit: hash ?? null,
    paths: pathspecs.length ? pathspecs : 'all',
    output: [joined(add), joined(commit)].filter(Boolean).join('\n'),
    truncated: add.truncated || commit.truncated,
    timedOut: false,
    aborted: false,
    isError: false,
  };
}

function branchNameError(name: string): string | null {
  if (!name || name.length > 200) return 'name 长度必须为 1 到 200';
  if (name.startsWith('-')) return '分支名不能以 - 开头';
  if (name === '@') return '分支名不能是 @';
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return '分支名只能包含字母、数字、点、下划线、斜杠和连字符';
  if (name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock') || name.startsWith('/')) return '分支名不符合 git 引用格式';
  if (name.split('/').some(part => !part || part.startsWith('.'))) return '分支名的路径段不能为空或以点开头';
  return null;
}

async function gitBranch(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, ['action', 'name', 'start_point', 'timeout_ms']);
  checkAbort(context);
  const action = textArg(input, 'action');
  if (!['create', 'switch', 'delete'].includes(action)) throw new Error('action 必须是 create、switch 或 delete');
  const name = textArg(input, 'name');
  const nameError = branchNameError(name);
  if (nameError) throw new Error(nameError);
  const timeout = integerArg(input, 'timeout_ms', 30_000, 1, 120_000);
  let args: string[];
  if (action === 'create') {
    if (input.start_point === undefined) args = ['branch', name];
    else {
      const startPoint = textArg(input, 'start_point');
      const pointError = refValueError(startPoint, 'start_point');
      if (pointError) throw new Error(pointError);
      args = ['branch', name, startPoint];
    }
  } else if (action === 'switch') {
    if (input.start_point !== undefined) throw new Error('switch 不接受 start_point；需要指定起点请先 create 再 switch');
    args = ['switch', name];
  } else {
    if (input.start_point !== undefined) throw new Error('delete 不接受 start_point');
    args = ['branch', '-d', name];
  }
  const result = await runGit(context, args, timeout);
  return writeOutcome(result, 'branch', { ok: !result.aborted && !result.timedOut && result.exitCode === 0, action, name });
}

// 自动基线优先取 origin/HEAD，其次 main/master；多个候选都不存在时要求显式指定 base。
async function defaultPrBase(context: ToolContext): Promise<string> {
  const originHead = await runGit(context, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], 10_000);
  const remoteRef = originHead.stdout.trim();
  if (originHead.exitCode === 0 && remoteRef) return remoteRef;
  for (const candidate of ['main', 'master']) {
    const exists = await runGit(context, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], 10_000);
    if (exists.exitCode === 0) return candidate;
  }
  throw new Error('无法确定默认基线分支，请用 base 指定（例如 main 或 origin/main）');
}

// 只读取提交记录与 diff 统计（numstat），不读取 diff 正文，避免大改动撑爆输出预算。
export async function collectPrDescription(context: ToolContext, options: { base?: string } = {}): Promise<PrDescription> {
  checkAbort(context);
  let base: string;
  if (options.base !== undefined) {
    const error = refValueError(options.base, 'base');
    if (error) throw new Error(error);
    base = options.base;
  } else {
    base = await defaultPrBase(context);
  }
  const baseCheck = await runGit(context, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], 10_000);
  if (baseCheck.exitCode !== 0) throw new Error(`基线引用不存在：${base}`);
  const headRef = requireGit(await runGit(context, ['rev-parse', '--abbrev-ref', 'HEAD'], 10_000), 'rev-parse');
  const branchRaw = headRef.stdout.trim();
  const branch = branchRaw && branchRaw !== 'HEAD' ? branchRaw : null;
  let head = branch;
  if (!head) {
    const short = requireGit(await runGit(context, ['rev-parse', '--short', 'HEAD'], 10_000), 'rev-parse');
    head = short.stdout.trim() || 'HEAD';
  }
  const log = requireGit(await runGit(context, ['log', '--no-color', '--format=%h%x09%s', `${base}..HEAD`], 30_000), 'log');
  const numstat = requireGit(await runGit(context, ['diff', '--no-color', '--no-ext-diff', '--numstat', `${base}...HEAD`], 30_000), 'diff');
  return buildPrDescription({
    base,
    head,
    branch,
    commits: parseCommitLines(log.stdout),
    files: parseNumstat(numstat.stdout),
    truncated: log.truncated || numstat.truncated,
  });
}

async function gitPr(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, ['base']);
  const base = input.base === undefined ? undefined : textArg(input, 'base');
  return await collectPrDescription(context, { base });
}

// 按文件读取 `--unified=0` 的新增行做规则扫描，限制文件数与输出预算，超限文件仅按路径与行数分级。
export async function collectReviewReport(context: ToolContext, options: { base?: string } = {}): Promise<ReviewReport> {
  checkAbort(context);
  const pr = await collectPrDescription(context, options);
  const files: ReviewFileInput[] = [];
  let truncated = pr.truncated;
  let scanned = 0;
  for (const file of pr.files) {
    checkAbort(context);
    const entry: ReviewFileInput = { path: file.path, additions: file.additions, deletions: file.deletions, patchScanned: false };
    if (file.additions === null || file.deletions === null || scanned >= REVIEW_MAX_PATCH_FILES) {
      files.push(entry);
      continue;
    }
    scanned += 1;
    const diff = await runGit(context, [
      'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', `${pr.base}...HEAD`, '--', file.path,
    ], 15_000);
    if (diff.aborted) checkAbort(context);
    if (diff.timedOut) { truncated = true; files.push(entry); continue; }
    if (diff.exitCode !== 0) { files.push(entry); continue; }
    entry.addedLines = parseAddedLines(diff.stdout);
    entry.patchScanned = true;
    if (diff.truncated) truncated = true;
    files.push(entry);
  }
  return buildReviewReport({ base: pr.base, head: pr.head, branch: pr.branch, files, truncated });
}

async function gitReview(input: Record<string, unknown>, context: ToolContext): Promise<unknown> {
  inputKeys(input, ['base']);
  const base = input.base === undefined ? undefined : textArg(input, 'base');
  return await collectReviewReport(context, { base });
}

// 结构化 Git 工具：状态、diff 与 PR 描述只读，提交与分支操作按命令工具进入审批。
export const gitTools: ToolDefinition[] = [
  {
    name: 'git_status', kind: 'read',
    description: '查看当前 Git 仓库状态：当前分支、上游同步情况与工作区改动。status 为 porcelain v1 的两字符 XY 代码（如 ?? 未跟踪、 M 已修改、M  已暂存、R  重命名），重命名会附带 originalPath。只读，不修改仓库。',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    execute: gitStatus,
  },
  {
    name: 'git_diff', kind: 'read',
    description: '查看统一 diff 文本（相对工作区根目录的路径可用 path 限定，staged 为 true 时只看已暂存内容）。只读；关闭颜色、外部 diff 与 textconv，超过 24k 字符会截断并标记 truncated。',
    parameters: { type: 'object', properties: { path: str, staged: { type: 'boolean' } }, required: [], additionalProperties: false },
    execute: gitDiff,
  },
  {
    name: 'git_commit', kind: 'command',
    description: '暂存并提交变更，需要命令授权。省略 files 时执行 git add -A 并提交全部工作区改动；提供 files 时只暂存并提交列出的工作区路径，其余改动保持未提交。提交信息必填且不超过 4000 字符。',
    parameters: {
      type: 'object',
      properties: {
        message: str,
        files: { type: 'array', items: str },
        timeout_ms: { type: 'integer', minimum: 1, maximum: 120000 },
      },
      required: ['message'], additionalProperties: false,
    },
    execute: gitCommit,
  },
  {
    name: 'git_branch', kind: 'command',
    description: '创建（create，不切换；可用 start_point 指定起点）、切换（switch）或安全删除已合并分支（delete，等价 git branch -d），需要命令授权。分支名与 start_point 拒绝以 - 开头或不符合 git 引用格式的输入。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'switch', 'delete'] },
        name: str,
        start_point: str,
        timeout_ms: { type: 'integer', minimum: 1, maximum: 120000 },
      },
      required: ['action', 'name'], additionalProperties: false,
    },
    execute: gitBranch,
  },
  {
    name: 'git_pr', kind: 'read',
    description: '基于当前分支相对基线的提交记录与 diff 统计生成 PR 描述初稿（建议标题、摘要、变更列表、改动文件、测试说明）。base 省略时自动识别 origin 默认分支或 main/master；只读，不读取 diff 正文，不包含工作区未提交改动。',
    parameters: { type: 'object', properties: { base: str }, required: [], additionalProperties: false },
    execute: gitPr,
  },
  {
    name: 'git_review', kind: 'read',
    description: '基于当前分支相对基线的已提交变更生成代码评审报告：按路径、改动行数与新增行启发式规则给出高/中/低风险发现、文件分级、检查项与测试建议。base 省略时自动识别 origin 默认分支或 main/master；只读，不执行命令，结论需人工确认。',
    parameters: { type: 'object', properties: { base: str }, required: [], additionalProperties: false },
    execute: gitReview,
  },
];
