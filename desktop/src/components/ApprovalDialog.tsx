import { useEffect, useState } from 'react';
import { useWorkbench } from '../store';

export function ApprovalDialog() {
  const { approvals, currentSessionId, decide } = useWorkbench();
  const [comment, setComment] = useState('');
  const pending = approvals.find(approval => !currentSessionId || approval.sessionId === currentSessionId);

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
        <pre className="approval-input">{JSON.stringify(pending.input, null, 2).slice(0, 4000)}</pre>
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
