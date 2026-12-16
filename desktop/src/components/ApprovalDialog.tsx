import { useEffect, useState } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { useWorkbench } from '../store';

function languageOf(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const map: Record<string, string> = { ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', css: 'css', html: 'html', md: 'markdown', py: 'python', go: 'go', java: 'java', php: 'php', sh: 'shell', yml: 'yaml', yaml: 'yaml' };
  return map[ext] ?? 'plaintext';
}

export function ApprovalDialog() {
  const { approvals, currentSessionId, decide, approvalPreviews } = useWorkbench();
  const [comment, setComment] = useState('');
  const pending = approvals.find(approval => !currentSessionId || approval.sessionId === currentSessionId);
  const preview = pending ? approvalPreviews[pending.id] : undefined;

  useEffect(() => { setComment(''); }, [pending?.id]);

  if (!pending) return null;

  return (
    <div className="modal-backdrop">
      <div className="approval-modal">
        <div className="modal-head">
          <div>
            <span className="badge">人工审批</span>
            <h3>{pending.tool}</h3>
            <p>{pending.kind === 'command' ? '命令执行需要单独授权；批准后程序拥有当前用户权限。' : '文件修改前请确认内容与影响范围。'}</p>
          </div>
          <code className="approval-id">#{pending.id.slice(0, 8)}</code>
        </div>
        {preview ? (
          <div className="approval-preview">
            <div className="pending-head">
              <code>{preview.path}</code>
              {preview.note ? <span className="muted">{preview.note}</span> : null}
            </div>
            <div className="diff-host">
              <DiffEditor
                height="100%"
                language={languageOf(preview.path)}
                theme="vs-dark"
                original={preview.before}
                modified={preview.after}
                options={{ readOnly: true, renderSideBySide: false, minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, renderOverviewRuler: false }}
              />
            </div>
          </div>
        ) : null}
        <details className="approval-details" open={!preview}>
          <summary>工具入参</summary>
          <pre className="approval-input">{JSON.stringify(pending.input, null, 2).slice(0, 4000)}</pre>
        </details>
        <textarea
          value={comment}
          placeholder="继续修改时填写反馈，例如：只改库存同步逻辑，不要动发布文案"
          onChange={event => setComment(event.target.value)}
        />
        <div className="modal-actions">
          <button className="primary" onClick={() => void decide(pending.id, 'approve')}>批准发布</button>
          <button onClick={() => void decide(pending.id, 'reject')}>拒绝本次操作</button>
          <button disabled={!comment.trim()} onClick={() => void decide(pending.id, 'modify', comment)}>继续修改</button>
        </div>
      </div>
    </div>
  );
}
