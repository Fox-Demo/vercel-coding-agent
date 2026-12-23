// 工具只透過這個介面碰檔案和指令，後端（local / in-memory / cloud）可以替換
export interface Sandbox {
  type: string;
  workingDirectory: string;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  exec(command: string): Promise<{ stdout: string; exitCode: number }>;
  stop(): Promise<void>;
  expiresAt?: number;
  snapshot?(): Promise<{ snapshotId: string }>;
}

// 沙箱前後的掛勾：local 通常是空的，cloud 用來設定環境、保存未完成的工作
export interface SandboxLifecycle {
  afterStart?(sandbox: Sandbox): Promise<void>;
  beforeStop?(sandbox: Sandbox): Promise<void>;
  // 由後端在 expiresAt 到期時呼叫，不是 harness 主動呼叫
  onTimeout?(sandbox: Sandbox): Promise<void>;
}
