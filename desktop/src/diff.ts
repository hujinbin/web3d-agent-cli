// 桌面端只做展示：按行做 LCS 对比，给出 +/− 统计与紧凑预览；
// 完整 diff 视图交给 Monaco DiffEditor，避免两套渲染逻辑不一致。
export interface DiffRow {
  type: 'context' | 'add' | 'del';
  text: string;
}

export interface DiffResult {
  rows: DiffRow[];
  added: number | null;
  removed: number | null;
  approximate: boolean;
}

const MAX_DIFF_LINES = 600;

function linesOf(text: string | null): string[] {
  const value = text ?? '';
  if (!value) return [];
  const lines = value.replaceAll('\r\n', '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function diffLines(before: string | null, after: string | null): DiffResult {
  const left = linesOf(before);
  const right = linesOf(after);
  if (left.length > MAX_DIFF_LINES || right.length > MAX_DIFF_LINES) {
    return { rows: [], added: null, removed: null, approximate: true };
  }
  const matrix: number[][] = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      matrix[i]![j] = left[i] === right[j]
        ? matrix[i + 1]![j + 1]! + 1
        : Math.max(matrix[i + 1]![j]!, matrix[i]![j + 1]!);
    }
  }
  const rows: DiffRow[] = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) { rows.push({ type: 'context', text: left[i]! }); i += 1; j += 1; }
    else if (matrix[i + 1]![j]! >= matrix[i]![j + 1]!) { rows.push({ type: 'del', text: left[i]! }); removed += 1; i += 1; }
    else { rows.push({ type: 'add', text: right[j]! }); added += 1; j += 1; }
  }
  for (; i < left.length; i += 1) { rows.push({ type: 'del', text: left[i]! }); removed += 1; }
  for (; j < right.length; j += 1) { rows.push({ type: 'add', text: right[j]! }); added += 1; }
  return { rows, added, removed, approximate: false };
}

export interface ApprovalPreview {
  path: string;
  before: string;
  after: string;
  newFile: boolean;
  note?: string;
}

// 只推算写工具的预演结果：write_file 直接取目标内容，edit_file 在已读取的基线上套用替换。
export function buildApprovalPreview(
  tool: string,
  input: Record<string, unknown>,
  baseline: string | null,
  truncated: boolean,
): ApprovalPreview | null {
  if (typeof input.path !== 'string') return null;
  if (tool === 'write_file' && typeof input.content === 'string') {
    return {
      path: input.path,
      before: baseline ?? '',
      after: input.content,
      newFile: baseline === null,
      note: baseline === null ? '将新建文件' : undefined,
    };
  }
  if (tool === 'edit_file' && typeof input.old_text === 'string' && typeof input.new_text === 'string') {
    if (baseline === null || truncated) return null;
    const oldText = input.old_text;
    const newText = input.new_text;
    if (!oldText || !baseline.includes(oldText)) return null;
    const after = input.replace_all === true
      ? baseline.split(oldText).join(newText)
      : baseline.replace(oldText, () => newText);
    return { path: input.path, before: baseline, after, newFile: false };
  }
  return null;
}
