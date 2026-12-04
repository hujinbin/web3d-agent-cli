import { create } from 'zustand';
import { api, subscribeTask } from './api';
import type { Approval, Message, Project, Session, Task, TimedEvent } from './types';

type PreviewTab = 'web' | 'simulator' | 'terminal' | 'code';
type Decision = 'approve' | 'reject' | 'modify';

interface WorkbenchState {
  projects: Project[];
  sessions: Session[];
  currentProjectId: string | null;
  currentSessionId: string | null;
  messages: Message[];
  tasks: Task[];
  events: TimedEvent[];
  approvals: Approval[];
  draft: string;
  mode: 'ask' | 'auto-edit' | 'plan';
  demo: boolean;
  running: boolean;
  error: string | null;
  loaded: boolean;
  theme: 'light' | 'dark';
  previewTab: PreviewTab;
  previewUrl: string;
  device: 'desktop' | 'tablet' | 'phone';
  code: string;

  initialize: () => Promise<void>;
  selectProject: (id: string) => Promise<void>;
  selectSession: (id: string) => Promise<void>;
  addProject: () => Promise<void>;
  addSession: () => Promise<void>;
  setDraft: (value: string) => void;
  setMode: (value: 'ask' | 'auto-edit' | 'plan') => void;
  setDemo: (value: boolean) => void;
  setTheme: (value: 'light' | 'dark') => void;
  setPreviewTab: (value: PreviewTab) => void;
  setPreviewUrl: (value: string) => void;
  setDevice: (value: 'desktop' | 'tablet' | 'phone') => void;
  setCode: (value: string) => void;
  send: () => Promise<void>;
  decide: (id: string, decision: Decision, comment?: string) => Promise<void>;
  cancel: () => Promise<void>;
  refreshApprovals: () => Promise<void>;
}

let unsubscribe: (() => void) | null = null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useWorkbench = create<WorkbenchState>((set, get) => ({
  projects: [],
  sessions: [],
  currentProjectId: null,
  currentSessionId: null,
  messages: [],
  tasks: [],
  events: [],
  approvals: [],
  draft: '',
  mode: 'ask',
  demo: false,
  running: false,
  error: null,
  loaded: false,
  theme: 'light',
  previewTab: 'web',
  previewUrl: 'about:blank',
  device: 'desktop',
  code: '// 代码面板为本地草稿：接入 MCP 文件服务后可读写项目文件。\n',

  initialize: async () => {
    try {
      const projects = await api.listProjects();
      set({ projects, loaded: true, error: null });
      if (projects[0]) await get().selectProject(projects[0].id);
      await get().refreshApprovals();
    } catch (error) { set({ error: messageOf(error), loaded: true }); }
  },

  selectProject: async (id) => {
    set({ currentProjectId: id, currentSessionId: null, messages: [], tasks: [], events: [] });
    try {
      const sessions = await api.listSessions(id);
      set({ sessions });
      if (sessions[0]) await get().selectSession(sessions[0].id);
    } catch (error) { set({ error: messageOf(error) }); }
  },

  selectSession: async (id) => {
    set({ currentSessionId: id, events: [] });
    try {
      const [messages, tasks] = await Promise.all([api.listMessages(id), api.listTasks(id)]);
      set({ messages, tasks, running: tasks.some(task => task.status === 'running' || task.status === 'awaiting_approval') });
    } catch (error) { set({ error: messageOf(error) }); }
  },

  addProject: async () => {
    try {
      const cwd = await window.desktop?.chooseDirectory() ?? window.prompt('输入项目绝对路径');
      if (!cwd?.trim()) return;
      const name = cwd.split(/[\\/]/).filter(Boolean).at(-1) || '项目';
      const project = await api.createProject(name, cwd.trim());
      await get().initialize();
      await get().selectProject(project.id);
    } catch (error) { set({ error: messageOf(error) }); }
  },

  addSession: async () => {
    const projectId = get().currentProjectId;
    if (!projectId) return;
    try {
      const session = await api.createSession(projectId, '新会话');
      await get().selectProject(projectId);
      await get().selectSession(session.id);
    } catch (error) { set({ error: messageOf(error) }); }
  },

  setDraft: (value) => set({ draft: value }),
  setMode: (value) => set({ mode: value }),
  setDemo: (value) => set({ demo: value }),
  setTheme: (value) => set({ theme: value }),
  setPreviewTab: (value) => set({ previewTab: value }),
  setPreviewUrl: (value) => set({ previewUrl: value }),
  setDevice: (value) => set({ device: value }),
  setCode: (value) => set({ code: value }),

  refreshApprovals: async () => {
    try { set({ approvals: await api.listApprovals() }); }
    catch (error) { set({ error: messageOf(error) }); }
  },

  send: async () => {
    const { draft, currentSessionId, currentProjectId, mode, demo, running } = get();
    const prompt = draft.trim();
    if (!prompt || !currentSessionId || !currentProjectId || running) return;
    const now = new Date().toISOString();
    const optimistic: Task = {
      id: 'pending', sessionId: currentSessionId, projectId: currentProjectId, prompt,
      mode, demo, depth: 0, status: 'running', createdAt: now, updatedAt: now,
    };
    set({ draft: '', error: null, running: true, messages: [...get().messages, { role: 'user', content: prompt }], tasks: [optimistic, ...get().tasks] });
    try {
      const taskId = await api.createTask({ sessionId: currentSessionId, projectId: currentProjectId, prompt, mode, demo });
      set({ tasks: [{ ...optimistic, id: taskId }, ...get().tasks.filter(task => task.id !== 'pending')], events: [] });
      unsubscribe?.();
      unsubscribe = subscribeTask(taskId, 0, (event) => {
        set(state => ({ events: [...state.events, event].slice(-800) }));
        if (event.type === 'approval_required' || event.type === 'approval_resolved') void get().refreshApprovals();
        const finished = event.type === 'done' || event.type === 'error' ||
          (event.type === 'task_status' && ['completed', 'failed', 'cancelled'].includes(event.status));
        if (finished) {
          void (async () => {
            const [messages, tasks] = await Promise.all([api.listMessages(currentSessionId), api.listTasks(currentSessionId)]);
            set({ messages, tasks, running: tasks.some(task => task.status === 'running' || task.status === 'awaiting_approval') });
          })().catch(error => set({ error: messageOf(error) }));
          unsubscribe?.(); unsubscribe = null;
        }
      }, (error) => {
        set({ error: error.message, running: false });
        unsubscribe?.(); unsubscribe = null;
      });
      await get().refreshApprovals();
    } catch (error) {
      set({ error: messageOf(error), running: false, tasks: get().tasks.filter(task => task.id !== 'pending') });
    }
  },

  decide: async (id, decision, comment) => {
    try {
      await api.decideApproval(id, decision, comment);
      await get().refreshApprovals();
    } catch (error) { set({ error: messageOf(error) }); }
  },

  cancel: async () => {
    const task = get().tasks.find(item => item.status === 'running' || item.status === 'awaiting_approval');
    if (!task || task.id === 'pending') return;
    try {
      await api.cancelTask(task.id);
      set({ running: false });
      await get().refreshApprovals();
    } catch (error) { set({ error: messageOf(error) }); }
  },
}));
