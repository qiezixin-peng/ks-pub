const PREFIX = "ks-pub-memory:";
export const MEMORY_ERROR_EVENT = "ks-pub-memory-error";
export const EXTENSION_CONTEXT_INVALIDATED_MESSAGE =
  "插件已重新加载，当前网页仍在运行旧脚本。请刷新快手音乐页面后重新导入；本次扫描已停止。";

export class ExtensionContextInvalidatedError extends Error {
  constructor() {
    super(EXTENSION_CONTEXT_INVALIDATED_MESSAGE);
    this.name = "ExtensionContextInvalidatedError";
  }
}

export function isExtensionContextInvalidated(error: unknown): boolean {
  return error instanceof ExtensionContextInvalidatedError ||
    /Extension context invalidated/i.test(error instanceof Error ? error.message : String(error)) ||
    (error instanceof Error ? error.message : String(error)) === EXTENSION_CONTEXT_INVALIDATED_MESSAGE;
}

function normalizeExtensionError(error: unknown): Error {
  return isExtensionContextInvalidated(error)
    ? new ExtensionContextInvalidatedError()
    : error instanceof Error ? error : new Error(String(error));
}

/** 导入文件夹前探测扩展上下文，避免旧标签脚本继续运行。 */
export async function assertExtensionContext(): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.storage?.local) return;
  try {
    if (!chrome.runtime?.id) throw new ExtensionContextInvalidatedError();
    await chrome.storage.local.get(PREFIX + "context-probe");
  } catch (error) {
    throw normalizeExtensionError(error);
  }
}

export function rememberSafely(task: Promise<void>): void {
  void task.catch(() => {
    window.dispatchEvent(new Event(MEMORY_ERROR_EVENT));
  });
}

export async function readMemory<T>(key: string): Promise<T | undefined> {
  const fullKey = PREFIX + key;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      return (await chrome.storage.local.get(fullKey))[fullKey] as T | undefined;
    } catch (error) {
      throw normalizeExtensionError(error);
    }
  }
  const value = localStorage.getItem(fullKey);
  return value ? JSON.parse(value) as T : undefined;
}

export async function writeMemory(key: string, value: unknown): Promise<void> {
  const fullKey = PREFIX + key;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      await chrome.storage.local.set({ [fullKey]: value });
    } catch (error) {
      throw normalizeExtensionError(error);
    }
  } else {
    localStorage.setItem(fullKey, JSON.stringify(value));
  }
}

export async function clearMemory(): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get(null);
      await chrome.storage.local.remove(Object.keys(stored).filter(key => key.startsWith(PREFIX)));
    } catch (error) {
      throw normalizeExtensionError(error);
    }
  } else {
    Object.keys(localStorage).filter(key => key.startsWith(PREFIX)).forEach(key => localStorage.removeItem(key));
  }
}
