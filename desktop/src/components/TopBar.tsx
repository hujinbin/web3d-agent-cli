import { useEffect, useRef, useState } from 'react';
import { hasWindowControls, isMobile, windowControls } from '../platform';
import { useWorkbench } from '../store';

interface MenuItem {
  label: string;
  kbd?: string;
  separator?: boolean;
  info?: boolean;
  disabled?: boolean;
  run?: () => void;
}

interface MenuGroup {
  label: string;
  items: MenuItem[];
}

// 自绘标题栏：应用菜单 + 任务标签 + 服务状态 + 窗口按钮
export function TopBar() {
  const { theme, projects, sessions, currentProjectId, currentSessionId, approvals, plans, messages, draft, running, loaded,
    setTheme, setDraft, selectSession, addProject, addSession } = useWorkbench();
  const [open, setOpen] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const controls = hasWindowControls() ? windowControls : null;
  const mobile = isMobile();

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const project = projects.find(item => item.id === currentProjectId);
  const hasReply = messages.some(message => message.role === 'assistant' && message.content);

  const copyLastReply = () => {
    const reply = [...messages].reverse().find(message => message.role === 'assistant' && message.content);
    if (reply?.content) void navigator.clipboard?.writeText(reply.content);
  };

  const closeWindow = () => {
    if (controls) void controls.close();
    else window.close();
  };

  const menus: MenuGroup[] = [
    {
      label: '文件',
      items: [
        { label: '新建项目…', kbd: '选择目录', run: () => void addProject() },
        { label: '新建会话', disabled: !currentProjectId, run: () => void addSession() },
        { separator: true, label: '' },
        { label: '退出应用', run: closeWindow },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: '清空输入框', disabled: !draft, run: () => setDraft('') },
        { label: '复制最近回复', disabled: !hasReply, run: copyLastReply },
      ],
    },
    {
      label: '查看',
      items: [
        { label: theme === 'light' ? '切换到深色主题' : '切换到浅色主题', run: () => setTheme(theme === 'light' ? 'dark' : 'light') },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: '发送任务：Ctrl + Enter', info: true },
        { label: '审批：右侧卡片与弹窗', info: true },
        { label: `Verin ${mobile ? '移动工作台' : '桌面工作台'} v0.1.0`, info: true },
      ],
    },
  ];

  const pick = (item: MenuItem) => {
    if (item.disabled || !item.run) return;
    setOpen(null);
    item.run();
  };

  return (
    <>
      <div className="titlebar" ref={rootRef} data-tauri-drag-region>
        <div className="brand">
          <span className="brand-mark">V</span>
          <strong>Verin</strong>
          <span className="divider">/</span>
          <span className="ellipsis project-crumb">{project?.name ?? '项目与对话'}</span>
        </div>

        <nav className="menubar">
          {menus.map(menu => (
            <div key={menu.label} className="menu-root">
              <button
                className={`menu-trigger ${open === menu.label ? 'open' : ''}`}
                onClick={() => setOpen(open === menu.label ? null : menu.label)}
              >
                {menu.label}
              </button>
              {open === menu.label ? (
                <div className="menu-panel">
                  {menu.items.map((item, index) => item.separator ? (
                    <span key={`sep-${index}`} className="menu-sep" />
                  ) : item.info ? (
                    <div key={item.label} className="menu-info">{item.label}</div>
                  ) : (
                    <button key={item.label} className="menu-item" disabled={item.disabled} onClick={() => pick(item)}>
                      <span>{item.label}</span>
                      {item.kbd ? <kbd>{item.kbd}</kbd> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </nav>

        <span className="titlebar-spacer" />

        {controls && !mobile ? (
          <div className="window-controls">
            <button title="最小化" onClick={() => void controls.minimize()}>–</button>
            <button title="最大化 / 还原" onClick={() => void controls.toggleMaximize()}>□</button>
            <button className="close" title="关闭" onClick={() => void controls.close()}>✕</button>
          </div>
        ) : null}
      </div>

      <div className="tabstrip">
        <div className="tabs">
          {sessions.map(session => (
            <button
              key={session.id}
              className={`tab ${currentSessionId === session.id ? 'active' : ''}`}
              title={session.title}
              onClick={() => void selectSession(session.id)}
            >
              <span className="tab-icon">💬</span>
              <span className="ellipsis">{session.title}</span>
            </button>
          ))}
          {!sessions.length ? (
            <span className="tab-empty">{currentProjectId ? '还没有会话，点“新任务”开始' : '尚未选择项目'}</span>
          ) : null}
          <button className="tab-new" disabled={!currentProjectId} onClick={() => void addSession()} title="新建会话">＋ 新任务</button>
        </div>

        <div className="tabstrip-end">
          {running ? <span className="pill running">任务执行中</span> : null}
          {approvals.length ? <span className="pill pending">待审批 {approvals.length}</span> : null}
          {plans.filter(plan => plan.status === 'pending').length ? <span className="pill pending">待确认计划 {plans.filter(plan => plan.status === 'pending').length}</span> : null}
          <span className="pill"><span className={`status-dot ${loaded ? '' : 'warn'}`} />{loaded ? 'Agent 服务就绪' : '连接服务中'}</span>
        </div>
      </div>
    </>
  );
}
