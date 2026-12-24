import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clipboardCandidates, copyWithCandidates, lastAssistantReply } from '../src/clipboard.js';
import type { Message } from '../src/types.js';

test('剪贴板候选程序按平台选择并通过 argv 传参', () => {
  assert.deepEqual(clipboardCandidates('win32'), [{ command: 'clip.exe', args: [] }]);
  assert.deepEqual(clipboardCandidates('darwin'), [{ command: 'pbcopy', args: [] }]);
  const linux = clipboardCandidates('linux');
  assert.deepEqual(linux.map(item => item.command), ['wl-copy', 'xclip', 'xsel']);
  assert.deepEqual(linux[1]!.args, ['-selection', 'clipboard']);
  assert.deepEqual(linux[2]!.args, ['--clipboard', '--input']);
});

test('复制经 stdin 写入文本，并在候选程序不存在时回退', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'web3d-clipboard-'));
  try {
    const script = path.join(directory, 'fake-clipboard.mjs');
    const destination = path.join(directory, 'copied.txt');
    await writeFile(script, "import { writeFileSync } from 'node:fs';\nconst chunks = [];\nfor await (const chunk of process.stdin) chunks.push(chunk);\nwriteFileSync(process.argv[2], Buffer.concat(chunks).toString('utf8'));\n");
    const chosen = await copyWithCandidates('最近回复\n第二行', [
      { command: 'web3d-agent-missing-clipboard', args: [] },
      { command: process.execPath, args: [script, destination] },
    ]);
    assert.equal(chosen.command, process.execPath);
    assert.equal(await readFile(destination, 'utf8'), '最近回复\n第二行');

    await assert.rejects(copyWithCandidates('内容', [{ command: 'web3d-agent-missing-clipboard', args: [] }]), /未找到可用的剪贴板程序/);
    await assert.rejects(copyWithCandidates('内容', [{ command: process.execPath, args: ['-e', 'process.exit(3)'] }]), /退出码 3/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('取最近一条带正文的助手回复，跳过工具调用空正文', () => {
  const messages: Message[] = [
    { role: 'assistant', content: '第一版回复' },
    { role: 'user', content: '继续' },
    {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'list_files', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call_0', content: '{"files":[]}' },
    { role: 'assistant', content: '   ' },
  ];
  assert.equal(lastAssistantReply(messages), '第一版回复');
  assert.equal(lastAssistantReply([{ role: 'user', content: '你好' }]), null);
  assert.equal(lastAssistantReply([]), null);
});
