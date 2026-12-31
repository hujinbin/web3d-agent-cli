// 桌面 / 移动端平台适配：统一封装窗口控制与目录选择。
// Tauri 2 环境下由 @tauri-apps 注入 window.__TAURI__；纯浏览器（无 Tauri 注入）下退回浏览器能力。
import './platform-types';

function tauri() {
  return typeof window !== 'undefined' ? window.__TAURI__ : undefined;
}

// 移动端系统 WebView 下窗口控制无意义，界面隐藏标题栏按钮。
export function isMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

export async function chooseDirectory(): Promise<string | null> {
  const api = tauri();
  // 移动端文件夹选择器受限且项目位于运行服务的宿主机，直接输入绝对路径。
  if (isMobile()) return window.prompt('输入项目绝对路径');
  if (api?.dialog?.open) {
    const path = await api.dialog.open({ directory: true, multiple: false });
    return typeof path === 'string' ? path : null;
  }
  if (api?.core?.invoke) {
    return (await api.core.invoke<string | null>('choose_directory')) ?? null;
  }
  return window.prompt('输入项目绝对路径');
}

export const windowControls = {
  minimize: async () => {
    const api = tauri();
    if (api?.window) await (await api.window.getCurrentWindow()).minimize();
  },
  toggleMaximize: async () => {
    const api = tauri();
    if (api?.window) await (await api.window.getCurrentWindow()).toggleMaximize();
  },
  close: async () => {
    const api = tauri();
    if (api?.window) { await (await api.window.getCurrentWindow()).close(); return; }
    window.close();
  },
};

export function hasWindowControls(): boolean {
  return Boolean(tauri()?.window);
}
