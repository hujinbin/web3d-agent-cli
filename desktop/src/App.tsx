import { useEffect } from 'react';
import { ApprovalDialog } from './components/ApprovalDialog';
import { ChatPanel } from './components/ChatPanel';
import { PreviewPanel } from './components/PreviewPanel';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useWorkbench } from './store';

export default function App() {
  const { theme, initialize } = useWorkbench();

  useEffect(() => { void initialize(); }, []);

  return (
    <div className={`app ${theme}`}>
      <TopBar />
      <div className="workspace">
        <Sidebar />
        <ChatPanel />
        <PreviewPanel />
      </div>
      <ApprovalDialog />
    </div>
  );
}
