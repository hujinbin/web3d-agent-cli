import { sanitizeLine } from './pr.js';

export type RiskLevel = 'high' | 'medium' | 'low';

export const RISK_LABEL: Record<RiskLevel, string> = { high: '高', medium: '中', low: '低' };
const LEVEL_ORDER: Record<RiskLevel, number> = { high: 3, medium: 2, low: 1 };

export const REVIEW_MAX_PATCH_FILES = 25;
export const REVIEW_MAX_ADDED_LINES = 400;
export const REVIEW_MAX_FINDINGS_PER_FILE = 6;
export const REVIEW_MAX_FINDINGS_PER_RULE = 2;
const MAX_EVIDENCE_CHARS = 160;

export interface ReviewAddedLine {
  line: number;
  text: string;
}

export interface ReviewFileInput {
  path: string;
  additions: number | null;
  deletions: number | null;
  addedLines?: ReviewAddedLine[];
  patchScanned?: boolean;
}

export interface ReviewInput {
  base: string;
  head: string;
  branch: string | null;
  files: ReviewFileInput[];
  truncated: boolean;
}

export interface ReviewFinding {
  rule: string;
  level: RiskLevel;
  path: string | null;
  line?: number;
  message: string;
  evidence?: string;
}

export interface ReviewFileSummary {
  path: string;
  additions: number | null;
  deletions: number | null;
  level: RiskLevel | null;
  findings: number;
  patchScanned: boolean;
}

export interface ReviewReport {
  base: string;
  head: string;
  branch: string | null;
  empty: boolean;
  truncated: boolean;
  level: RiskLevel | null;
  additions: number;
  deletions: number;
  files: ReviewFileSummary[];
  findings: ReviewFinding[];
  omittedFindings: number;
  unscannedFiles: number;
  checks: string[];
  testSuggestions: string[];
  markdown: string;
}

export function isTestPath(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/');
  return /(^|\/)(?:__tests__|tests?|spec)\//i.test(normalized) || /\.(?:test|spec)\.[^/]+$/i.test(normalized);
}

const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|id_rsa|id_ed25519|credentials|\.npmrc|\.pypirc)(?:\/|$)|\.(?:pem|key|p12|pfx|jks)$/i;
const SECRET_FILE_ALLOWED = /(?:^|\/)\.env\.(?:example|sample|template)$/i;
const MIGRATION_FILE = /(?:^|\/)(?:migrations?|sql)\/|\.sql$/i;
const INFRA_FILE = /(?:^|\/)\.github\/workflows\/|^(?:Dockerfile|docker-compose[^/]*|Makefile)$|\.(?:sh|ps1|bat|cmd)$/i;
const LOCK_FILE = /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|Pipfile\.lock)$/i;
const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|java|go|rs|vue|svelte|php|rb|kt|swift|c|cc|cpp|h|hpp|cs)$/i;

interface LineRule {
  rule: string;
  level: RiskLevel;
  pattern: RegExp;
  message: string;
  skipTests?: boolean;
  testsOnly?: boolean;
  exclude?: RegExp;
}

const LINE_RULES: readonly LineRule[] = [
  {
    rule: 'hardcoded-secret', level: 'high',
    pattern: /(?:api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key)\s*[:=]\s*['"`][^'"`]{8,}['"`]/i,
    exclude: /example|placeholder|dummy|fake|test|changeme|your[_-]|xxx|sample/i,
    skipTests: true,
    message: '新增疑似硬编码凭据，请改为环境变量或密钥服务，并确认密钥未入库',
  },
  { rule: 'dynamic-code', level: 'high', pattern: /\b(?:eval|new\s+Function)\s*\(/, message: '新增动态代码执行，请确认输入不可被外部控制' },
  { rule: 'html-injection', level: 'medium', pattern: /dangerouslySetInnerHTML|\.innerHTML\s*=|\.outerHTML\s*=|v-html|document\.write\s*\(/, message: '新增 HTML 注入点，请确认内容已转义或净化' },
  { rule: 'shell-true', level: 'medium', pattern: /\bshell\s*:\s*true\b/, message: '启用 shell 解释执行，请确认参数不含未校验输入' },
  { rule: 'sql-interpolation', level: 'medium', pattern: /\b(?:select|insert|update|delete)\b[^;\n]*\$\{/i, message: '疑似 SQL 模板拼接，请确认使用参数化查询' },
  { rule: 'test-focus', level: 'medium', testsOnly: true, pattern: /\.(?:skip|only)\s*\(|\bx(?:it|test|describe)\s*\(|@pytest\.mark\.(?:skip|xfail)/, message: '新增跳过或限定范围的测试，请确认不是遗留调试' },
  { rule: 'debugger', level: 'low', pattern: /\bdebugger\b/, message: '新增 debugger 语句，合并前请确认是否移除' },
  { rule: 'todo-marker', level: 'low', pattern: /\b(?:TODO|FIXME|HACK)\b/, message: '新增待办标记，请确认是否在合并前处理' },
];

// 解析 `git diff --unified=0` 输出，记录新增行的新文件行号，避免读取完整上下文。
export function parseAddedLines(patch: string): ReviewAddedLine[] {
  const added: ReviewAddedLine[] = [];
  let currentLine = 0;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('@@')) {
      const match = /\+(\d+)(?:,\d+)?\s+@@/.exec(raw);
      currentLine = match ? Number(match[1]) : 0;
      inHunk = Boolean(match);
      continue;
    }
    if (raw.startsWith('diff --git ')) { inHunk = false; continue; }
    if (!inHunk) continue;
    if (raw.startsWith('+')) {
      added.push({ line: currentLine, text: raw.slice(1).replace(/\r$/, '') });
      currentLine += 1;
      if (added.length >= REVIEW_MAX_ADDED_LINES) break;
    } else if (raw.startsWith('-') || raw.startsWith('\\')) {
      continue;
    } else {
      currentLine += 1;
    }
  }
  return added;
}

function stronger(current: RiskLevel | null, next: RiskLevel): RiskLevel {
  if (!current || LEVEL_ORDER[next] > LEVEL_ORDER[current]) return next;
  return current;
}

function pathFindings(file: ReviewFileInput): ReviewFinding[] {
  const normalized = file.path.replaceAll('\\', '/');
  const findings: ReviewFinding[] = [];
  if (SECRET_FILE.test(normalized) && !SECRET_FILE_ALLOWED.test(normalized)) {
    findings.push({ rule: 'sensitive-file', level: 'high', path: file.path, message: '变更包含凭据或密钥类文件，请确认不应入库并立即轮换密钥' });
  } else if (MIGRATION_FILE.test(normalized)) {
    findings.push({ rule: 'schema-change', level: 'medium', path: file.path, message: '数据库结构或迁移文件变更，请核对兼容性与回滚方案' });
  } else if (INFRA_FILE.test(normalized)) {
    findings.push({ rule: 'infra-change', level: 'medium', path: file.path, message: '构建或部署相关文件变更，请确认影响范围与回滚方式' });
  } else if (LOCK_FILE.test(normalized)) {
    findings.push({ rule: 'lockfile-change', level: 'low', path: file.path, message: '依赖锁文件变更，请确认依赖来源与版本差异符合预期' });
  }
  const additions = file.additions ?? 0;
  const deletions = file.deletions ?? 0;
  if (file.additions !== null && file.deletions !== null) {
    if (additions + deletions >= 400) {
      findings.push({ rule: 'large-change', level: 'medium', path: file.path, message: '单文件改动行数较多，请分块复核并确认没有无关改动' });
    }
    if (deletions >= 100 && deletions > additions * 2) {
      findings.push({ rule: 'large-deletion', level: 'medium', path: file.path, message: '删除行数明显多于新增，请确认是预期清理而非误删' });
    }
  }
  return findings;
}

function lineFindings(file: ReviewFileInput): { findings: ReviewFinding[]; omitted: number } {
  const findings: ReviewFinding[] = [];
  let omitted = 0;
  if (!file.addedLines?.length) return { findings, omitted };
  const isTest = isTestPath(file.path);
  const perRule = new Map<string, number>();
  for (const added of file.addedLines) {
    const text = added.text;
    for (const rule of LINE_RULES) {
      if (rule.testsOnly && !isTest) continue;
      if (rule.skipTests && isTest) continue;
      if (!rule.pattern.test(text)) continue;
      if (rule.exclude && rule.exclude.test(text)) continue;
      if (findings.length >= REVIEW_MAX_FINDINGS_PER_FILE || (perRule.get(rule.rule) ?? 0) >= REVIEW_MAX_FINDINGS_PER_RULE) {
        omitted += 1;
        continue;
      }
      perRule.set(rule.rule, (perRule.get(rule.rule) ?? 0) + 1);
      findings.push({
        rule: rule.rule, level: rule.level, path: file.path, line: added.line,
        message: rule.message, evidence: sanitizeLine(text).slice(0, MAX_EVIDENCE_CHARS),
      });
    }
  }
  return { findings, omitted };
}

function languageLabels(files: ReviewFileInput[]): string[] {
  const labels = new Set<string>();
  for (const file of files) {
    const extension = /\.([^./]+)$/.exec(file.path)?.[1]?.toLowerCase();
    if (!extension) continue;
    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte'].includes(extension)) labels.add('Node/前端');
    else if (extension === 'py') labels.add('Python');
    else if (extension === 'java') labels.add('Java');
    else if (extension === 'go') labels.add('Go');
    else if (extension === 'rs') labels.add('Rust');
  }
  return [...labels];
}

function formatEvidence(value: string): string {
  return value.replaceAll('`', "'");
}

export function buildReviewReport(input: ReviewInput): ReviewReport {
  const allFindings: ReviewFinding[] = [];
  let omittedFindings = 0;
  const summaryFiles: ReviewFileSummary[] = [];
  for (const file of input.files) {
    const findings = pathFindings(file);
    const scanned = lineFindings(file);
    findings.push(...scanned.findings);
    omittedFindings += scanned.omitted;
    let level: RiskLevel | null = null;
    for (const finding of findings) level = stronger(level, finding.level);
    allFindings.push(...findings);
    summaryFiles.push({
      path: file.path, additions: file.additions, deletions: file.deletions,
      level, findings: findings.length, patchScanned: file.patchScanned === true,
    });
  }

  const additions = input.files.reduce((total, file) => total + (file.additions ?? 0), 0);
  const deletions = input.files.reduce((total, file) => total + (file.deletions ?? 0), 0);
  const empty = input.files.length === 0;
  const unscannedFiles = input.files.filter(file => file.additions !== null && file.deletions !== null && file.patchScanned !== true).length;
  const changedCode = input.files.some(file => CODE_FILE.test(file.path));
  const changedTests = input.files.some(file => isTestPath(file.path));
  if (!empty && changedCode && !changedTests) {
    allFindings.push({
      rule: 'missing-tests', level: 'low', path: null,
      message: '变更包含代码文件但未检测到测试文件变更，请确认是否需要补充或说明未测原因',
    });
  }

  let level: RiskLevel | null = null;
  for (const finding of allFindings) level = stronger(level, finding.level);
  const highFindings = allFindings.filter(finding => finding.level === 'high').length;
  const languages = languageLabels(input.files);

  const checks = empty
    ? ['当前基线范围内没有已提交文件变更，无需评审。']
    : [
      '确认变更范围与任务目标一致，逐一人工核对高风险与中风险文件。',
      '确认没有凭据、密钥或受保护配置被提交，发现后请立即轮换。',
      '检查错误、取消与权限边界路径，确认规则未绕过运行时限制。',
      ...(unscannedFiles > 0 ? [`有 ${unscannedFiles} 个文本文件未读取 diff 内容（超过 ${REVIEW_MAX_PATCH_FILES} 个扫描上限或读取失败），请人工查看完整变更。`] : []),
    ];
  const testSuggestions = empty
    ? ['当前没有变更，无需执行评审测试。']
    : [
      `运行受影响语言的测试与静态检查${languages.length ? `（${languages.join('、')}）` : ''}；本报告为静态启发式分析，未执行任何命令，不代表测试结果。`,
      ...(highFindings > 0 ? [`有 ${highFindings} 条高风险线索，请逐条复核并在 PR 描述中记录处理结论。`] : []),
      ...(allFindings.some(finding => finding.rule === 'missing-tests') ? ['为变更的代码补充测试覆盖，或在 PR 描述中说明未补充测试的原因。'] : []),
      '本报告仅提供评审线索，需人工评审确认，不替代真实测试执行。',
    ];

  const sortedFindings = [...allFindings].sort((left, right) => LEVEL_ORDER[right.level] - LEVEL_ORDER[left.level]);
  const findingLines = sortedFindings.length
    ? sortedFindings.map(finding => {
      const location = finding.path ? `\`${finding.path.replaceAll('`', "'")}\`${finding.line ? ` 行 ${finding.line}` : ''}` : '整体';
      const evidence = finding.evidence ? `；证据：\`${formatEvidence(finding.evidence)}\`` : '';
      return `- [${RISK_LABEL[finding.level]}] ${location}：${finding.message}（规则 \`${finding.rule}\`${evidence}）`;
    })
    : ['- 未命中内置启发式规则，仍需人工评审确认。'];
  if (omittedFindings > 0) findingLines.push(`- 另有 ${omittedFindings} 条发现超过单文件或单规则展示上限已省略，请人工复核完整变更。`);
  if (input.truncated) findingLines.push('- 注意：git 输出被截断，文件或发现列表可能不完整，请缩小基线范围后复核。');

  const fileLines = summaryFiles.length
    ? summaryFiles.map(file => {
      const stats = file.additions === null || file.deletions === null
        ? '二进制'
        : `+${file.additions} / -${file.deletions}`;
      const label = file.level ? RISK_LABEL[file.level] : '无';
      const unscanned = file.additions !== null && file.deletions !== null && !file.patchScanned ? '，未扫描 diff' : '';
      return `- [${label}] \`${file.path.replaceAll('`', "'")}\`（${stats}，${file.findings} 条发现${unscanned}）`;
    })
    : ['- 没有文件改动。'];

  const scope = `${input.base}...HEAD`;
  const summaryLine = empty
    ? `基线 \`${scope}\`（${input.head}）：没有已提交文件变更，无需评审。`
    : `基线 \`${scope}\`（${input.head}）：${input.files.length} 个文件改动、+${additions} / -${deletions}，整体风险：${level ? RISK_LABEL[level] : '无'}。`;

  const markdown = [
    '## 代码评审报告',
    '',
    summaryLine,
    '',
    '### 风险发现',
    '',
    ...findingLines,
    '',
    '### 文件分级',
    '',
    ...fileLines,
    '',
    '### 检查项',
    '',
    ...checks.map(check => `- ${check}`),
    '',
    '### 测试建议',
    '',
    ...testSuggestions.map(suggestion => `- ${suggestion}`),
    '',
  ].join('\n');

  return {
    base: input.base, head: input.head, branch: input.branch,
    empty, truncated: input.truncated, level, additions, deletions,
    files: summaryFiles, findings: allFindings, omittedFindings, unscannedFiles,
    checks, testSuggestions, markdown,
  };
}
