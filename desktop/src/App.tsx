import { useEffect } from 'react';
import { ApprovalDialog } from './components/ApprovalDialog';
import { ChatPanel } from './components/ChatPanel';
import { PreviewPanel } from './components/PreviewPanel';
import { Sidebar } from './components/Sidebar';
import { useWorkbench } from './store';

export default function App() {
  const { theme, projects, initialize } = useWorkbench();

  useEffect(() => { void initialize(); }, []);

  return (
    <div className={`app ${theme}`}>
      <header className="topbar">
        <div className="brand"><span className="brand-mark">SW</span><strong>ServBay Yes!</strong><span className="divider">/</span><span>项目与对话</span></div>
        <div className="topbar-center">Apple 26 水端 · 已连接 {projects.length} 个项目</div>
        <div className="topbar-end"><span className="status-dot" /> Agent 服务就绪</div>
      </header>
      <div className="workspace">
        <Sidebar />
        <ChatPanel />
        <PreviewPanel />
      </div>
      <ApprovalDialog />
    </div>
  );
}
