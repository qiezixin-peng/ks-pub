// main.ts — content script 入口：挂载侧栏 + 响应 background 切换面板消息；崩溃隔离。
import { probePage } from "./probe";
import { buildPanel, restoreVisibility } from "./sidebar";
import { HANDLE_ID, PANEL_ROOT_ID } from "./sitemap";

let setOpen: ((open: boolean) => void) | null = null;
let refresh: (() => void) | null = null;

function boot(): void {
  const panel = buildPanel();
  document.documentElement.append(panel.root, panel.handle);
  setOpen = panel.setOpen;
  refresh = panel.refresh;

  refresh();
  window.addEventListener("hashchange", refresh);
  window.addEventListener("popstate", refresh);

  void restoreVisibility().then((open) => {
    if (open) setOpen?.(true);
  });
}

try {
  chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
    if (msg?.type === "toggle-panel" && setOpen) {
      const root = document.getElementById(PANEL_ROOT_ID);
      setOpen(!(root ? root.hidden === false : false));
      sendResponse({ ok: true });
    }
    return false;
  });
} catch {
  /* 非扩展环境忽略 */
}

void HANDLE_ID;
void probePage;

try {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
} catch (error) {
  console.warn("[ks-pub] boot failed:", error);
}
