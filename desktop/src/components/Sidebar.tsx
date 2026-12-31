import { useEffect, useState } from 'react';
import { useWorkbench } from '../store';

const rail = [
  { icon: '💬', label: '对话' },
  { icon: '🧩', label: '项目' },
  { icon: '⏳', label: '审批' },
  { icon: '📄', label: '文档' },
  { icon: '⚙️', label: '设置' },
];

function relative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function Sidebar() {
  const { projects, sessions, currentProjectId, currentSessionId, approvals, selectProject, selectSession, addProject, addSession } = useWorkbench();
  const [tab, setTab] = useState<'all' | 'pending' | 'unread' | 'done'>('all');
  const plans = useWorkbench(state => state.plans);
  const [active, setActive] = useState('对话');

  useEffect(() => { void useWorkbench.getState().refreshApprovals(); }, []);

  const currentProject = projects.find(project => project.id === currentProjectId);
  const visible = sessions.filter(session => {
    if (tab === 'pending') return approvals.some(approval => approval.sessionId === session.id) ||
      plans.some(plan => plan.sessionId === session.id && plan.status === 'pending');
    if (tab === 'unread') return session.id === currentSessionId;
    if (tab === 'done') return !approvals.some(approval => approval.sessionId === session.id);
    return true;
  });

  return (
    <aside className="sidebar">
      <nav className="rail">
        <div className="rail-logo">V</div>
        {rail.map(item => (
          <button key={item.label} className={`rail-item ${active === item.label ? 'active' : ''}`} onClick={() => setActive(item.label)} title={item.label}>
            <span>{item.icon}</span>
            {item.label === '审批' && approvals.length > 0 ? <em>{approvals.length}</em> : null}
          </button>
        ))}
      </nav>

      <div className="sidebar-list">
        <div className="sidebar-head">
          <strong>项目与对话</strong>
          <div className="sidebar-actions">
            <button className="chip" onClick={() => void addProject()}>+ 新建项目</button>
            <button className="chip" onClick={() => void addSession()}>+ 会话</button>
          </div>
        </div>

        <div className="filter-row">
          {(['all', 'pending', 'unread', 'done'] as const).map(item => (
            <button key={item} className={tab === item ? 'selected' : ''} onClick={() => setTab(item)}>
              {{ all: '全部', pending: '待审批', unread: '进行中', done: '已处理' }[item]}
            </button>
          ))}
        </div>

        <div className="project-block">
          <div className="group-label">项目 · {projects.length}</div>
          {projects.map(project => (
            <button
              key={project.id}
              className={`project-row ${currentProjectId === project.id ? 'active' : ''}`}
              onClick={() => void selectProject(project.id)}
              title={project.cwd}
            >
              <span className="dot" /> <span className="ellipsis">{project.name}</span>
            </button>
          ))}
          {!projects.length ? <p className="empty">还没有项目，点击“新建项目”选择目录。</p> : null}
        </div>

        <div className="session-block">
          <div className="group-label">会话 · {currentProject?.name ?? '未选择项目'}</div>
          {visible.map(session => (
            <button
              key={session.id}
              className={`session-row ${currentSessionId === session.id ? 'active' : ''}`}
              onClick={() => void selectSession(session.id)}
            >
              <span className="ellipsis">{session.title}</span>
              <small>{relative(session.updatedAt)}</small>
              {approvals.some(approval => approval.sessionId === session.id) ? <em>待审批</em> : null}
            </button>
          ))}
          {!visible.length ? <p className="empty">该筛选下没有会话。</p> : null}
        </div>
      </div>
    </aside>
  );
}
