import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  COMPACTION_MAX_SUMMARY_CHARS, compactContext, renderCompactionNotice, trimMessages,
} from '../src/context/compaction.js';
import { createSession, readSession, saveSession, validateMessages } from '../src/session.js';
import type { Message } from '../src/types.js';

function oldRounds(): Message[] {
  return [
    { role: 'user', content: `旧任务一${'a'.repeat(5300)}` },
    {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'old-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/a.ts"}' } }],
    },
    { role: 'tool', tool_call_id: 'old-1', content: '{"lines":10}' },
    { role: 'assistant', content: '旧结论一' },
    { role: 'user', content: `旧任务二${'b'.repeat(5300)}` },
    {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'old-2', type: 'function', function: { name: 'edit_file', arguments: '{"path":"src/b.ts"}' } }],
    },
    { role: 'tool', tool_call_id: 'old-2', content: '{"isError":true,"error":"未找到上下文"}' },
    { role: 'assistant', content: '旧结论二' },
    { role: 'user', content: '当前任务' },
  ];
}

test('压缩按完整轮次移出历史并生成增量摘要锚点', () => {
  const messages = oldRounds();
  const result = compactContext(messages, 6000);
  assert.equal(result.removed, 8);
  assert.equal(result.messages[0]?.content, '当前任务');
  validateMessages(result.messages);
  assert.ok(result.anchor);
  assert.equal(result.anchor.coveredMessages, 8);
  assert.equal(result.anchor.removedRounds, 2);
  assert.equal(result.anchor.lines.length, 2);
  assert.match(result.anchor.lines[0]!, /轮次 1；用户「旧任务一/);
  assert.match(result.anchor.lines[0]!, /read_file\(src\/a\.ts\)/);
  assert.match(result.anchor.lines[0]!, /助手「旧结论一」/);
  assert.match(result.anchor.lines[1]!, /失败工具 1 次/);
  assert.doesNotMatch(result.anchor.lines.join('\n'), /当前任务/);
  assert.match(result.notice, /完整对话/);
  assert.match(result.notice, /本地增量抽取摘要/);
  assert.match(result.notice, /旧任务一/);
  assert.ok(JSON.stringify(result.messages).length + result.notice.length <= 6000);
  assert.equal(messages.length, 9);
});

test('摘要锚点复用已覆盖前缀，新增轮次按增量追加且预算内裁剪旧行', () => {
  const messages = oldRounds();
  const first = compactContext(messages, 6000, {});
  assert.ok(first.anchor);
  const longer: Message[] = [
    ...messages.slice(0, 8),
    { role: 'user', content: `旧任务三${'c'.repeat(5300)}` },
    { role: 'assistant', content: '旧结论三' },
    { role: 'user', content: '新当前任务' },
  ];
  const second = compactContext(longer, 6000, { anchor: first.anchor });
  assert.ok(second.anchor);
  assert.equal(second.removed, 10);
  assert.equal(second.anchor.coveredMessages, 10);
  assert.equal(second.anchor.removedRounds, 3);
  assert.equal(second.anchor.lines.length, 3);
  assert.deepEqual(second.anchor.lines.slice(0, 2), first.anchor.lines);
  assert.match(second.anchor.lines[2]!, /轮次 3；用户「旧任务三/);
  assert.equal(new Set(second.anchor.lines).size, 3);

  // 缩小摘要上限时从最早一条开始省略并累计条数，不破坏锚点结构。
  const tight = compactContext(longer, 1000, { anchor: first.anchor });
  assert.ok(tight.anchor);
  assert.ok(tight.anchor.lines.length >= 1);
  assert.ok(tight.anchor.lines.reduce((sum, line) => sum + line.length + 1, 0) <= Math.min(COMPACTION_MAX_SUMMARY_CHARS, Math.floor(1000 * 0.08)));
  assert.ok(tight.anchor.omittedLines >= 1);
  assert.match(tight.notice, /条更早摘要因预算省略/);
  assert.ok(JSON.stringify(tight.messages).length + tight.notice.length <= 1000);
});

test('切分点避开未完成工具调用，当前任务超预算时明确报错', () => {
  const messages: Message[] = [
    {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'pending', type: 'function', function: { name: 'change', arguments: '{}' } }],
    },
    { role: 'user', content: '插在工具结果前' },
    { role: 'tool', tool_call_id: 'pending', content: '结果' },
    { role: 'user', content: '完整新轮次' },
    { role: 'assistant', content: 'x'.repeat(200) },
  ];
  const trimmed = trimMessages(messages, 300);
  assert.equal(trimmed.removed, 3);
  assert.equal(trimmed.messages[0]?.content, '完整新轮次');
  validateMessages(trimmed.messages);
  assert.throws(() => trimMessages([{ role: 'user', content: 'x'.repeat(2000) }], 1000), /当前任务/);
});

test('压缩摘要不引入半截工具调用且提示在预算内', () => {
  const messages = oldRounds();
  for (const budget of [1000, 1300, 2600]) {
    const result = compactContext(messages, budget);
    if (!result.removed) continue;
    validateMessages(result.messages);
    assert.match(renderCompactionNotice(result.anchor!), /完整对话/);
    assert.ok(JSON.stringify(result.messages).length + result.notice.length <= budget);
  }
});

test('会话保存并恢复摘要锚点，拒绝越过消息数或格式错误的锚点', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'web3d-compaction-'));
  try {
    const session = createSession(root);
    session.messages.push(...oldRounds());
    session.compaction = {
      version: 1, coveredMessages: 4, removedRounds: 2, omittedLines: 0,
      lines: ['- 轮次 1；用户「旧任务一」', '- 轮次 2；用户「旧任务二」'],
    };
    await saveSession(session);
    const restored = await readSession(root, session.id);
    assert.deepEqual(restored.compaction, session.compaction);
    assert.deepEqual(restored.messages, session.messages);

    const file = path.join(root, '.web3d-agent', 'sessions', `${session.id}.json`);
    const raw = JSON.parse(await readFile(file, 'utf8'));
    raw.compaction.coveredMessages = raw.messages.length + 1;
    await writeFile(file, JSON.stringify(raw));
    await assert.rejects(readSession(root, session.id), /摘要锚点/);
    await assert.rejects(saveSession({ ...session, compaction: { ...session.compaction!, lines: ['x'.repeat(401)] } }), /摘要锚点/);

    const legacy = createSession(root);
    legacy.messages.push({ role: 'user', content: '旧会话没有摘要字段' });
    await saveSession(legacy);
    const loadedLegacy = await readSession(root, legacy.id);
    assert.equal(Object.hasOwn(loadedLegacy, 'compaction'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
