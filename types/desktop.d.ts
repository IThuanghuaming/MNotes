// 桌面版（Electron）通过 preload 注入的受限桥接。网页版中不存在该对象。
interface MNotesDesktopBridge {
  platform: string;
  edit(action: "copy" | "cut" | "paste" | "selectAll"): Promise<void>;
  // 关窗或退出前调用 handler，等待所有草稿写入。返回 false 表示仍有内容未保存成功。
  onBeforeClose(handler: () => Promise<boolean>): () => void;
  printNotePdf(noteId: string): Promise<Uint8Array<ArrayBuffer>>;
  // 备份成功时返回备份文件的路径。
  backupLibrary(): Promise<string | null>;
  importLibrary(): Promise<void>;
  openDataFolder(): Promise<void>;
  // updateUnavailable 不为空时说明当前版本不能自动更新以及原因。
  getInfo(): Promise<{ version: string; dataDir: string; updateUnavailable: string | null }>;
  // 选好新位置并确认后应用会重新启动。
  changeDataLocation(): Promise<void>;
  checkForUpdates(): Promise<{ status: "latest" | "downloading" | "downloaded" | "error" | "unsupported"; version?: string; message?: string }>;
}

interface Window {
  mnotesDesktop?: MNotesDesktopBridge;
}
