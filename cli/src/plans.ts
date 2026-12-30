import { randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeProjectPath } from './context/manifests.js';
import { ensurePrivateDir } from './storage.js';
import type { PlanDocument, PlanStatus, PlanStep } from './types.js';

const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_SOURCE_CHARS = 8000;
const MAX_PLAN_FILE_BYTES = 256 * 1024;
const MAX_STEPS = 20;
const MAX_ITEMS = 12;
const KNOWN_EXTENSIONS = /\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|py|java|kt|go|rs|rb|php|c|cc|cpp|h|hpp|cs|json|md|html|css|scss|less|yaml|yml|toml|sh|ps1|txt|sql|xml|conf|env\.example)$/i;

const STATUSES: readonly PlanStatus[] = ['pending', 'approved', 'rejected', 'executed'];

function cleanInline(value: string): string {
  return value.replace(/`/g, '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

function shorten(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
}

function trimBlock(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stringsLimit(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 20 && value.every(item => typeof item === 'string' && item.length <= 300);
}

function validatePlanDocument(input: unknown): PlanDocument {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('计划文档格式不正确');
  const plan = input as Partial<PlanDocument>;
  const steps = plan.steps;
  const validSteps = Array.isArray(steps) && steps.length >= 1 && steps.length <= MAX_STEPS && steps.every((step) => {
    if (!step || typeof step !== 'object') return false;
    const item = step as Partial<PlanStep>;
    return typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 200 &&
      typeof item.detail === 'string' && item.detail.length <= 2000 &&
      Array.isArray(item.files) && item.files.length <= 20 &&
      item.files.every(file => typeof file === 'string' && file.length <= 200 && normalizeProjectPath(file) === file);
  });
  if (plan.version !== 1 || typeof plan.id !== 'string' || !ID.test(plan.id) ||
      typeof plan.sessionId !== 'string' || plan.sessionId.length < 1 || plan.sessionId.length > 100 ||
      typeof plan.cwd !== 'string' || plan.cwd.length < 1 ||
      typeof plan.title !== 'string' || plan.title.trim().length < 1 || plan.title.length > 120 ||
      typeof plan.goal !== 'string' || plan.goal.length > 600 ||
      !validSteps ||
      !stringsLimit(plan.verification) || !stringsLimit(plan.risks) ||
      !STATUSES.includes(plan.status as PlanStatus) ||
      typeof plan.source !== 'string' || plan.source.length > MAX_SOURCE_CHARS ||
      typeof plan.createdAt !== 'string' || typeof plan.updatedAt !== 'string' ||
      (plan.approvedAt !== undefined && typeof plan.approvedAt !== 'string')) {
    throw new Error('计划文档格式不正确');
  }
  return input as PlanDocument;
}

interface RawSection { heading: string; lines: string[] }
interface RawItem { title: string; lines: string[] }

function splitSections(reply: string, titleOut: { title: string }): RawSection[] {
  const sections: RawSection[] = [];
  let current: RawSection = { heading: '', lines: [] };
  let fenced = false;
  for (const line of reply.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      fenced = !fenced;
      current.lines.push(line);
      continue;
    }
    const heading = !fenced ? /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed) : null;
    if (heading) {
      if (!titleOut.title && heading[1]!.length === 1) titleOut.title = shorten(cleanInline(heading[2]!), 100);
      if (current.heading || current.lines.some(item => item.trim())) sections.push(current);
      current = { heading: cleanInline(heading[2]!), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.heading || current.lines.some(item => item.trim())) sections.push(current);
  return sections;
}

function parseListItems(lines: string[]): RawItem[] {
  const items: RawItem[] = [];
  let fenced = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      fenced = !fenced;
      items.at(-1)?.lines.push(rawLine);
      continue;
    }
    if (!fenced) {
      const match = /^\s*(?:\d+[.)、]|[-*•])\s+(.+)$/.exec(rawLine);
      if (match) {
        items.push({ title: cleanInline(match[1]!), lines: [rawLine.trim()] });
        continue;
      }
    }
    if (items.at(-1) && trimmed) items.at(-1)!.lines.push(rawLine.trim());
  }
  return items;
}

function extractPlanFiles(text: string): string[] {
  const found = new Set<string>();
  const push = (raw: string): void => {
    if (found.size >= 20) return;
    const cleaned = raw.trim().replace(/[),.;，。；、）]+$/u, '').replace(/:\d+(?::\d+)?$/, '');
    const normalized = normalizeProjectPath(cleaned);
    if (!normalized) return;
    if (!/[\\/]/.test(normalized) && !KNOWN_EXTENSIONS.test(normalized)) return;
    found.add(normalized.replaceAll('\\', '/'));
  };
  for (const match of text.matchAll(/`([^`\n]{1,200})`/g)) push(match[1]!);
  for (const match of text.matchAll(/(?:^|[\s(（])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+|[A-Za-z0-9_-]+\.(?:tsx?|jsx?|mjs|cjs|vue|svelte|py|java|kt|go|rs|rb|php|c|cc|cpp|h|hpp|cs|json|md|html|css|scss|less|yaml|yml|toml|sh|ps1|txt|sql|xml))(?=$|[\s),，。；;:])/g)) {
    push(match[1]!);
  }
  return [...found];
}

function sectionByHeading(sections: RawSection[], pattern: RegExp): RawSection | undefined {
  return sections.find(section => section.heading && pattern.test(section.heading));
}

function extractItems(section: RawSection | undefined): string[] {
  if (!section) return [];
  const items = parseListItems(section.lines)
    .map(item => shorten(cleanInline(item.lines.join(' ').replace(/^\s*(?:[-*•]|\d+[.)、])\s+/, '')), 300))
    .filter(Boolean);
  if (items.length) return items.slice(0, MAX_ITEMS);
  return section.lines.map(line => shorten(cleanInline(line), 300)).filter(Boolean).slice(0, MAX_ITEMS);
}

function parseSteps(sections: RawSection[], reply: string): PlanStep[] {
  const stepSections = sections.filter(section =>
    section.heading && /(步骤|实施|执行计划|行动|steps?|plan)/i.test(section.heading) &&
    !/(目标|验证|验收|风险|约束|背景|测试)/i.test(section.heading));
  let rawItems = stepSections.flatMap(section => parseListItems(section.lines));
  if (!rawItems.length) {
    // 回退到全文编号列表，适配模型未使用小节标题的情况。
    const numbered = reply.split('\n').filter(line => /^\s*\d+[.)、]\s+\S/.test(line));
    rawItems = parseListItems(numbered);
  }
  const steps = rawItems.slice(0, MAX_STEPS).map((item) => {
    const detail = shorten(trimBlock(item.lines.join('\n')), 800);
    return { title: shorten(item.title, 120), files: extractPlanFiles(detail), detail };
  }).filter(step => step.title);
  if (steps.length) return steps;
  const fallbackTitle = reply.split('\n').map(line => cleanInline(line)).find(Boolean) ?? '按规划回复执行';
  return [{
    title: shorten(fallbackTitle, 120),
    files: extractPlanFiles(reply),
    detail: shorten(trimBlock(reply), 800),
  }];
}

// 从规划回复中解析结构化计划文档；只做本地规则抽取，不补写回复中不存在的内容。
export function createPlanDocument(input: { cwd: string; sessionId: string; reply: string }): PlanDocument {
  const reply = trimBlock(input.reply ?? '');
  if (!reply) throw new Error('规划回复为空，无法生成计划文档');
  if (!input.sessionId || input.sessionId.length > 100) throw new Error('计划缺少有效会话标识');
  const titleOut = { title: '' };
  const sections = splitSections(reply, titleOut);
  const title = shorten(titleOut.title || cleanInline(reply.split('\n').find(line => line.trim()) ?? '未命名计划'), 100);
  const goalSection = sectionByHeading(sections, /(目标|需求|背景|goal|objective)/i);
  const goalLines = goalSection ? goalSection.lines : (sections.find(section => !section.heading)?.lines ?? []);
  const goal = shorten(goalLines.map(line => cleanInline(line.replace(/^\s*(?:[-*•]|\d+[.)、])\s+/, ''))).filter(Boolean).join(' '), 600);
  const now = new Date().toISOString();
  return {
    version: 1,
    id: randomUUID(),
    sessionId: input.sessionId,
    cwd: path.resolve(input.cwd),
    title,
    goal,
    steps: parseSteps(sections, reply),
    verification: extractItems(sectionByHeading(sections, /(验证|验收|测试|verification|test)/i)),
    risks: extractItems(sectionByHeading(sections, /(风险|注意|约束|risk|constraint)/i)),
    status: 'pending',
    source: shorten(reply, MAX_SOURCE_CHARS),
    createdAt: now,
    updatedAt: now,
  };
}

async function plansDir(cwd: string): Promise<string> {
  return ensurePrivateDir(cwd, '.web3d-agent', 'plans');
}

function planFile(dir: string, id: string): string {
  if (!ID.test(id)) throw new Error(`计划 ID 无效：${id}`);
  return path.join(dir, `${id}.json`);
}

export async function savePlan(plan: PlanDocument): Promise<void> {
  plan.updatedAt = new Date().toISOString();
  const valid = validatePlanDocument(plan);
  const dir = await plansDir(valid.cwd);
  const temp = path.join(dir, `${valid.id}.${randomUUID()}.tmp`);
  const content = JSON.stringify(valid, null, 2) + '\n';
  await writeFile(temp, content, { mode: 0o600, flag: 'wx' });
  try {
    await rename(temp, planFile(dir, valid.id));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readPlan(cwd: string, id: string): Promise<PlanDocument> {
  const dir = await plansDir(cwd);
  const file = planFile(dir, id);
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_PLAN_FILE_BYTES) throw new Error('计划文件不可用');
  const data = validatePlanDocument(JSON.parse(await readFile(file, 'utf8')));
  if (await realpath(data.cwd) !== await realpath(cwd)) throw new Error('计划不属于当前工作区');
  return data;
}

export async function listPlans(cwd: string): Promise<PlanDocument[]> {
  const dir = await plansDir(cwd);
  const entries = await readdir(dir, { withFileTypes: true });
  const plans: PlanDocument[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || !ID.test(entry.name.slice(0, -5))) continue;
    try {
      plans.push(await readPlan(cwd, entry.name.slice(0, -5)));
    } catch {
      // 损坏或不属于当前工作区的计划文件不阻断列表查询。
    }
  }
  return plans.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function recordPlan(input: { cwd: string; sessionId: string; reply: string }): Promise<PlanDocument> {
  const plan = createPlanDocument(input);
  await savePlan(plan);
  return plan;
}

export async function approvePlan(cwd: string, id: string): Promise<PlanDocument> {
  const plan = await readPlan(cwd, id);
  if (plan.status !== 'pending') throw new Error(`计划状态为 ${plan.status}，只有待确认计划可以批准`);
  plan.status = 'approved';
  plan.approvedAt = new Date().toISOString();
  await savePlan(plan);
  return plan;
}

export async function rejectPlan(cwd: string, id: string): Promise<PlanDocument> {
  const plan = await readPlan(cwd, id);
  if (plan.status !== 'pending') throw new Error(`计划状态为 ${plan.status}，只有待确认计划可以拒绝`);
  plan.status = 'rejected';
  await savePlan(plan);
  return plan;
}

export async function markPlanExecuted(cwd: string, id: string): Promise<PlanDocument> {
  const plan = await readPlan(cwd, id);
  if (plan.status !== 'approved') throw new Error(`计划状态为 ${plan.status}，只有已批准计划可以标记执行完成`);
  plan.status = 'executed';
  await savePlan(plan);
  return plan;
}

export function formatPlanMarkdown(plan: PlanDocument): string {
  const lines = [
    `# 计划：${plan.title}`,
    '',
    `- ID：${plan.id}`,
    `- 状态：${plan.status}`,
    `- 会话：${plan.sessionId}`,
    `- 更新时间：${plan.updatedAt}`,
    '',
    '## 目标',
    plan.goal || '（回复未给出明确目标）',
    '',
    '## 步骤',
    ...plan.steps.flatMap((step, index) => [
      `${index + 1}. ${step.title}`,
      ...(step.files.length ? [`   涉及文件：${step.files.map(file => `\`${file}\``).join('、')}`] : []),
      ...step.detail.split('\n').map(line => `   ${line}`),
    ]),
    '',
    '## 验证',
    ...(plan.verification.length ? plan.verification.map(item => `- ${item}`) : ['- （回复未列出验证项）']),
    '',
    '## 风险与注意事项',
    ...(plan.risks.length ? plan.risks.map(item => `- ${item}`) : ['- （回复未列出风险项）']),
    '',
  ];
  return lines.join('\n');
}

// 将已批准计划转换为同一会话的后续执行任务，仍受当前模式权限与审批约束。
export function planExecutionPrompt(plan: PlanDocument): string {
  const lines = [
    `用户已确认以下计划（计划 ID：${plan.id}），请按步骤执行。仍须遵守当前模式的权限、工作区边界与逐次审批，不得因计划已确认跳过安全检查；发现计划与实际代码不符或遇到阻塞时先说明差异，再按最小必要范围调整。`,
    `标题：${plan.title}`,
    `目标：${plan.goal || '按步骤完成计划目标'}`,
    '步骤：',
    ...plan.steps.map((step, index) => {
      const files = step.files.length ? `（涉及文件：${step.files.join('、')}）` : '';
      return `${index + 1}. ${step.title}${files}\n   ${step.detail.replace(/\n/g, '\n   ')}`;
    }),
    ...(plan.verification.length ? ['验证：', ...plan.verification.map(item => `- ${item}`)] : []),
    ...(plan.risks.length ? ['风险与注意事项：', ...plan.risks.map(item => `- ${item}`)] : []),
    '完成后按验证项逐条核对并汇报实际结果；未实际运行的验证需明确说明。',
  ];
  return shorten(lines.join('\n'), 12000);
}
