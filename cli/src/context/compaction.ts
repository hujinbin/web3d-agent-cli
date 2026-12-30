import type { CompactionAnchor, Message, ToolCall } from '../types.js';

export const COMPACTION_MAX_SUMMARY_CHARS = 4000;
const COMPACTION_ENTRY_MAX_CHARS = 300;
const COMPACTION_RESERVE_MARGIN = 128;
// 摘要之外至少为当前任务保留的估算字符，低于该值时收缩摘要上限。
const COMPACTION_MIN_TASK_CHARS = 200;

export interface CompactionResult {
  messages: Message[];
  removed: number;
  anchor: CompactionAnchor | null;
  notice: string;
}

interface RoundFacts {
  user: string | null;
  actions: string[];
  assistant: string;
  failed: number;
}

function sizeOf(messages: Message[]): number {
  return JSON.stringify(messages).length;
}

function shorten(content: string | null | undefined, limit: number): string {
  const text = (content ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

// 只在完整用户轮次边界切分，并确认切点前没有未返回结果的工具调用。
function isSafeCut(messages: Message[], index: number): boolean {
  if (messages[index]?.role !== 'user') return false;
  const pending = new Set<string>();
  for (let cursor = 0; cursor < index; cursor += 1) {
    const message = messages[cursor]!;
    for (const call of message.tool_calls ?? []) pending.add(call.id);
    if (message.role === 'tool' && message.tool_call_id) pending.delete(message.tool_call_id);
  }
  return pending.size === 0;
}

export function trimMessages(messages: Message[], budget: number): { messages: Message[]; removed: number } {
  let current = [...messages];
  let removed = 0;
  while (sizeOf(current) > budget) {
    let next = -1;
    for (let index = 1; index < current.length; index += 1) {
      if (isSafeCut(current, index)) {
        next = index;
        break;
      }
    }
    if (next < 0) throw new Error('当前任务已超过上下文字符预算，请缩小任务或新建会话；本工具不会截断当前工具调用');
    removed += next;
    current = current.slice(next);
  }
  return { messages: current, removed };
}

function callBrief(call: ToolCall): string {
  let detail = '';
  try {
    const parsed: unknown = JSON.parse(call.function.arguments);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const input = parsed as Record<string, unknown>;
      if (typeof input.path === 'string') detail = input.path.slice(0, 60);
      else if (typeof input.command === 'string') detail = input.command.slice(0, 40);
      else if (typeof input.query === 'string') detail = input.query.slice(0, 40);
    }
  } catch { /* 参数不是合法 JSON 时只记录工具名。 */ }
  return `${call.function.name}${detail ? `(${detail})` : ''}`.slice(0, 90);
}

function toolFailed(content: string | null | undefined): boolean {
  if (!content) return false;
  return /"isError"\s*:\s*true/.test(content) || /^\{"error"/.test(content.trim()) || /^Error:/.test(content);
}

// 抽取被移出轮次的用户目标、工具操作与助手结论，不调用模型扩写，避免伪造历史。
function summarizeDelta(messages: Message[], roundBase: number): string[] {
  const groups: RoundFacts[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      groups.push({ user: shorten(message.content, 100), actions: [], assistant: '', failed: 0 });
      continue;
    }
    let group = groups.at(-1);
    if (!group) {
      group = { user: null, actions: [], assistant: '', failed: 0 };
      groups.push(group);
    }
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) group.actions.push(callBrief(call));
      const text = shorten(message.content, 140);
      if (text) group.assistant = text;
    } else if (message.role === 'tool' && toolFailed(message.content)) {
      group.failed += 1;
    }
  }
  return groups.map((group, index) => {
    const parts = [`轮次 ${roundBase + index + 1}`];
    parts.push(group.user ? `用户「${group.user}」` : '较早片段');
    if (group.actions.length) {
      const shown = group.actions.slice(0, 6);
      const extra = group.actions.length - shown.length;
      parts.push(`操作 ${shown.join('、')}${extra > 0 ? ` 等 ${group.actions.length} 次` : ''}`);
    }
    if (group.failed) parts.push(`失败工具 ${group.failed} 次`);
    if (group.assistant) parts.push(`助手「${group.assistant}」`);
    const line = `- ${parts.join('；')}`;
    return line.length > COMPACTION_ENTRY_MAX_CHARS ? `${line.slice(0, COMPACTION_ENTRY_MAX_CHARS - 1)}…` : line;
  });
}

function clampLines(lines: string[], omittedLines: number, maxChars: number): { lines: string[]; omittedLines: number } {
  const kept = [...lines];
  let omitted = omittedLines;
  if (maxChars <= 2) return { lines: [], omittedLines: omitted + kept.length };
  const total = (items: string[]) => items.reduce((sum, line) => sum + line.length + 1, 0);
  while (kept.length > 1 && total(kept) > maxChars) {
    kept.shift();
    omitted += 1;
  }
  if (kept.length === 1 && total(kept) > maxChars) {
    kept[0] = `${kept[0]!.slice(0, maxChars - 2)}…`;
  }
  return { lines: kept, omittedLines: omitted };
}

function buildAnchor(messages: Message[], cutIndex: number, previous: CompactionAnchor | null, maxChars: number): CompactionAnchor {
  const reusable = previous && previous.version === 1 && previous.coveredMessages <= cutIndex;
  const start = reusable ? previous.coveredMessages : 0;
  const baseLines = reusable ? [...previous.lines] : [];
  const baseOmitted = reusable ? previous.omittedLines : 0;
  const roundBase = reusable ? previous.removedRounds : messages.slice(0, start).filter(message => message.role === 'user').length;
  const added = summarizeDelta(messages.slice(start, cutIndex), roundBase);
  const clamped = clampLines([...baseLines, ...added], baseOmitted, maxChars);
  return {
    version: 1,
    coveredMessages: cutIndex,
    removedRounds: messages.slice(0, cutIndex).filter(message => message.role === 'user').length,
    omittedLines: clamped.omittedLines,
    lines: clamped.lines,
  };
}

// 摘要锚点随预算渲染为系统说明；不含模型扩写，提示需要旧细节时重新读取文件。
export function renderCompactionNotice(anchor: CompactionAnchor): string {
  const header = `较早的完整对话已因预算移出当前请求（累计压缩 ${anchor.removedRounds} 轮、纳入 ${anchor.coveredMessages} 条消息）。以下为本地增量抽取摘要，不调用模型扩写；需要旧文件或历史细节时请重新读取：`;
  const parts = [header];
  if (anchor.lines.length) {
    if (anchor.omittedLines) parts.push(`- 另有 ${anchor.omittedLines} 条更早摘要因预算省略`);
    parts.push(...anchor.lines);
  }
  parts.push('以上摘要仅用于导航，不能替代文件读取或历史证据。');
  return parts.join('\n');
}

// 为摘要预留的字符上限随预算缩放，并在预算较小时收缩，避免挤占当前任务。
function resolveBudget(budget: number): { summaryLimit: number; trimBudget: number } {
  let summaryLimit = Math.min(COMPACTION_MAX_SUMMARY_CHARS, Math.max(0, Math.floor(budget * 0.08)));
  const reserve = (limit: number): number => {
    const sample: CompactionAnchor = {
      version: 1, coveredMessages: 9999, removedRounds: 9999, omittedLines: limit > 0 ? 999 : 0,
      lines: limit > 0 ? ['摘'.repeat(limit)] : [],
    };
    return renderCompactionNotice(sample).length + COMPACTION_RESERVE_MARGIN;
  };
  while (summaryLimit > 0 && budget - reserve(summaryLimit) < COMPACTION_MIN_TASK_CHARS) {
    summaryLimit = summaryLimit >= 80 ? Math.floor(summaryLimit / 2) : 0;
  }
  return { summaryLimit, trimBudget: Math.max(0, budget - reserve(summaryLimit)) };
}

// 组合预算裁剪与摘要锚点：只移除完整轮次，摘要按已覆盖前缀增量追加，并保证 notice 计入预算。
export function compactContext(messages: Message[], budget: number, options: { anchor?: CompactionAnchor | null } = {}): CompactionResult {
  const { summaryLimit, trimBudget } = resolveBudget(budget);
  const previous = options.anchor ?? null;
  const trimmed = trimMessages(messages, trimBudget);
  if (!trimmed.removed) return { messages: trimmed.messages, removed: 0, anchor: null, notice: '' };
  const anchor = buildAnchor(messages, trimmed.removed, previous, summaryLimit);
  const notice = renderCompactionNotice(anchor);
  if (sizeOf(trimmed.messages) + notice.length <= budget) {
    return { messages: trimmed.messages, removed: trimmed.removed, anchor, notice };
  }
  // 极端预算下再收紧一次，仍保留合法配对与摘要锚点。
  const tighter = trimMessages(messages, Math.max(0, budget - notice.length));
  const nextAnchor = buildAnchor(messages, tighter.removed, previous, summaryLimit);
  return { messages: tighter.messages, removed: tighter.removed, anchor: nextAnchor, notice: renderCompactionNotice(nextAnchor) };
}
