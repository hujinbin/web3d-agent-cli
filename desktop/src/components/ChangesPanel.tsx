import { DiffEditor } from '@monaco-editor/react';
import { useWorkbench } from '../store';
import { diffLines } from '../diff';
import type { FileChange } from '../types';

function languageOf(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const map: Record<string, string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', css: 'css', html: 'html', md: 'markdown', py: 'python', go: 'go', java: 'java', php: 'php', sh: 'shell', yml: 'yaml', yaml: 'yaml' };
  return map[ext] ?? 'plaintext';
}

// 统计结果按变更记录缓存，避免列表重渲染时反复做 LCS 对比。
const statsCache = new WeakMap<FileChange, string>();

function statsOf(change: FileChange): string {
  const cached = statsCache.get(change);
  if (cached) return cached;
  let value: string;
  if (!change.rollbackable) value = '快照不完整';
  else {
    const diff = diffLines(change.before, change.after);
    value = diff.approximate ? '变更过大' : `+${diff.added ?? 0} / −${diff.removed ?? 0}`;
  }
  statsCache.set(change, value);
  return value;
}

function isPending(change: FileChange): boolean {
  return !change.rolledBackAt && !change.acceptedAt;
}

// 接受只是确认状态，回滚仍是撤销手段；已接受但未回滚的变更保留回滚入口。
function canRollback(change: FileChange): boolean {
  return !change.rolledBackAt && change.rollbackable;
}

function StatusChip({ change }: { change: FileChange }) {
  if (change.rolledBackAt) return <span className="change-chip rolled">已回滚</span>;
  if (change.acceptedAt) return <span className="change-chip accepted">已接受</span>;
  return <span className={`change-chip ${change.rollbackable ? 'ready' : 'locked'}`}>{change.rollbackable ? '待处理' : '仅记录'}</span>;
}

function ChangeDetail({ change }: { change: FileChange }) {
  const openChange = useWorkbench(state => state.openChange);
  const rollbackChange = useWorkbench(state => state.rollbackChange);
  const acceptChange = useWorkbench(state => state.acceptChange);
  const busyId = useWorkbench(state => state.changeBusyId);
  const batch = useWorkbench(state => state.changeBatch);
  const pending = isPending(change);
  const blocked = busyId !== null || batch !== null;
  return (
    <div className="change-detail">
      <div className="panel-toolbar">
        <button className="ghost" onClick={() => openChange(null)}>← 变更列表</button>
        <span className="toolbar-path" title={change.path}>{change.path}</span>
      </div>
      <div className="change-meta">
        <StatusChip change={change} />
        <span>{statsOf(change)}</span>
        <span className="muted" title={change.taskId}>任务 {change.taskId.slice(0, 8)}</span>
        <span className="muted">{new Date(change.createdAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
      </div>
      <div className="diff-host">
        <DiffEditor
          height="100%"
          language={languageOf(change.path)}
          theme="vs-dark"
          original={change.before ?? ''}
          modified={change.after ?? ''}
          options={{
            readOnly: true,
            renderSideBySide: false,
            minimap: { enabled: false },
            fontSize: 12,
            scrollBeyondLastLine: false,
            renderOverviewRuler: false,
            lineNumbers: 'on',
          }}
        />
      </div>
      <div className="change-actions">
        {pending ? (
          <button className="ghost" disabled={blocked} onClick={() => void acceptChange(change.id)}>
            {busyId === change.id ? '处理中…' : '接受变更'}
          </button>
        ) : null}
        {change.rollbackable ? (
          <button
            className="danger"
            disabled={!canRollback(change) || blocked}
            onClick={() => {
              if (window.confirm(`将 ${change.path} 恢复为写入前内容？仅当文件未被其它修改时才执行。`)) void rollbackChange(change.id);
            }}
          >
            {change.rolledBackAt ? '已回滚' : busyId === change.id ? '处理中…' : '回滚此文件'}
          </button>
        ) : <span className="muted">快照超出上限，仅保留预览，不支持回滚</span>}
      </div>
    </div>
  );
}

// 单条变更行：任务视图与项目分组视图共用，项目视图额外展示所属任务。
function ChangeRow({ change, showTask }: { change: FileChange; showTask?: boolean }) {
  const openChange = useWorkbench(state => state.openChange);
  const rollbackChange = useWorkbench(state => state.rollbackChange);
  const acceptChange = useWorkbench(state => state.acceptChange);
  const busyId = useWorkbench(state => state.changeBusyId);
  const batch = useWorkbench(state => state.changeBatch);
  const pendingItem = isPending(change);
  const blocked = busyId !== null || batch !== null;
  return (
    <div className="change-row">
      <button className="change-row-open" onClick={() => openChange(change.id)}>
        <div className="change-row-main">
          <code className="change-path">{change.path}</code>
          <StatusChip change={change} />
        </div>
        <div className="change-row-sub">
          <span>{change.tool}</span>
          <span>{statsOf(change)}</span>
          {showTask ? <span title={change.taskId}>任务 {change.taskId.slice(0, 8)}</span> : null}
        </div>
      </button>
      <div className="change-row-actions">
        <button className="ghost" disabled={!pendingItem || blocked} onClick={() => void acceptChange(change.id)}>
          {busyId === change.id && batch === null ? '处理中…' : '接受'}
        </button>
        <button
          className="ghost danger-text"
          disabled={!canRollback(change) || blocked}
          onClick={() => {
            if (window.confirm(`将 ${change.path} 恢复为写入前内容？`)) void rollbackChange(change.id);
          }}
        >
          {busyId === change.id && batch === null ? '处理中…' : '回滚'}
        </button>
      </div>
    </div>
  );
}

export function ChangesPanel() {
  const changes = useWorkbench(state => state.changes);
  const changeScope = useWorkbench(state => state.changeScope);
  const changeGroups = useWorkbench(state => state.changeGroups);
  const changeDetailId = useWorkbench(state => state.changeDetailId);
  const openChange = useWorkbench(state => state.openChange);
  const loadChanges = useWorkbench(state => state.loadChanges);
  const setChangeScope = useWorkbench(state => state.setChangeScope);
  const acceptAllChanges = useWorkbench(state => state.acceptAllChanges);
  const rollbackAllChanges = useWorkbench(state => state.rollbackAllChanges);
  const acceptFileChanges = useWorkbench(state => state.acceptFileChanges);
  const rollbackFileChanges = useWorkbench(state => state.rollbackFileChanges);
  const busyId = useWorkbench(state => state.changeBusyId);
  const batch = useWorkbench(state => state.changeBatch);
  const detail = changes.find(item => item.id === changeDetailId);
  const pending = changes.filter(isPending);
  const rollbackable = changes.filter(canRollback).length;
  const blocked = busyId !== null || batch !== null;

  if (detail) return <ChangeDetail change={detail} />;

  const summary = changeScope === 'task'
    ? `当前任务变更 · ${changes.length} 条 · ${pending.length} 待处理`
    : `项目变更 · ${changeGroups.length} 个文件 · ${pending.length} 待处理`;

  return (
    <div className="changes-panel">
      <div className="panel-toolbar">
        <div className="change-scope" role="tablist" aria-label="变更范围">
          <button
            className={changeScope === 'task' ? 'active' : ''}
            disabled={batch !== null}
            onClick={() => void setChangeScope('task')}
          >
            当前任务
          </button>
          <button
            className={changeScope === 'project' ? 'active' : ''}
            disabled={batch !== null}
            onClick={() => void setChangeScope('project')}
          >
            整个项目
          </button>
        </div>
        <span className="toolbar-path">{summary}</span>
        <button className="ghost" disabled={batch !== null} onClick={() => void loadChanges()}>刷新</button>
      </div>
      {changeScope === 'task' ? (
        <div className="panel-toolbar">
          <span className="toolbar-path">仅显示当前会话最近任务的写入记录</span>
          <button
            className="ghost"
            disabled={blocked || !pending.length}
            onClick={() => {
              if (window.confirm(`接受全部 ${pending.length} 个变更？接受只记录确认状态，文件保持 Agent 写入结果。`)) void acceptAllChanges();
            }}
          >
            {batch === 'accept' ? '接受中…' : '全部接受'}
          </button>
          <button
            className="ghost"
            disabled={blocked || !rollbackable}
            onClick={() => {
              if (window.confirm(`按写入时间倒序回滚 ${rollbackable} 个变更（含已接受）？遇到冲突会立即停止。`)) void rollbackAllChanges();
            }}
          >
            {batch === 'rollback' ? '回滚中…' : '全部回滚'}
          </button>
        </div>
      ) : null}
      {changeScope === 'project' ? (
        changeGroups.length ? (
          <div className="change-list">
            {changeGroups.map(group => {
              const groupRollbackable = group.changes.filter(canRollback).length;
              return (
                <section key={group.path} className="change-group">
                  <div className="change-group-head">
                    <code className="change-path" title={group.path}>{group.path}</code>
                    <span className="change-group-counts">
                      {group.pending ? <span className="change-chip ready">{group.pending} 待处理</span> : null}
                      {group.accepted ? <span className="change-chip accepted">{group.accepted} 已接受</span> : null}
                      {group.rolledBack ? <span className="change-chip rolled">{group.rolledBack} 已回滚</span> : null}
                    </span>
                  </div>
                  <div className="change-row-actions change-group-actions">
                    <button
                      className="ghost"
                      disabled={blocked || !group.pending}
                      onClick={() => {
                        if (window.confirm(`接受 ${group.path} 的 ${group.pending} 个待处理变更？接受只记录确认状态，文件保持 Agent 写入结果。`)) void acceptFileChanges(group.path);
                      }}
                    >
                      {batch === 'accept' ? '接受中…' : '接受此文件'}
                    </button>
                    <button
                      className="ghost danger-text"
                      disabled={blocked || !groupRollbackable}
                      onClick={() => {
                        if (window.confirm(`按写入时间倒序回滚 ${group.path} 的 ${groupRollbackable} 条变更（含已接受）？遇到冲突会立即停止。`)) void rollbackFileChanges(group.path);
                      }}
                    >
                      {batch === 'rollback' ? '回滚中…' : '回滚此文件'}
                    </button>
                  </div>
                  {group.changes.map(change => <ChangeRow key={change.id} change={change} showTask />)}
                </section>
              );
            })}
          </div>
        ) : <p className="empty panel-empty">项目还没有文件变更。Agent 写入文件后会按文件聚合在这里。</p>
      ) : (
        changes.length ? (
          <div className="change-list">
            {changes.map(change => <ChangeRow key={change.id} change={change} />)}
          </div>
        ) : <p className="empty panel-empty">当前任务还没有文件变更。Agent 写入文件后会在这里生成 diff。</p>
      )}
    </div>
  );
}
