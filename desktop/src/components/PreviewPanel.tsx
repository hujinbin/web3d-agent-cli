import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ChangesPanel } from './ChangesPanel';
import { FilePanel } from './FilePanel';
import { PlansPanel } from './PlansPanel';
import { useWorkbench } from '../store';

function WebPreview() {
  const { previewUrl, setPreviewUrl } = useWorkbench();
  return (
    <div className="preview-body">
      <div className="url-bar">
        <input value={previewUrl} onChange={event => setPreviewUrl(event.target.value)} placeholder="输入本地预览地址" />
        <button onClick={() => setPreviewUrl(previewUrl)}>刷新</button>
      </div>
      <iframe key={previewUrl} src={previewUrl} title="网页预览" sandbox="allow-scripts allow-same-origin allow-forms" />
    </div>
  );
}

function SimulatorPreview() {
  const { previewUrl, device, setDevice } = useWorkbench();
  return (
    <div className="preview-body simulator">
      <div className="device-bar">
        {(['desktop', 'tablet', 'phone'] as const).map(item => (
          <button key={item} className={device === item ? 'selected' : ''} onClick={() => setDevice(item)}>
            {{ desktop: '桌面', tablet: '平板', phone: '手机' }[item]}
          </button>
        ))}
      </div>
      <div className={`device-frame ${device}`}>
        <iframe key={`${previewUrl}-${device}`} src={previewUrl} title="模拟器预览" sandbox="allow-scripts allow-same-origin" />
      </div>
    </div>
  );
}

function TerminalPreview() {
  const events = useWorkbench(state => state.events);
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const lastSeq = useRef(0);

  useEffect(() => {
    if (!host.current) return;
    const instance = new Terminal({
      theme: { background: '#101828', foreground: '#d8e0f0', cursor: '#62a0ff' },
      fontFamily: 'Consolas, Menlo, monospace',
      fontSize: 12,
      convertEol: true,
      rows: 30,
    });
    instance.open(host.current);
    instance.writeln('Web3D Agent · 工具执行日志（实时）');
    terminal.current = instance;
    return () => { instance.dispose(); terminal.current = null; };
  }, []);

  useEffect(() => {
    for (const event of events) {
      if (event.seq <= lastSeq.current) continue;
      lastSeq.current = event.seq;
      if (event.type === 'status') terminal.current?.writeln(`\x1b[36m[状态]\x1b[0m ${event.text}`);
      else if (event.type === 'tool_start') terminal.current?.writeln(`\x1b[33m$ ${event.name}\x1b[0m ${JSON.stringify(event.input).slice(0, 160)}`);
      else if (event.type === 'tool_end') terminal.current?.writeln(`${event.isError ? '\x1b[31m' : '\x1b[32m'}${event.name}\x1b[0m ${String(event.result).slice(0, 300).replace(/\n/g, ' ')}`);
      else if (event.type === 'approval_required') terminal.current?.writeln(`\x1b[35m[审批] ${event.approval.tool}\x1b[0m`);
      else if (event.type === 'plan_created') terminal.current?.writeln(`\x1b[36m[计划] ${event.plan.title}（${event.plan.status}）\x1b[0m`);
      else if (event.type === 'plan_updated') terminal.current?.writeln(`\x1b[36m[计划] ${event.plan.title} → ${event.plan.status}\x1b[0m`);
      else if (event.type === 'error') terminal.current?.writeln(`\x1b[31m[错误] ${event.message}\x1b[0m`);
      else if (event.type === 'done') terminal.current?.writeln(`\x1b[32m完成：${event.reason}\x1b[0m`);
    }
  }, [events]);

  return <div className="terminal-host" ref={host} />;
}

export function PreviewPanel() {
  const { previewTab, setPreviewTab, theme, setTheme, changes, plans } = useWorkbench();
  return (
    <section className="preview-panel">
      <header className="preview-header">
        <div className="preview-tabs">
          {([
            { id: 'web', label: '网页' },
            { id: 'simulator', label: '模拟器' },
            { id: 'terminal', label: '终端' },
            { id: 'files', label: '文件' },
            { id: 'changes', label: '变更', badge: changes.filter(item => !item.rolledBackAt && !item.acceptedAt).length },
            { id: 'plans', label: '计划', badge: plans.filter(item => item.status === 'pending').length },
          ] as const).map(tab => (
            <button key={tab.id} className={previewTab === tab.id ? 'active' : ''} onClick={() => setPreviewTab(tab.id)}>
              {tab.label}
              {'badge' in tab && tab.badge ? <span className="tab-badge">{tab.badge}</span> : null}
            </button>
          ))}
        </div>
        <button className="theme-toggle" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title="切换深浅色">
          {theme === 'light' ? '浅色' : '深色'}
        </button>
      </header>
      {previewTab === 'web' ? <WebPreview /> : null}
      {previewTab === 'simulator' ? <SimulatorPreview /> : null}
      {previewTab === 'terminal' ? <TerminalPreview /> : null}
      {previewTab === 'files' ? <FilePanel /> : null}
      {previewTab === 'changes' ? <ChangesPanel /> : null}
      {previewTab === 'plans' ? <PlansPanel /> : null}
    </section>
  );
}
