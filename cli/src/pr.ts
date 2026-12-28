export interface PrCommit {
  hash: string;
  subject: string;
}

export interface PrFileChange {
  path: string;
  additions: number | null;
  deletions: number | null;
}

export interface PrInput {
  base: string;
  head: string;
  branch: string | null;
  commits: PrCommit[];
  files: PrFileChange[];
  truncated: boolean;
}

export interface PrDescription extends PrInput {
  empty: boolean;
  additions: number;
  deletions: number;
  title: string;
  summary: string;
  warnings: string[];
  markdown: string;
}

export const PR_MAX_COMMITS = 30;
export const PR_MAX_FILES = 40;

// 拒绝以 - 开头的选项注入与不合法引用格式；spawn 本身不经过 shell，这里再做一层显式校验。
export function refValueError(value: string, field: string): string | null {
  if (!value || value.length > 200) return `${field} 长度必须为 1 到 200`;
  if (value.startsWith('-')) return `${field} 不能以 - 开头`;
  if (!/^[A-Za-z0-9._/~^@{}-]+$/.test(value)) return `${field} 只能包含引用名允许的字符`;
  if (value.includes('..') || value.includes('@{') || value === '@') return `${field} 不符合 git 引用格式`;
  return null;
}

// 去除终端控制字符，避免提交说明或文件路径中的特殊控制符影响输出。
export function sanitizeLine(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\r/g, '').replace(/\t/g, ' ').trim();
}

export function parseCommitLines(raw: string): PrCommit[] {
  const commits: PrCommit[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const tab = trimmed.indexOf('\t');
    if (tab === -1) continue;
    const hash = sanitizeLine(trimmed.slice(0, tab));
    if (!hash) continue;
    commits.push({ hash, subject: sanitizeLine(trimmed.slice(tab + 1)) || '（无提交说明）' });
  }
  return commits;
}

// 解析 `git diff --numstat`：二进制文件的新增/删除行数为 `-`。
export function parseNumstat(raw: string): PrFileChange[] {
  const files: PrFileChange[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const filePath = sanitizeLine(parts.slice(2).join('\t'));
    if (!filePath) continue;
    const additions = /^\d+$/.test(parts[0]!) ? Number(parts[0]) : null;
    const deletions = /^\d+$/.test(parts[1]!) ? Number(parts[1]) : null;
    files.push({ path: filePath, additions, deletions });
  }
  return files;
}

function deriveTitle(branch: string | null, commits: PrCommit[]): string {
  if (!commits.length) return '无提交差异';
  if (commits.length === 1) return commits[0]!.subject;
  const branchTitle = branch ? sanitizeLine(branch.replace(/[/_-]+/g, ' ')) : '';
  if (branchTitle && branch !== 'HEAD') return branchTitle;
  return `${commits[0]!.subject} 等 ${commits.length} 个提交`;
}

function formatFileLine(file: PrFileChange): string {
  const path = file.path.replaceAll('`', "'");
  if (file.additions === null || file.deletions === null) return `- \`${path}\`（二进制）`;
  return `- \`${path}\`（+${file.additions} / -${file.deletions}）`;
}

export function buildPrDescription(input: PrInput): PrDescription {
  const commits = input.commits;
  const files = input.files;
  const additions = files.reduce((total, file) => total + (file.additions ?? 0), 0);
  const deletions = files.reduce((total, file) => total + (file.deletions ?? 0), 0);
  const empty = commits.length === 0 && files.length === 0;
  const title = deriveTitle(input.branch, commits);
  const summary = empty
    ? `当前分支（${input.head}）相对基线 \`${input.base}\` 没有提交差异。`
    : `${input.head} 相对 \`${input.base}\` 共 ${commits.length} 个提交、${files.length} 个文件改动，合计 +${additions} / -${deletions}。`;
  const warnings: string[] = [];
  if (input.truncated) warnings.push('git 输出被截断，提交或文件列表可能不完整，请缩小基线范围或查看 git log。');
  if (commits.length > PR_MAX_COMMITS) warnings.push(`提交数超过 ${PR_MAX_COMMITS}，变更列表仅展示最新 ${PR_MAX_COMMITS} 条。`);
  if (files.length > PR_MAX_FILES) warnings.push(`改动文件超过 ${PR_MAX_FILES} 个，仅展示前 ${PR_MAX_FILES} 个。`);

  const commitLines = commits.length
    ? commits.slice(0, PR_MAX_COMMITS).map(commit => `- \`${commit.hash}\` ${commit.subject}`).join('\n')
      + (commits.length > PR_MAX_COMMITS ? `\n- 其余 ${commits.length - PR_MAX_COMMITS} 个提交已省略，请查看完整 git log。` : '')
    : '- 当前基线范围内没有提交。';
  const fileLines = files.length
    ? files.slice(0, PR_MAX_FILES).map(formatFileLine).join('\n')
      + (files.length > PR_MAX_FILES ? `\n- 其余 ${files.length - PR_MAX_FILES} 个文件已省略，请查看完整 diff 统计。` : '')
    : '- 当前基线范围内没有文件改动。';

  const markdown = [
    '## 建议标题',
    '',
    title,
    '',
    '## 摘要',
    '',
    summary,
    '',
    '## 变更列表',
    '',
    commitLines,
    '',
    '## 改动文件',
    '',
    fileLines,
    '',
    '## 测试说明',
    '',
    '- 本描述为静态生成，未运行任何测试；请在提交 PR 前补充实际执行的命令与结果。',
    `- 统计范围：\`${input.base}...HEAD\`（${input.head}），仅包含已提交改动，未包含工作区未提交内容。`,
    ...warnings.map(warning => `- 注意：${warning}`),
    '',
  ].join('\n');

  return { ...input, empty, additions, deletions, title, summary, warnings, markdown };
}
