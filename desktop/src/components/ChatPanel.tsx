import { useEffect, useRef } from 'react';
import { diffLines, type ApprovalPreview } from '../diff';
import { useWorkbench } from '../store';
import type { Message, TimedEvent } from '../types';

function PendingPreview({ preview }: { preview: ApprovalPreview }) {
  const diff = diffLines(preview.before, preview.after);
  const changed = diff.rows.filter(row => row.type !== 'context');
  const rows = changed.slice(0, 8);
  return (
    <div className="pending-diff">
      <div className="pending-head">
        <code>{preview.path}</code>
        {preview.note ? <span className="muted">{preview.note}</span> : null}
        <span className="muted">{diff.approximate ? '变更过大' : `+${diff.added ?? 0} / −${diff.removed ?? 0}`}</span>
      </div>
      {rows.length ? (
        <pre className="pending-rows">
          {rows.map((row, index) => (
            <span key={index} className={`diff-line ${row.type}`}>{row.type === 'add' ? '+' : '-'} {row.text}</span>
          ))}
        </pre>
      ) : <p className="muted">写入后内容无变化</p>}
      {changed.length > rows.length ? <span className="muted">另有 {changed.length - rows.length} 行变化，展开审批弹窗可查看完整 diff</span> : null}
    </div>
  );
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function MessageBubble({ message }: { message: Message }) {
  if (message.role === 'tool') {
    return (
      <div className="message tool">
        <div className="avatar small">工具</div>
        <div className="bubble tool-bubble"><code>{String(message.content ?? '').slice(0, 600)}</code></div>
      </div>
    );
  }
  const isUser = message.role === 'user';
  return (
    <div className={`message ${isUser ? 'user' : 'assistant'}`}>
      <div className="avatar">{isUser ? '我' : 'AI'}</div>
      <div className="message-body">
        <div className="bubble">{message.content || (message.tool_calls?.length ? `调用工具：${message.tool_calls.map(call => call.function.name).join('、')}` : '')}</div>
        {message.reasoning_content ? <details className="reasoning"><summary>思考过程</summary><pre>{message.reasoning_content}</pre></details> : null}
        <small>{isUser ? '已发送' : '由 Agent 生成'}</small>
      </div>
    </div>
  );
}

function TaskCard({ events }: { events: TimedEvent[] }) {
  const tools = events.filter(event => event.type === 'tool_start' || event.type === 'tool_end');
  const statuses = events.filter(event => event.type === 'status');
  const done = events.find(event => event.type === 'done');
  const error = events.find(event => event.type === 'error');
  return (
    <div className="task-card">
      <div className="task-card-head">
        <strong>任务执行</strong>
        <span>{done ? '已完成' : error ? '失败' : '进行中'}</span>
      </div>
      {statuses.slice(-1).map(event => <p key={event.seq} className="task-status">{event.type === 'status' ? event.text : ''}</p>)}
      <div className="tool-list">
        {tools.slice(-6).map(event => (
          <div key={event.seq} className={`tool-row ${event.type === 'tool_end' && event.isError ? 'failed' : ''}`}>
            <code>{event.type === 'tool_start' ? event.name : event.name}</code>
            <span>{event.type === 'tool_start' ? JSON.stringify(event.input).slice(0, 80) : String(event.result).slice(0, 80)}</span>
          </div>
        ))}
        {!tools.length ? <p className="empty">等待模型调用工具…</p> : null}
      </div>
      {error ? <p className="error-text">{error.message}</p> : null}
    </div>
  );
}

export function ChatPanel() {
  const { sessions, currentSessionId, messages, events, tasks, approvals, approvalPreviews, draft, mode, demo, running, error,
    setDraft, setMode, setDemo, send, cancel, decide } = useWorkbench();
  const scrollRef = useRef<HTMLDivElement>(null);
  const session = sessions.find(item => item.id === currentSessionId);
  const pending = approvals.filter(approval => !currentSessionId || approval.sessionId === currentSessionId);

  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [messages, events]);

  return (
    <section className="chat-panel">
      <header className="chat-header">
        <div>
          <h2>{session?.title ?? '项目与对话'}</h2>
          <p>会话 {currentSessionId ? currentSessionId.slice(0, 8) : '未选择'} · 模式 {mode}</p>
        </div>
        <div className="chat-controls">
          <select value={mode} onChange={event => setMode(event.target.value as 'ask' | 'auto-edit' | 'plan')} title="执行模式">
            <option value="ask">询问模式</option>
            <option value="auto-edit">自动编辑</option>
            <option value="plan">只规划</option>
          </select>
          <label className="toggle"><input type="checkbox" checked={demo} onChange={event => setDemo(event.target.checked)} /> 离线演示</label>
        </div>
      </header>

      {error ? <div className="error-banner">{error}</div> : null}

      <div className="chat-scroll" ref={scrollRef}>
        {tasks[0] && tasks[0].id !== 'pending' ? <TaskCard events={events} /> : null}
        {pending.map(approval => (
          <div key={approval.id} className="approval-card">
            <div>
              <strong>待人工确认 · {approval.tool}</strong>
              <p>{approval.kind === 'command' ? '即将执行命令，可能访问当前用户可访问的文件和网络。' : '即将修改项目文件。'}</p>
            </div>
            {approvalPreviews[approval.id] ? <PendingPreview preview={approvalPreviews[approval.id]!} /> : null}
            <div className="approval-actions">
              <button className="primary" onClick={() => void decide(approval.id, 'approve')}>批准发布</button>
              <button onClick={() => void decide(approval.id, 'reject')}>拒绝</button>
              <button onClick={() => {
                const comment = window.prompt('输入修改意见，Agent 会继续执行：');
                if (comment) void decide(approval.id, 'modify', comment);
              }}>继续修改</button>
            </div>
          </div>
        ))}
        {messages.map((message, index) => <MessageBubble key={`${index}-${message.role}`} message={message} />)}
        {!messages.length ? <div className="welcome"><h3>描述一个开发任务</h3><p>Agent 会读取项目、修改代码，并在发布或执行高危操作前等待你的确认。</p></div> : null}
      </div>

      <div className="composer">
        <textarea
          value={draft}
          placeholder="检查场景资源销毁，并在发布前给出确认…"
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }}
        />
        <div className="composer-foot">
          <span>Ctrl + Enter 发送 · 审批操作可在右侧与卡片中完成</span>
          {running ? <button className="danger" onClick={() => void cancel()}>取消任务 {time(new Date().toISOString())}</button> : null}
          <button className="primary" disabled={!draft.trim() || running} onClick={() => void send()}>发送</button>
        </div>
      </div>
    </section>
  );
}
