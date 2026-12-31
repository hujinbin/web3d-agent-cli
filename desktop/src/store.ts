import { create } from 'zustand';
import { api, subscribeTask } from './api';
import { buildApprovalPreview, type ApprovalPreview } from './diff';
import { chooseDirectory } from './platform';
import type { Approval, ChangeFileGroup, FileChange, FilePreview, FileTreeEntry, Message, PlanDocument, Project, Session, Task, TimedEvent } from './types';

type PreviewTab = 'web' | 'simulator' | 'terminal' | 'files' | 'changes' | 'plans';
type Decision = 'approve' | 'reject' | 'modify';
type ChangeScope = 'task' | 'project';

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
  files: FileTreeEntry[];
  filesTruncated: boolean;
  filesLoading: boolean;
  selectedFilePath: string | null;
  filePreview: FilePreview | null;
  fileLoadError: string | null;
  changes: FileChange[];
  changeScope: ChangeScope;
  changeGroups: ChangeFileGroup[];
  changeDetailId: string | null;
  approvalPreviews: Record<string, ApprovalPreview>;
  changeBusyId: string | null;
  changeBatch: 'accept' | 'rollback' | null;
  plans: PlanDocument[];
  plansLoading: boolean;
  planBusyId: string | null;
  planDetailId: string | null;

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
  loadFiles: () => Promise<void>;
  openFile: (path: string) => Promise<void>;
  closeFile: () => void;
  loadChanges: (taskId?: string) => Promise<void>;
  openChange: (id: string | null) => void;
  rollbackChange: (id: string) => Promise<void>;
  acceptChange: (id: string) => Promise<void>;
  acceptAllChanges: () => Promise<void>;
  rollbackAllChanges: () => Promise<void>;
  setChangeScope: (scope: ChangeScope) => Promise<void>;
  acceptFileChanges: (path: string) => Promise<void>;
  rollbackFileChanges: (path: string) => Promise<void>;
  loadPlans: () => Promise<void>;
  openPlan: (id: string | null) => void;
  approvePlan: (id: string) => Promise<void>;
  rejectPlan: (id: string) => Promise<void>;
  executePlan: (plan: PlanDocument) => Promise<void>;
  send: () => Promise<void>;
  decide: (id: string, decision: Decision, comment?: string) => Promise<void>;
  cancel: () => Promise<void>;
  refreshApprovals: () => Promise<void>;
}

let unsubscribe: (() => void) | null = null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 审批卡片里的写入预演：以磁盘现状为基线，推算工具执行后的内容。
async function computeApprovalPreview(projectId: string, approval: Approval): Promise<ApprovalPreview | null> {
  if (approval.kind !== 'write' || typeof approval.input.path !== 'string') return null;
  try {
    const file = await api.readProjectFile(projectId, approval.input.path);
    return buildApprovalPreview(approval.tool, approval.input, file.content, file.truncated);
  } catch (error) {
    // 文件尚不存在即新建；其它读取失败不展示预演，避免给出错误基线。
    if (error instanceof Error && error.message.includes('ENOENT')) {
      return buildApprovalPreview(approval.tool, approval.input, null, false);
    }
    return null;
  }
}

// 订阅任务事件流并刷新会话、文件、变更与计划；发送任务与执行计划共用。
function watchTask(taskId: string, sessionId: string, options: { clearEvents: boolean }): void {
  const set = useWorkbench.setState.bind(useWorkbench);
  const get = useWorkbench.getState;
  if (options.clearEvents) set({ events: [] });
  unsubscribe?.();
  unsubscribe = subscribeTask(taskId, 0, (event) => {
    set(state => ({ events: [...state.events, event].slice(-800) }));
    if (event.type === 'approval_required' || event.type === 'approval_resolved') void get().refreshApprovals();
    if (event.type === 'file_change') {
      void get().loadChanges(event.change.taskId);
      void get().loadFiles();
      if (event.change.path === get().selectedFilePath) void get().openFile(event.change.path);
    }
    if (event.type === 'plan_created' || event.type === 'plan_updated') void get().loadPlans();
    const finished = event.type === 'done' || event.type === 'error' ||
      (event.type === 'task_status' && ['completed', 'failed', 'cancelled'].includes(event.status));
    if (finished) {
      void (async () => {
        const [messages, tasks] = await Promise.all([api.listMessages(sessionId), api.listTasks(sessionId)]);
        set({ messages, tasks, running: tasks.some(task => task.status === 'running' || task.status === 'awaiting_approval') });
        await get().loadFiles();
        await get().loadChanges(tasks[0]?.id);
        await get().loadPlans();
      })().catch(error => set({ error: messageOf(error) }));
      unsubscribe?.(); unsubscribe = null;
    }
  }, (error) => {
    set({ error: error.message, running: false });
    unsubscribe?.(); unsubscribe = null;
  });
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
  files: [],
  filesTruncated: false,
  filesLoading: false,
  selectedFilePath: null,
  filePreview: null,
  fileLoadError: null,
  changes: [],
  changeScope: 'task',
  changeGroups: [],
  changeDetailId: null,
  approvalPreviews: {},
  changeBusyId: null,
  changeBatch: null,
  plans: [],
  plansLoading: false,
  planBusyId: null,
  planDetailId: null,

  initialize: async () => {
    try {
      const projects = await api.listProjects();
      set({ projects, loaded: true, error: null });
      if (projects[0]) await get().selectProject(projects[0].id);
      await get().refreshApprovals();
    } catch (error) { set({ error: messageOf(error), loaded: true }); }
  },

  selectProject: async (id) => {
    set({
      currentProjectId: id, currentSessionId: null, messages: [], tasks: [], events: [],
      files: [], filesTruncated: false, selectedFilePath: null, filePreview: null, changes: [], changeGroups: [], changeDetailId: null,
      plans: [], planDetailId: null,
    });
    try {
      const sessions = await api.listSessions(id);
      set({ sessions });
      await get().loadFiles();
      await get().loadPlans();
      if (sessions[0]) await get().selectSession(sessions[0].id);
    } catch (error) { set({ error: messageOf(error) }); }
  },

  selectSession: async (id) => {
    set({ currentSessionId: id, events: [], changeDetailId: null });
    try {
      const [messages, tasks] = await Promise.all([api.listMessages(id), api.listTasks(id)]);
      set({ messages, tasks, running: tasks.some(task => task.status === 'running' || task.status === 'awaiting_approval') });
      await get().loadChanges(tasks[0]?.id);
    } catch (error) { set({ error: messageOf(error) }); }
  },

  addProject: async () => {
    try {
      const cwd = await chooseDirectory();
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

  loadFiles: async () => {
    const projectId = get().currentProjectId;
    if (!projectId) return;
    set({ filesLoading: true });
    try {
      const result = await api.listProjectFiles(projectId);
      set({ files: result.entries, filesTruncated: result.truncated, filesLoading: false });
    } catch (error) { set({ filesLoading: false, error: messageOf(error) }); }
  },

  openFile: async (path) => {
    const projectId = get().currentProjectId;
    if (!projectId) return;
    set({ selectedFilePath: path, filePreview: null, fileLoadError: null });
    try {
      const preview = await api.readProjectFile(projectId, path);
      if (get().selectedFilePath === path) set({ filePreview: preview });
    } catch (error) {
      if (get().selectedFilePath === path) set({ fileLoadError: messageOf(error) });
    }
  },

  closeFile: () => set({ selectedFilePath: null, filePreview: null, fileLoadError: null }),

  loadChanges: async (taskId) => {
    const { changeScope, currentProjectId } = get();
    if (changeScope === 'project') {
      if (!currentProjectId) { set({ changes: [], changeGroups: [] }); return; }
      try {
        const result = await api.listProjectChanges(currentProjectId);
        // 切换项目/范围期间返回的过期响应直接丢弃。
        if (get().changeScope !== 'project' || get().currentProjectId !== currentProjectId) return;
        set({ changes: result.changes, changeGroups: result.files });
      } catch (error) { set({ error: messageOf(error) }); }
      return;
    }
    const id = taskId ?? get().tasks[0]?.id;
    if (!id || id === 'pending') { set({ changes: [], changeGroups: [] }); return; }
    try { set({ changes: await api.listTaskChanges(id), changeGroups: [] }); }
    catch (error) { set({ error: messageOf(error) }); }
  },

  setChangeScope: async (scope) => {
    if (get().changeScope === scope) return;
    set({ changeScope: scope, changeDetailId: null, changes: [], changeGroups: [] });
    await get().loadChanges();
  },

  openChange: (id) => set({ changeDetailId: id }),

  rollbackChange: async (id) => {
    if (get().changeBusyId || get().changeBatch) return;
    set({ changeBusyId: id });
    try {
      const path = get().changes.find(item => item.id === id)?.path;
      await api.rollbackChange(id);
      await get().loadChanges();
      await get().loadFiles();
      if (path && path === get().selectedFilePath) await get().openFile(path);
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBusyId: null }); }
  },

  acceptChange: async (id) => {
    if (get().changeBusyId || get().changeBatch) return;
    set({ changeBusyId: id });
    try {
      await api.acceptChange(id);
      await get().loadChanges();
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBusyId: null }); }
  },

  acceptAllChanges: async () => {
    const taskId = get().tasks[0]?.id;
    if (!taskId || taskId === 'pending' || get().changeBusyId || get().changeBatch) return;
    set({ changeBatch: 'accept' });
    try {
      await api.acceptTaskChanges(taskId);
      await get().loadChanges(taskId);
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBatch: null }); }
  },

  rollbackAllChanges: async () => {
    const taskId = get().tasks[0]?.id;
    if (!taskId || taskId === 'pending' || get().changeBusyId || get().changeBatch) return;
    set({ changeBatch: 'rollback' });
    try {
      const outcome = await api.rollbackTaskChanges(taskId);
      await get().loadChanges(taskId);
      await get().loadFiles();
      const preview = get().filePreview;
      if (preview) await get().openFile(preview.path);
      // 中途冲突时服务端已停止，剩余变更仍保持待处理，需要用户逐个确认。
      set({ error: outcome.failed.length
        ? `已回滚 ${outcome.rolledBack.length} 个，失败 ${outcome.failed.length} 个：${outcome.failed.map(item => `${item.path}（${item.error}）`).join('；')}`
        : null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBatch: null }); }
  },

  acceptFileChanges: async (path) => {
    const projectId = get().currentProjectId;
    if (!projectId || get().changeBusyId || get().changeBatch) return;
    set({ changeBatch: 'accept' });
    try {
      await api.acceptProjectChanges(projectId, path);
      await get().loadChanges();
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBatch: null }); }
  },

  rollbackFileChanges: async (path) => {
    const projectId = get().currentProjectId;
    if (!projectId || get().changeBusyId || get().changeBatch) return;
    set({ changeBatch: 'rollback' });
    try {
      const outcome = await api.rollbackProjectChanges(projectId, path);
      await get().loadChanges();
      await get().loadFiles();
      const preview = get().filePreview;
      if (preview?.path === path) await get().openFile(preview.path);
      // 与任务级批量回滚一致：冲突后服务端已停止，剩余变更需用户逐个确认。
      set({ error: outcome.failed.length
        ? `已回滚 ${outcome.rolledBack.length} 个，失败 ${outcome.failed.length} 个：${outcome.failed.map(item => `${item.path}（${item.error}）`).join('；')}`
        : null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ changeBatch: null }); }
  },

  loadPlans: async () => {
    const projectId = get().currentProjectId;
    if (!projectId) { set({ plans: [] }); return; }
    set({ plansLoading: true });
    try {
      const plans = await api.listProjectPlans(projectId);
      // 切换项目期间返回的过期响应直接丢弃。
      if (get().currentProjectId !== projectId) return;
      set({ plans, plansLoading: false });
    } catch (error) { set({ plansLoading: false, error: messageOf(error) }); }
  },

  openPlan: (id) => set({ planDetailId: id }),

  approvePlan: async (id) => {
    const projectId = get().currentProjectId;
    if (!projectId || get().planBusyId) return;
    set({ planBusyId: id });
    try {
      await api.approvePlan(projectId, id);
      await get().loadPlans();
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ planBusyId: null }); }
  },

  rejectPlan: async (id) => {
    const projectId = get().currentProjectId;
    if (!projectId || get().planBusyId) return;
    set({ planBusyId: id });
    try {
      await api.rejectPlan(projectId, id);
      await get().loadPlans();
      set({ error: null });
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ planBusyId: null }); }
  },

  executePlan: async (plan) => {
    const { currentProjectId, running, mode, demo } = get();
    if (!currentProjectId || running || get().planBusyId) return;
    // 计划只能在原会话执行，因此执行前切到计划绑定的会话；执行任务仍遵守当前模式，plan 模式降级为 ask。
    if (get().currentSessionId !== plan.sessionId) await get().selectSession(plan.sessionId);
    set({ planBusyId: plan.id });
    try {
      const result = await api.executePlan(currentProjectId, plan.id, { mode: mode === 'auto-edit' ? 'auto-edit' : 'ask', demo });
      await get().loadPlans();
      set({ running: true, error: null });
      watchTask(result.taskId, plan.sessionId, { clearEvents: true });
      await get().refreshApprovals();
    } catch (error) { set({ error: messageOf(error) }); }
    finally { set({ planBusyId: null }); }
  },

  refreshApprovals: async () => {
    try {
      const approvals = await api.listApprovals();
      set({ approvals });
      const pending = approvals.filter(item => item.status === 'pending' && item.kind === 'write');
      const previews = await Promise.all(pending.map(async item => {
        const projectId = get().tasks.find(task => task.id === item.taskId)?.projectId ?? get().currentProjectId;
        return [item.id, projectId ? await computeApprovalPreview(projectId, item) : null] as const;
      }));
      set({ approvalPreviews: Object.fromEntries(previews.filter(([, value]) => value !== null) as [string, ApprovalPreview][]) });
    } catch (error) { set({ error: messageOf(error) }); }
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
      watchTask(taskId, currentSessionId, { clearEvents: false });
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
