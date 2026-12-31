// 全局类型声明：Tauri 2 注入到 window 的 __TAURI__ 对象。
export interface TauriBootstrapWindow {
  __TAURI__?: {
    core?: { invoke<T>(cmd: string): Promise<T> };
    window?: {
      getCurrentWindow(): Promise<{
        minimize(): Promise<void>;
        toggleMaximize(): Promise<void>;
        close(): Promise<void>;
      }>;
    };
    dialog?: {
      open(options: { directory?: boolean; multiple?: boolean }): Promise<string | null>;
    };
  };
}

declare global {
  interface Window extends TauriBootstrapWindow {}
}

export {};
