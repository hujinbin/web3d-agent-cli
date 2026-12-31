import { useState } from 'react';
import { useWorkbench } from '../store';
import type { PlanDocument, PlanStatus } from '../types';

const STATUS_LABEL: Record<PlanStatus, string> = {
  pending: '待确认',
  approved: '已批准',
  rejected: '已拒绝',
  executed: '已执行',
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString('zh-CN', { hour12: false });
}

function PlanDetail({ plan }: { plan: PlanDocument }) {
  const openPlan = useWorkbench(state => state.openPlan);
  const approvePlan = useWorkbench(state => state.approvePlan);
  const rejectPlan = useWorkbench(state => state.rejectPlan);
  const executePlan = useWorkbench(state => state.executePlan);
  const loadPlans = useWorkbench(state => state.loadPlans);
  const busyId = useWorkbench(state => state.planBusyId);
  const running = useWorkbench(state => state.running);
  const mode = useWorkbench(state => state.mode);
  const busy = busyId === plan.id;
  const modeLabel = mode === 'auto-edit' ? '自动编辑' : '询问';
  return (
    <div className="plan-detail">
      <div className="panel-toolbar">
        <button className="ghost" onClick={() => openPlan(null)}>← 计划列表</button>
        <span className="toolbar-path" title={plan.id}>计划 {plan.id.slice(0, 8)}</span>
        <button className="ghost" disabled={busy} onClick={() => void loadPlans()}>刷新</button>
      </div>
      <div className="plan-scroll">
        <div className="plan-meta">
          <span className={`plan-chip ${plan.status}`}>{STATUS_LABEL[plan.status]}</span>
          <span className="muted">会话 {plan.sessionId.slice(0, 8)}</span>
          <span className="muted">更新 {formatTime(plan.updatedAt)}</span>
        </div>
        <h3 className="plan-title">{plan.title}</h3>
        <section>
          <h4>目标</h4>
          <p>{plan.goal || '未提供目标'}</p>
        </section>
        <section>
          <h4>步骤</h4>
          <ol className="plan-steps">
            {plan.steps.map((step, index) => (
              <li key={index}>
                <strong>{step.title}</strong>
                {step.detail ? <p>{step.detail}</p> : null}
                {step.files.length ? (
                  <div className="plan-files">
                    {step.files.map(file => <code key={file}>{file}</code>)}
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
        {plan.verification.length ? (
          <section>
            <h4>验证</h4>
            <ul>{plan.verification.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </section>
        ) : null}
        {plan.risks.length ? (
          <section>
            <h4>风险与注意事项</h4>
            <ul>{plan.risks.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </section>
        ) : null}
        <details>
          <summary>原始规划回复</summary>
          <pre className="plan-source">{plan.source}</pre>
        </details>
      </div>
      {plan.status === 'rejected' ? <div className="plan-notice">已拒绝，不会执行。</div> : null}
      {plan.status === 'executed' ? <div className="plan-notice">已在原会话发起执行任务，可在对话区查看进度与审批。</div> : null}
      <div className="plan-actions">
        {plan.status === 'pending' ? (
          <>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void approvePlan(plan.id)}
            >
              {busy ? '处理中…' : '批准计划'}
            </button>
            <button
              className="ghost danger-text"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`拒绝计划「${plan.title}」？拒绝后不能再次批准。`)) void rejectPlan(plan.id);
              }}
            >
              拒绝
            </button>
          </>
        ) : null}
        {plan.status === 'approved' ? (
          <button
            className="primary"
            disabled={busy || running}
            title={running ? '当前有运行中的任务，完成后再执行计划' : `以 ${modeLabel} 模式在原会话执行`}
            onClick={() => {
              if (window.confirm(`在计划原会话中执行「${plan.title}」？执行仍受当前模式权限与逐条审批约束。`)) void executePlan(plan);
            }}
          >
            {busy ? '发起中…' : '执行计划'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function PlanRow({ plan }: { plan: PlanDocument }) {
  const openPlan = useWorkbench(state => state.openPlan);
  return (
    <button className="plan-row" onClick={() => openPlan(plan.id)}>
      <div className="plan-row-main">
        <span className="plan-title-text">{plan.title}</span>
        <span className={`plan-chip ${plan.status}`}>{STATUS_LABEL[plan.status]}</span>
      </div>
      <div className="plan-row-sub">
        <span>{plan.steps.length} 步</span>
        <span>会话 {plan.sessionId.slice(0, 8)}</span>
        <span>{formatTime(plan.updatedAt)}</span>
      </div>
    </button>
  );
}

export function PlansPanel() {
  const plans = useWorkbench(state => state.plans);
  const loading = useWorkbench(state => state.plansLoading);
  const detailId = useWorkbench(state => state.planDetailId);
  const loadPlans = useWorkbench(state => state.loadPlans);
  const currentSessionId = useWorkbench(state => state.currentSessionId);
  const [sessionOnly, setSessionOnly] = useState(true);
  const detail = plans.find(plan => plan.id === detailId);
  if (detail) return <PlanDetail plan={detail} />;
  const pending = plans.filter(plan => plan.status === 'pending').length;
  // 与“变更”页签一致：优先展示当前会话的计划，并允许切换查看整个项目。
  const visible = sessionOnly && currentSessionId ? plans.filter(plan => plan.sessionId === currentSessionId) : plans;
  return (
    <div className="plans-panel">
      <div className="panel-toolbar">
        <div className="change-scope" role="tablist" aria-label="计划范围">
          <button className={sessionOnly ? 'active' : ''} onClick={() => setSessionOnly(true)}>当前会话</button>
          <button className={!sessionOnly ? 'active' : ''} onClick={() => setSessionOnly(false)}>整个项目</button>
        </div>
        <span className="toolbar-path">项目计划 · {plans.length} 份 · {pending} 待确认</span>
        <button className="ghost" disabled={loading} onClick={() => void loadPlans()}>{loading ? '刷新中…' : '刷新'}</button>
      </div>
      {visible.length ? (
        <div className="plan-list">{visible.map(plan => <PlanRow key={plan.id} plan={plan} />)}</div>
      ) : (
        <p className="empty panel-empty">
          {sessionOnly ? '当前会话还没有计划。在“只规划”模式提交任务后会生成待确认计划。' : '项目还没有计划。在“只规划”模式提交任务后会生成待确认计划。'}
        </p>
      )}
    </div>
  );
}
