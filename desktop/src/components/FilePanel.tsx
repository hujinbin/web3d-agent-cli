import { useEffect, useMemo, useState, type ReactElement } from 'react';
import Editor from '@monaco-editor/react';
import { useWorkbench } from '../store';
import type { FileTreeEntry } from '../types';

interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  children: TreeNode[];
}

const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', css: 'css', scss: 'scss', html: 'html', md: 'markdown', py: 'python', go: 'go', java: 'java',
  php: 'php', sh: 'shell', ps1: 'powershell', yml: 'yaml', yaml: 'yaml', rs: 'rust', vue: 'html', sql: 'sql', toml: 'ini',
};

function languageOf(path: string): string {
  return LANGUAGES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? 'plaintext';
}

function sizeOf(size: number | undefined): string {
  if (!size) return '';
  return size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`;
}

// 服务端返回的是先序扁平列表，这里按父路径重建成树，避免二次请求。
function buildTree(entries: FileTreeEntry[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const created = new Map<string, TreeNode>();
  for (const entry of entries) {
    const name = entry.path.slice(entry.path.lastIndexOf('/') + 1);
    const node: TreeNode = { name, path: entry.path, type: entry.type, size: entry.size, children: [] };
    created.set(entry.path, node);
    const parentPath = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    const parent = parentPath ? created.get(parentPath) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export function FilePanel() {
  const files = useWorkbench(state => state.files);
  const filesLoading = useWorkbench(state => state.filesLoading);
  const filesTruncated = useWorkbench(state => state.filesTruncated);
  const selectedFilePath = useWorkbench(state => state.selectedFilePath);
  const filePreview = useWorkbench(state => state.filePreview);
  const fileLoadError = useWorkbench(state => state.fileLoadError);
  const loadFiles = useWorkbench(state => state.loadFiles);
  const openFile = useWorkbench(state => state.openFile);
  const closeFile = useWorkbench(state => state.closeFile);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const tree = useMemo(() => buildTree(files), [files]);

  // 首次加载后展开顶层目录，后续刷新保留用户自己的展开状态。
  useEffect(() => {
    setExpanded(previous => previous.size ? previous : new Set(files.filter(item => item.type === 'dir' && !item.path.includes('/')).map(item => item.path)));
  }, [files]);

  const toggle = (path: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(path)) next.delete(path); else next.add(path);
    return next;
  });

  const renderNodes = (nodes: TreeNode[]): ReactElement[] => nodes.map(node => {
    const depth = node.path.split('/').length - 1;
    if (node.type === 'dir') {
      const open = expanded.has(node.path);
      return (
        <div key={node.path}>
          <button className="tree-row" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => toggle(node.path)}>
            <span className="tree-caret">{open ? '▾' : '▸'}</span>
            <span className="tree-dir">{node.name}</span>
          </button>
          {open ? renderNodes(node.children) : null}
        </div>
      );
    }
    return (
      <button
        key={node.path}
        className={`tree-row ${selectedFilePath === node.path ? 'selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => void openFile(node.path)}
        title={node.path}
      >
        <span className="tree-caret" />
        <span className="tree-file">{node.name}</span>
        <span className="tree-size">{sizeOf(node.size)}</span>
      </button>
    );
  });

  if (selectedFilePath) {
    return (
      <div className="file-panel">
        <div className="panel-toolbar">
          <button className="ghost" onClick={closeFile}>← 文件树</button>
          <span className="toolbar-path" title={selectedFilePath}>{selectedFilePath}</span>
          {filePreview ? <span className="toolbar-meta">{sizeOf(filePreview.size)}</span> : null}
        </div>
        {fileLoadError ? <div className="panel-error">{fileLoadError}</div> : null}
        {filePreview?.truncated ? <div className="panel-note">文件较大，仅显示前 512 KB；写入仍由 Agent 工具负责。</div> : null}
        <div className="file-viewer">
          <Editor
            height="100%"
            language={languageOf(selectedFilePath)}
            theme="vs-dark"
            value={filePreview?.content ?? ''}
            options={{ readOnly: true, minimap: { enabled: false }, fontSize: 12, scrollBeyondLastLine: false, wordWrap: 'off' }}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="file-panel">
      <div className="panel-toolbar">
        <span className="toolbar-path">文件树 · {files.length} 项</span>
        <button className="ghost" onClick={() => void loadFiles()} disabled={filesLoading}>{filesLoading ? '加载中…' : '刷新'}</button>
      </div>
      {files.length ? <div className="tree-host">{renderNodes(tree)}</div> : <p className="empty panel-empty">选择项目后显示文件树</p>}
      {filesTruncated ? <div className="panel-note">条目过多，仅显示前 2000 项</div> : null}
    </div>
  );
}
