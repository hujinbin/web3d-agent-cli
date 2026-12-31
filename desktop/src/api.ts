import type { Approval, FileChange, FilePreview, FileTreeEntry, Message, PlanDocument, Project, ProjectChanges, Session, Task, TimedEvent } from './types';

// 移动端默认连接同一局域网内运行 Agent 服务的开发机，可用 VITE_API_BASE_URL 覆盖；
// 桌面端仍回退到本机 127.0.0.1。
const DEFAULT_BASE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  ? 'http://10.0.2.2:8787'
  : 'http://127.0.0.1:8787';
const BASE = (import.meta.env.VITE_API_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');

interface ApiError { error?: string }

// 指向 Spring Boot 网关时，用 VITE_API_USERNAME / VITE_API_PASSWORD 提供 Basic 凭据。
function authHeaders(): Record<string, string> {
  const username = import.meta.env.VITE_API_USERNAME;
  const password = import.meta.env.VITE_API_PASSWORD;
  return username && password ? { Authorization: `Basic ${btoa(`${username}:${password}`)}` } : {};
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText })) as ApiError;
    throw new Error(body.error || `请求失败（${response.status}）`);
  }
  return response.json() as Promise<T>;
}

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),
  listProjects: async () => (await request<{ projects: Project[] }>('/api/projects')).projects,
  createProject: async (name: string, cwd: string) =>
    (await request<{ project: Project }>('/api/projects', { method: 'POST', body: JSON.stringify({ name, cwd }) })).project,
  listSessions: async (projectId: string) =>
    (await request<{ sessions: Session[] }>(`/api/sessions?projectId=${encodeURIComponent(projectId)}`)).sessions,
  createSession: async (projectId: string, title: string) =>
    (await request<{ session: Session }>('/api/sessions', { method: 'POST', body: JSON.stringify({ projectId, title }) })).session,
  listMessages: async (sessionId: string) =>
    (await request<{ messages: Message[] }>(`/api/sessions/${sessionId}/messages`)).messages,
  listTasks: async (sessionId: string) =>
    (await request<{ tasks: Task[] }>(`/api/tasks?sessionId=${encodeURIComponent(sessionId)}`)).tasks,
  listProjectFiles: async (projectId: string) =>
    await request<{ entries: FileTreeEntry[]; truncated: boolean }>(`/api/projects/${projectId}/files`),
  readProjectFile: (projectId: string, path: string) =>
    request<FilePreview>(`/api/projects/${projectId}/file?path=${encodeURIComponent(path)}`),
  listTaskChanges: async (taskId: string) =>
    (await request<{ changes: FileChange[] }>(`/api/tasks/${taskId}/changes`)).changes,
  rollbackChange: (changeId: string) =>
    request<{ change: FileChange }>(`/api/changes/${changeId}/rollback`, { method: 'POST', body: '{}' }),
  acceptChange: (changeId: string) =>
    request<{ change: FileChange }>(`/api/changes/${changeId}/accept`, { method: 'POST', body: '{}' }),
  acceptTaskChanges: (taskId: string) =>
    request<{ accepted: string[] }>(`/api/tasks/${taskId}/changes/accept`, { method: 'POST', body: '{}' }),
  rollbackTaskChanges: (taskId: string) =>
    request<{ rolledBack: string[]; failed: Array<{ id: string; path: string; error: string }> }>(
      `/api/tasks/${taskId}/changes/rollback`, { method: 'POST', body: '{}' }),
  listProjectChanges: (projectId: string) =>
    request<ProjectChanges>(`/api/projects/${projectId}/changes`),
  acceptProjectChanges: (projectId: string, path?: string) =>
    request<{ accepted: string[] }>(`/api/projects/${projectId}/changes/accept`, {
      method: 'POST', body: JSON.stringify(path === undefined ? {} : { path }),
    }),
  rollbackProjectChanges: (projectId: string, path: string) =>
    request<{ rolledBack: string[]; failed: Array<{ id: string; path: string; error: string }> }>(
      `/api/projects/${projectId}/changes/rollback`, { method: 'POST', body: JSON.stringify({ path }) }),
  // 计划文档：查询项目计划，批准/拒绝，确认后由服务在原会话发起执行任务。
  listProjectPlans: async (projectId: string) =>
    (await request<{ plans: PlanDocument[] }>(`/api/projects/${projectId}/plans`)).plans,
  approvePlan: async (projectId: string, planId: string) =>
    (await request<{ plan: PlanDocument }>(`/api/projects/${projectId}/plans/${planId}/approve`, { method: 'POST', body: '{}' })).plan,
  rejectPlan: async (projectId: string, planId: string) =>
    (await request<{ plan: PlanDocument }>(`/api/projects/${projectId}/plans/${planId}/reject`, { method: 'POST', body: '{}' })).plan,
  executePlan: (projectId: string, planId: string, input: { mode: 'ask' | 'auto-edit' | 'plan'; demo: boolean }) =>
    request<{ taskId: string; plan: PlanDocument }>(`/api/projects/${projectId}/plans/${planId}/execute`, {
      method: 'POST',
      body: JSON.stringify({ mode: input.mode === 'auto-edit' ? 'auto-edit' : 'ask', demo: input.demo }),
    }),
  createTask: async (input: { sessionId: string; projectId: string; prompt: string; mode: string; demo: boolean }) =>
    (await request<{ taskId: string }>('/api/tasks', { method: 'POST', body: JSON.stringify(input) })).taskId,
  cancelTask: (taskId: string) => request<{ ok: boolean }>(`/api/tasks/${taskId}/cancel`, { method: 'POST' }),
  listApprovals: async () =>
    (await request<{ approvals: Approval[] }>('/api/approvals?status=pending')).approvals,
  decideApproval: (id: string, decision: 'approve' | 'reject' | 'modify', comment?: string) =>
    request<{ approval: Approval }>(`/api/approvals/${id}/decide`, {
      method: 'POST', body: JSON.stringify({ decision, comment }),
    }),
};

// SSE 流：先重放 after 之后的缓存事件，再持续接收新事件。
export function subscribeTask(
  taskId: string,
  after: number,
  onEvent: (event: TimedEvent) => void,
  onError: (error: Error) => void,
): () => void {
  const controller = new AbortController();
  void (async () => {
    try {
      const response = await fetch(`${BASE}/api/tasks/${taskId}/events?after=${after}`, {
        signal: controller.signal,
        headers: authHeaders(),
      });
      if (!response.ok || !response.body) throw new Error(`事件流连接失败（${response.status}）`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf('\n\n');
        while (index >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            try { onEvent(JSON.parse(line.slice(6)) as TimedEvent); } catch { /* 忽略单条损坏事件 */ }
          }
          index = buffer.indexOf('\n\n');
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) onError(error instanceof Error ? error : new Error(String(error)));
    }
  })();
  return () => controller.abort();
}
