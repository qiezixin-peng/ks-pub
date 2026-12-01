// sidebar.ts — 右侧可伸缩侧栏：竖页柄收起/展开，与平台 DOM 隔离。
import { PANEL_VISIBLE_KEY } from "../lib/types";
import { subscribe, humanAction } from "./batch-controller";
import { probePage } from "./probe";
import { buildPublishPanel } from "./publish-panel";
import { HANDLE_ID, PANEL_ROOT_ID } from "./sitemap";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string | null,
  text: string | null,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const PANEL_WIDTH_KEY = "ks-pub-panel-width";

export function buildPanel(): {
  root: HTMLElement;
  handle: HTMLElement;
  refresh: () => void;
  setOpen: (open: boolean) => void;
} {
  const root = el("div", null, null);
  root.id = PANEL_ROOT_ID;
  root.hidden = true;

  const resizeHandle = el("div", "ks-pub-resize", null);
  resizeHandle.title = "拖拽调整侧栏宽度";

  const header = el("div", "ks-pub-head", null);
  const closeBtn = el("button", "ks-pub-close", "收起 ›");
  closeBtn.type = "button";
  closeBtn.title = "收起到右侧，任务继续运行";
  closeBtn.setAttribute("aria-label", "收起快手发布助手");
  closeBtn.setAttribute("aria-controls", PANEL_ROOT_ID);
  header.append(el("span", "ks-pub-title", "快手发布助手"), closeBtn);

  const body = el("div", "ks-pub-body", null);
  root.append(resizeHandle, header, body);
  buildPublishPanel(body);

  try {
    void chrome.storage?.local
      ?.get(PANEL_WIDTH_KEY)
      .then((saved) => {
        const width = Number(saved[PANEL_WIDTH_KEY]);
        if (Number.isFinite(width)) {
          root.style.width = `${Math.max(320, Math.min(width, innerWidth * 0.75))}px`;
        }
      })
      .catch(() => {});
  } catch {
    /* 非扩展测试环境使用默认宽度 */
  }

  window.addEventListener("resize", () => {
    if (!root.style.width) return;
    const current = parseFloat(root.style.width);
    if (Number.isFinite(current)) {
      root.style.width = `${Math.round(Math.max(320, Math.min(current, innerWidth * 0.75)))}px`;
    }
  });

  resizeHandle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = root.getBoundingClientRect().width;
    const move = (moveEvent: PointerEvent): void => {
      const width = Math.max(320, Math.min(startWidth + startX - moveEvent.clientX, innerWidth * 0.75));
      root.style.width = `${Math.round(width)}px`;
    };
    const stop = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      try {
        void chrome.storage?.local
          ?.set({ [PANEL_WIDTH_KEY]: Math.round(root.getBoundingClientRect().width) })
          .catch(() => {});
      } catch {
        /* 扩展热重载后忽略 */
      }
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop, { once: true });
  });

  const handle = el("button", null, "‹ 快手发布助手");
  handle.id = HANDLE_ID;
  handle.type = "button";
  handle.title = "展开快手发布助手";
  handle.setAttribute("aria-label", "展开快手发布助手");
  handle.setAttribute("aria-controls", PANEL_ROOT_ID);
  handle.setAttribute("aria-expanded", "false");

  subscribe(() => {
    handle.textContent = humanAction ? "‹ 需要人工操作" : "‹ 快手发布助手";
    handle.title = humanAction || "展开快手发布助手";
    handle.setAttribute("aria-label", humanAction || "展开快手发布助手");
  });

  function refresh(): void {
    void probePage();
  }

  function setOpen(open: boolean): void {
    const moveFocus = open ? document.activeElement === handle : root.contains(document.activeElement);
    root.hidden = !open;
    handle.style.display = open ? "none" : "";
    handle.setAttribute("aria-expanded", String(open));
    if (moveFocus) (open ? closeBtn : handle).focus({ preventScroll: true });
    try {
      void chrome.storage.local.set({ [PANEL_VISIBLE_KEY]: open }).catch(() => {});
    } catch {
      /* 扩展热重载后忽略 */
    }
  }

  handle.addEventListener("click", () => setOpen(true));
  closeBtn.addEventListener("click", () => setOpen(false));

  return { root, handle, refresh, setOpen };
}

export function restoreVisibility(): Promise<boolean> {
  try {
    const v = chrome.storage.local.get(PANEL_VISIBLE_KEY);
    return v.then((r) => Boolean(r[PANEL_VISIBLE_KEY])).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}
