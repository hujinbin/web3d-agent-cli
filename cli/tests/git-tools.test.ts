import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { afterEach, test } from 'node:test';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTools } from '../src/tools/index.js';
import { parseStatusOutput } from '../src/tools/git.js';
import { buildPrDescription, parseCommitLines, parseNumstat } from '../src/pr.js';
import { buildReviewReport, isTestPath, parseAddedLines } from '../src/review.js';
import { applyPolicy, policyError } from '../../agent-service/src/policy.js';
import type { ToolContext } from '../src/types.js';

const execFileAsync = promisify(execFile);
const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))); });

// 测试仓库固定关闭签名，避免受本机 git 全局配置影响。
async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'user.name=tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd });
  return stdout.trim();
}

async function setup(options: { repo?: boolean } = {}): Promise<ToolContext> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'web3d-git-'));
  temporary.push(cwd);
  if (options.repo !== false) {
    await git(cwd, 'init', '-q', '-b', 'main');
    await git(cwd, 'config', 'user.name', 'tester');
    await git(cwd, 'config', 'user.email', 'tester@example.invalid');
    await git(cwd, 'config', 'commit.gpgsign', 'false');
    await git(cwd, 'config', 'core.autocrlf', 'false');
  }
  return { cwd, signal: new AbortController().signal, readState: new Map() };
}

async function call(name: string, input: Record<string, unknown>, context: ToolContext): Promise<any> {
  const tool = createTools().find(candidate => candidate.name === name);
  assert.ok(tool);
  return tool.execute(input, context);
}

test('status 解析覆盖上游跟踪、detached、无提交分支与重命名', () => {
  const tracked = parseStatusOutput('## main...origin/main [ahead 2, behind 1]\0 M a.txt\0?? dir/file b.txt\0R  new name.txt\0old name.txt\0');
  assert.equal(tracked.branch, 'main');
  assert.equal(tracked.upstream, 'origin/main');
  assert.equal(tracked.ahead, 2);
  assert.equal(tracked.behind, 1);
  assert.equal(tracked.detached, false);
  assert.deepEqual(tracked.changes, [
    { status: ' M', path: 'a.txt' },
    { status: '??', path: 'dir/file b.txt' },
    { status: 'R ', path: 'new name.txt', originalPath: 'old name.txt' },
  ]);

  const onlyBranch = parseStatusOutput('## topic...origin/topic [gone]\0');
  assert.equal(onlyBranch.branch, 'topic');
  assert.equal(onlyBranch.upstream, 'origin/topic');
  assert.equal(onlyBranch.upstreamGone, true);
  assert.equal(onlyBranch.ahead, 0);
  assert.deepEqual(onlyBranch.changes, []);

  const detached = parseStatusOutput('## HEAD (no branch)\0 M a.txt\0');
  assert.equal(detached.branch, null);
  assert.equal(detached.detached, true);
  assert.equal(detached.changes.length, 1);

  const unborn = parseStatusOutput('## No commits yet on main\0A  first.txt\0');
  assert.equal(unborn.branch, 'main');
  assert.equal(unborn.upstream, undefined);
  assert.deepEqual(unborn.changes, [{ status: 'A ', path: 'first.txt' }]);
});

test('非 Git 目录下只读工具返回 git 诊断错误', async () => {
  const context = await setup({ repo: false });
  await assert.rejects(call('git_status', {}, context), /git status 失败/);
  await assert.rejects(call('git_diff', {}, context), /git diff 失败/);
});

test('git_status 与 git_diff 反映工作区和暂存区差异，并限制路径', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'one\n');
  await git(context.cwd, 'add', 'a.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');

  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'two\n');
  await fs.writeFile(path.join(context.cwd, 'new.txt'), 'fresh\n');
  const status = await call('git_status', {}, context);
  assert.equal(status.branch, 'main');
  assert.equal(status.clean, false);
  assert.deepEqual(status.changes, [
    { status: ' M', path: 'a.txt' },
    { status: '??', path: 'new.txt' },
  ]);

  const unstaged = await call('git_diff', { path: 'a.txt' }, context);
  assert.equal(unstaged.path, 'a.txt');
  assert.equal(unstaged.staged, false);
  assert.match(unstaged.patch, /-one/);
  assert.match(unstaged.patch, /\+two/);
  assert.equal(unstaged.truncated, false);

  await git(context.cwd, 'add', 'a.txt');
  const staged = await call('git_diff', { path: 'a.txt', staged: true }, context);
  assert.equal(staged.staged, true);
  assert.match(staged.patch, /\+two/);
  const afterStage = await call('git_diff', { path: 'a.txt' }, context);
  assert.equal(afterStage.patch.trim(), '');

  // 重命名条目在 porcelain -z 中附带原始路径。
  await git(context.cwd, 'commit', '-q', '-m', 'two');
  await git(context.cwd, 'mv', 'a.txt', 'moved name.txt');
  const renamed = await call('git_status', {}, context);
  const rename = renamed.changes.find((item: { status: string }) => item.status === 'R ');
  assert.deepEqual(rename, { status: 'R ', path: 'moved name.txt', originalPath: 'a.txt' });

  await assert.rejects(call('git_diff', { path: '../outside.txt' }, context), /路径/);
  await assert.rejects(call('git_diff', { path: '.git/config' }, context), /禁止访问/);
  await assert.rejects(call('git_diff', { staged: 'yes' }, context), /staged 必须为布尔值/);
  await assert.rejects(call('git_status', { path: '.' }, context), /未知参数/);
});

test('git_commit 支持只提交指定文件、提交全部与删除路径', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'a1\n');
  await fs.writeFile(path.join(context.cwd, 'b.txt'), 'b1\n');
  await git(context.cwd, 'add', 'a.txt', 'b.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');

  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'a2\n');
  await fs.writeFile(path.join(context.cwd, 'b.txt'), 'b2\n');
  await fs.writeFile(path.join(context.cwd, 'c.txt'), 'c1\n');

  const partial = await call('git_commit', { message: 'only a', files: ['a.txt'] }, context);
  assert.equal(partial.committed, true);
  assert.equal(partial.stage, 'commit');
  assert.equal(partial.isError, false);
  assert.match(partial.commit, /^[0-9a-f]{7,}$/);
  assert.deepEqual(partial.paths, ['a.txt']);
  assert.equal(await git(context.cwd, 'log', '-1', '--pretty=%s'), 'only a');
  assert.equal(await git(context.cwd, 'show', '-1', '--pretty=format:', '--name-only'), 'a.txt');

  // 未列出的改动保持原样。
  const afterPartial = await call('git_status', {}, context);
  assert.deepEqual(afterPartial.changes, [
    { status: ' M', path: 'b.txt' },
    { status: '??', path: 'c.txt' },
  ]);

  const rest = await call('git_commit', { message: 'rest of changes' }, context);
  assert.equal(rest.committed, true);
  assert.equal(rest.paths, 'all');
  assert.equal(await git(context.cwd, 'log', '-1', '--pretty=%s'), 'rest of changes');
  assert.equal((await call('git_status', {}, context)).clean, true);

  // 通过 files 提交删除路径。
  await fs.rm(path.join(context.cwd, 'b.txt'));
  const removed = await call('git_commit', { message: 'drop b', files: ['b.txt'] }, context);
  assert.equal(removed.committed, true, removed.output);
  assert.equal(removed.isError, false);
  assert.equal(await git(context.cwd, 'ls-files'), 'a.txt\nc.txt');
  assert.match(await git(context.cwd, 'show', '-1', '--pretty=format:', '--name-status'), /^D\s+b\.txt$/m);
});

test('git_commit 无改动时返回结构化失败，拒绝非法输入与越界路径', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'a1\n');
  await git(context.cwd, 'add', 'a.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');

  const nothing = await call('git_commit', { message: 'no changes' }, context);
  assert.equal(nothing.committed, false);
  assert.equal(nothing.stage, 'commit');
  assert.equal(nothing.isError, true);
  assert.equal(nothing.exitCode, 1);

  await assert.rejects(call('git_commit', { message: '   ' }, context), /message 不能为空/);
  await assert.rejects(call('git_commit', { message: 'x'.repeat(4001) }, context), /4000/);
  await assert.rejects(call('git_commit', { message: 'x', files: [] }, context), /files 不能为空数组/);
  await assert.rejects(call('git_commit', { message: 'x', files: 'a.txt' }, context), /files 必须为字符串数组/);
  await assert.rejects(call('git_commit', { message: 'x', files: ['  '] }, context), /非空字符串/);
  await assert.rejects(call('git_commit', { message: 'x', files: ['../outside.txt'] }, context), /路径/);
  await assert.rejects(call('git_commit', { message: 'x', files: ['.git/config'] }, context), /禁止访问/);
  await assert.rejects(call('git_commit', { message: 'x', files: ['.env'] }, context), /禁止访问/);
  await assert.rejects(call('git_commit', { message: 'x', timeout_ms: 0 }, context), /timeout_ms/);
  await assert.rejects(call('git_commit', { message: 'x', extra: true }, context), /未知参数/);
  assert.equal((await call('git_status', {}, context)).clean, true);
});

test('git_branch 创建、切换与删除分支，并拒绝非法引用名', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'a1\n');
  await git(context.cwd, 'add', 'a.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');

  const created = await call('git_branch', { action: 'create', name: 'feature/demo' }, context);
  assert.equal(created.ok, true);
  assert.equal(created.isError, false);
  assert.equal(created.action, 'create');
  assert.equal(created.name, 'feature/demo');
  assert.equal(await git(context.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');

  const withStart = await call('git_branch', { action: 'create', name: 'release/one', start_point: 'main' }, context);
  assert.equal(withStart.ok, true);
  const duplicate = await call('git_branch', { action: 'create', name: 'feature/demo' }, context);
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.isError, true);

  const switched = await call('git_branch', { action: 'switch', name: 'feature/demo' }, context);
  assert.equal(switched.ok, true);
  assert.equal(await git(context.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/demo');

  const deleteCurrent = await call('git_branch', { action: 'delete', name: 'feature/demo' }, context);
  assert.equal(deleteCurrent.ok, false);
  assert.equal(deleteCurrent.isError, true);

  await call('git_branch', { action: 'switch', name: 'main' }, context);
  const deleted = await call('git_branch', { action: 'delete', name: 'release/one' }, context);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.isError, false);
  assert.equal(await git(context.cwd, 'branch', '--list', 'release/one'), '');

  // 未合并且不在当前分支的更早提交不能被 -d 删除。
  await call('git_branch', { action: 'create', name: 'feature/unmerged' }, context);
  await call('git_branch', { action: 'switch', name: 'feature/unmerged' }, context);
  await fs.writeFile(path.join(context.cwd, 'b.txt'), 'b1\n');
  await git(context.cwd, 'add', 'b.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'branch work');
  await call('git_branch', { action: 'switch', name: 'main' }, context);
  const unmerged = await call('git_branch', { action: 'delete', name: 'feature/unmerged' }, context);
  assert.equal(unmerged.ok, false);
  assert.equal(unmerged.isError, true);

  const missing = await call('git_branch', { action: 'delete', name: 'no-such-branch' }, context);
  assert.equal(missing.ok, false);
  assert.equal(missing.isError, true);

  await assert.rejects(call('git_branch', { action: 'force', name: 'x' }, context), /action 必须/);
  await assert.rejects(call('git_branch', { action: 'switch', name: 'main', start_point: 'HEAD' }, context), /不接受 start_point/);
  await assert.rejects(call('git_branch', { action: 'delete', name: 'main', start_point: 'HEAD' }, context), /不接受 start_point/);
  for (const name of ['-D', 'bad name', 'a..b', 'a//b', 'feature/.hidden', 'x.lock', '@', 'trailing/', 'a@{b', '']) {
    await assert.rejects(call('git_branch', { action: 'create', name }, context), /name|分支名/, `应拒绝分支名 ${JSON.stringify(name)}`);
  }
  await assert.rejects(call('git_branch', { action: 'create', name: 'ok', start_point: '-x' }, context), /start_point/);
  await assert.rejects(call('git_branch', { action: 'create', name: 'ok', start_point: 'a..b' }, context), /start_point/);
  await assert.rejects(call('git_branch', { action: 'create', name: 'ok', start_point: '@{1}' }, context), /start_point/);
});

test('PR 解析与描述模板覆盖提交、二进制文件、截断提示与空差异', () => {
  const commits = parseCommitLines('abc1234\tfeat: 新增场景\n\t坏行\ndef5678\tfix: 修复\n');
  assert.deepEqual(commits, [
    { hash: 'abc1234', subject: 'feat: 新增场景' },
    { hash: 'def5678', subject: 'fix: 修复' },
  ]);
  const files = parseNumstat('3\t1\ta.ts\n-\t-\tassets/logo.png\n');
  assert.deepEqual(files, [
    { path: 'a.ts', additions: 3, deletions: 1 },
    { path: 'assets/logo.png', additions: null, deletions: null },
  ]);

  const single = buildPrDescription({
    base: 'main', head: 'feature/demo', branch: 'feature/demo',
    commits: [{ hash: 'abc1234', subject: 'feat: 新增场景' }], files, truncated: false,
  });
  assert.equal(single.title, 'feat: 新增场景');
  assert.equal(single.additions, 3);
  assert.equal(single.deletions, 1);
  assert.equal(single.empty, false);
  assert.match(single.markdown, /## 建议标题\n\nfeat: 新增场景/);
  assert.match(single.markdown, /`assets\/logo\.png`（二进制）/);
  assert.match(single.markdown, /未运行任何测试/);
  assert.deepEqual(single.warnings, []);

  const large = buildPrDescription({
    base: 'main', head: 'feature/git-panel', branch: 'feature/git-panel',
    commits: Array.from({ length: 31 }, (_, index) => ({ hash: `h${index}`, subject: `提交 ${index}` })),
    files: Array.from({ length: 41 }, (_, index) => ({ path: `f${index}.ts`, additions: 1, deletions: 0 })),
    truncated: true,
  });
  assert.equal(large.title, 'feature git panel');
  assert.ok(large.warnings.some(warning => /git 输出被截断/.test(warning)));
  assert.ok(large.warnings.some(warning => /仅展示最新 30/.test(warning)));
  assert.ok(large.warnings.some(warning => /仅展示前 40/.test(warning)));
  assert.match(large.markdown, /其余 1 个提交已省略/);
  assert.match(large.markdown, /其余 1 个文件已省略/);

  const empty = buildPrDescription({ base: 'main', head: 'main', branch: 'main', commits: [], files: [], truncated: false });
  assert.equal(empty.empty, true);
  assert.equal(empty.title, '无提交差异');
  assert.match(empty.summary, /没有提交差异/);
});

test('git_pr 基于当前分支相对基线生成描述，忽略未提交改动并校验基线', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'one\n');
  await git(context.cwd, 'add', 'a.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');
  await git(context.cwd, 'switch', '-q', '-c', 'feature/demo');
  await fs.writeFile(path.join(context.cwd, 'a.txt'), 'one\ntwo\n');
  await git(context.cwd, 'add', 'a.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'feat: 扩展 a');
  await fs.writeFile(path.join(context.cwd, 'test.txt'), 'test\n');
  await git(context.cwd, 'add', 'test.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'test: 补充用例');
  // 工作区未提交内容不进入 PR 描述。
  await fs.writeFile(path.join(context.cwd, 'draft.txt'), 'draft\n');

  const report = await call('git_pr', {}, context);
  assert.equal(report.base, 'main');
  assert.equal(report.head, 'feature/demo');
  assert.equal(report.branch, 'feature/demo');
  assert.equal(report.empty, false);
  assert.equal(report.truncated, false);
  assert.deepEqual(report.commits.map((commit: { subject: string }) => commit.subject), ['test: 补充用例', 'feat: 扩展 a']);
  assert.deepEqual(report.files, [
    { path: 'a.txt', additions: 1, deletions: 0 },
    { path: 'test.txt', additions: 1, deletions: 0 },
  ]);
  assert.equal(report.additions, 2);
  assert.equal(report.deletions, 0);
  assert.equal(report.title, 'feature demo');
  assert.match(report.markdown, /test: 补充用例/);
  assert.match(report.markdown, /`a\.txt`（\+1 \/ -0）/);
  assert.doesNotMatch(report.markdown, /draft\.txt/);

  const explicit = await call('git_pr', { base: 'main' }, context);
  assert.deepEqual(explicit.commits, report.commits);

  await assert.rejects(call('git_pr', { base: 'no-such-ref' }, context), /基线引用不存在/);
  await assert.rejects(call('git_pr', { base: '-x' }, context), /base 不能以 - 开头/);
  await assert.rejects(call('git_pr', { base: 'a..b' }, context), /不符合 git 引用格式/);
  await assert.rejects(call('git_pr', { extra: true }, context), /未知参数/);

  await git(context.cwd, 'switch', '-q', 'main');
  const noDiff = await call('git_pr', { base: 'main' }, context);
  assert.equal(noDiff.empty, true);
  assert.deepEqual(noDiff.commits, []);
  assert.deepEqual(noDiff.files, []);
  assert.match(noDiff.markdown, /没有提交差异/);
});

test('git_pr 支持自定义基线并处理 detached HEAD', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'web3d-git-trunk-'));
  temporary.push(cwd);
  await git(cwd, 'init', '-q', '-b', 'trunk');
  await git(cwd, 'config', 'user.name', 'tester');
  await git(cwd, 'config', 'user.email', 'tester@example.invalid');
  await git(cwd, 'config', 'commit.gpgsign', 'false');
  const context: ToolContext = { cwd, signal: new AbortController().signal, readState: new Map() };
  await fs.writeFile(path.join(cwd, 'a.txt'), 'one\n');
  await git(cwd, 'add', 'a.txt');
  await git(cwd, 'commit', '-q', '-m', 'init');

  await assert.rejects(call('git_pr', {}, context), /无法确定默认基线分支/);
  const baseTrunk = await call('git_pr', { base: 'trunk' }, context);
  assert.equal(baseTrunk.empty, true);
  assert.equal(baseTrunk.base, 'trunk');

  await git(cwd, 'checkout', '-q', '--detach');
  await fs.writeFile(path.join(cwd, 'b.txt'), 'b\n');
  await git(cwd, 'add', 'b.txt');
  await git(cwd, 'commit', '-q', '-m', 'chore: 分离提交');
  const detached = await call('git_pr', { base: 'trunk' }, context);
  assert.equal(detached.branch, null);
  assert.match(detached.head, /^[0-9a-f]{7,}$/);
  assert.equal(detached.title, 'chore: 分离提交');
  assert.equal(detached.files.length, 1);
});

test('评审报告解析新增行并按路径与规则分级', () => {
  const patch = [
    'diff --git a/src/app.ts b/src/app.ts',
    'index 1111111..2222222 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -10,0 +11,3 @@',
    '+const x = eval(input);',
    '+// TODO 清理',
    '+console.log(x);',
    '@@ -20 +23 @@',
    '+password: "actual-secret-value"',
  ].join('\n');
  const added = parseAddedLines(patch);
  assert.deepEqual(added, [
    { line: 11, text: 'const x = eval(input);' },
    { line: 12, text: '// TODO 清理' },
    { line: 13, text: 'console.log(x);' },
    { line: 23, text: 'password: "actual-secret-value"' },
  ]);
  assert.ok(isTestPath('tests/foo.test.ts'));
  assert.ok(isTestPath('src/__tests__/a.ts'));
  assert.equal(isTestPath('src/app.ts'), false);

  const report = buildReviewReport({
    base: 'main', head: 'feature/review', branch: 'feature/review', truncated: false,
    files: [
      { path: '.env', additions: 1, deletions: 0, patchScanned: true, addedLines: [] },
      { path: 'src/app.ts', additions: 4, deletions: 0, patchScanned: true, addedLines: added },
      { path: '.github/workflows/ci.yml', additions: 1, deletions: 0, patchScanned: true, addedLines: [] },
      { path: 'pnpm-lock.yaml', additions: 5, deletions: 5, patchScanned: true, addedLines: [] },
    ],
  });
  assert.equal(report.empty, false);
  assert.equal(report.level, 'high');
  const rules = report.findings.map(finding => finding.rule);
  for (const rule of ['sensitive-file', 'dynamic-code', 'hardcoded-secret', 'todo-marker', 'infra-change', 'lockfile-change', 'missing-tests']) {
    assert.ok(rules.includes(rule), `缺少规则 ${rule}`);
  }
  const secret = report.findings.find(finding => finding.rule === 'hardcoded-secret');
  assert.equal(secret?.level, 'high');
  assert.equal(secret?.line, 23);
  assert.equal(report.files.find(file => file.path === '.env')?.level, 'high');
  assert.equal(report.files.find(file => file.path === 'pnpm-lock.yaml')?.level, 'low');
  assert.match(report.markdown, /## 代码评审报告/);
  assert.match(report.markdown, /整体风险：高/);
  assert.match(report.markdown, /规则 `dynamic-code`/);
  assert.match(report.markdown, /未执行任何命令/);
  assert.match(report.markdown, /### 检查项/);
});

test('评审报告处理二进制、未扫描文件、发现上限、截断与空变更', () => {
  const partial = buildReviewReport({
    base: 'main', head: 'feature/demo', branch: 'feature/demo', truncated: true,
    files: [
      { path: 'assets/logo.png', additions: null, deletions: null, patchScanned: false },
      { path: 'src/plain.ts', additions: 10, deletions: 0, patchScanned: false },
    ],
  });
  assert.equal(partial.unscannedFiles, 1);
  assert.ok(partial.findings.some(finding => finding.rule === 'missing-tests'));
  assert.match(partial.markdown, /未读取 diff 内容/);
  assert.match(partial.markdown, /git 输出被截断/);
  assert.match(partial.markdown, /`assets\/logo\.png`（二进制/);

  const capped = buildReviewReport({
    base: 'main', head: 'feature/demo', branch: 'feature/demo', truncated: false,
    files: [{
      path: 'src/a.ts', additions: 10, deletions: 0, patchScanned: true,
      addedLines: Array.from({ length: 10 }, (_, index) => ({ line: index + 1, text: 'debugger;' })),
    }],
  });
  assert.equal(capped.findings.filter(finding => finding.rule === 'debugger').length, 2);
  assert.equal(capped.omittedFindings, 8);
  assert.match(capped.markdown, /已省略/);

  const empty = buildReviewReport({ base: 'main', head: 'main', branch: 'main', truncated: false, files: [] });
  assert.equal(empty.empty, true);
  assert.equal(empty.level, null);
  assert.deepEqual(empty.findings, []);
  assert.match(empty.markdown, /没有已提交文件变更/);
});

test('git_review 基于分支变更生成风险分级报告并校验基线', async () => {
  const context = await setup();
  await fs.writeFile(path.join(context.cwd, 'base.txt'), 'base\n');
  await git(context.cwd, 'add', 'base.txt');
  await git(context.cwd, 'commit', '-q', '-m', 'init');
  await git(context.cwd, 'switch', '-q', '-c', 'feature/review');
  await fs.mkdir(path.join(context.cwd, 'src'), { recursive: true });
  await fs.writeFile(path.join(context.cwd, 'src', 'runner.ts'), 'export function run(input: string) {\n  return eval(input);\n}\n');
  await git(context.cwd, 'add', 'src/runner.ts');
  await git(context.cwd, 'commit', '-q', '-m', 'feat: 新增执行器');

  const report = await call('git_review', {}, context);
  assert.equal(report.base, 'main');
  assert.equal(report.head, 'feature/review');
  assert.equal(report.empty, false);
  assert.equal(report.level, 'high');
  const evalFinding = report.findings.find((finding: { rule: string }) => finding.rule === 'dynamic-code');
  assert.equal(evalFinding.level, 'high');
  assert.equal(evalFinding.line, 2);
  assert.equal(evalFinding.evidence, 'return eval(input);');
  assert.ok(report.findings.some((finding: { rule: string }) => finding.rule === 'missing-tests'));
  assert.equal(report.files[0].path, 'src/runner.ts');
  assert.equal(report.files[0].patchScanned, true);
  assert.equal(report.unscannedFiles, 0);
  assert.match(report.markdown, /## 代码评审报告/);
  assert.match(report.markdown, /整体风险：高/);
  assert.match(report.markdown, /规则 `dynamic-code`/);
  assert.match(report.markdown, /不代表测试结果/);

  await assert.rejects(call('git_review', { base: 'missing-base' }, context), /基线引用不存在/);
  await assert.rejects(call('git_review', { base: '-x' }, context), /base 不能以 - 开头/);
  await assert.rejects(call('git_review', { extra: true }, context), /未知参数/);

  await git(context.cwd, 'switch', '-q', 'main');
  const noDiff = await call('git_review', { base: 'main' }, context);
  assert.equal(noDiff.empty, true);
  assert.match(noDiff.markdown, /无需评审/);
});

test('桌面服务策略放行 Git 工具，仍拦截受保护路径与未知工具', async () => {
  assert.equal(policyError('git_status', {}), null);
  assert.equal(policyError('git_diff', { path: 'src/scene.ts' }), null);
  assert.equal(policyError('git_commit', { message: 'demo', files: ['src/scene.ts'] }), null);
  assert.equal(policyError('git_branch', { action: 'create', name: 'feature/demo' }), null);
  assert.equal(policyError('git_pr', { base: 'main' }), null);
  assert.equal(policyError('git_review', { base: 'main' }), null);
  assert.equal(policyError('repo_map', {}), null);
  assert.equal(policyError('git_commit', { message: 'demo', files: ['.ssh/id_rsa'] }), '路径指向受保护目录，已拦截');
  assert.match(policyError('unknown_tool', {}) ?? '', /白名单/);

  const tools = applyPolicy(createTools());
  const commit = tools.find(tool => tool.name === 'git_commit');
  assert.ok(commit);
  const context: ToolContext = { cwd: process.cwd(), signal: new AbortController().signal, readState: new Map() };
  await assert.rejects(commit.execute({ message: 'demo', files: ['C:\\Users\\demo\\.aws\\credentials'] }, context), /受保护目录/);
});
