// background.ts — service worker：切换侧栏面板并托管 MV3 Offscreen 本地 OCR 文档。
// 零后端：所有识别全部在本地扩展 WASM 中完成，不请求任何外部地址。

const OFFSCREEN_PATH = "offscreen.html";
let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const runtimeWithContexts = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: { contextTypes?: string[]; documentUrls?: string[] }) => Promise<unknown[]>;
  };

  if (typeof runtimeWithContexts.getContexts === "function") {
    const existing = await runtimeWithContexts.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) return;
  }

  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.BLOBS],
        justification: "Run local offline Tesseract OCR on player screenshots without host page CSP conflicts.",
      })
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        if (!/single offscreen document/i.test(msg)) throw error;
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: "toggle-panel" }).catch(() => {
    /* 标签页尚未注入 content script（如 chrome:// 页），忽略 */
  });
});

interface OcrForwardMsg {
  target?: string;
  type?: string;
  dataUrl?: string;
}

async function sendOcrMessageToOffscreen(dataUrl: string): Promise<unknown> {
  const payload = { target: "offscreen", type: "ks-pub-ocr", dataUrl };
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!/Receiving end does not exist/i.test(msg)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 150));
    return await chrome.runtime.sendMessage(payload);
  }
}

chrome.runtime.onMessage.addListener((msg: OcrForwardMsg, _sender, sendResponse) => {
  if (msg?.target !== "background" || msg?.type !== "ks-pub-ocr" || !msg.dataUrl) {
    return false;
  }
  const dataUrl = msg.dataUrl;
  void (async () => {
    try {
      await ensureOffscreenDocument();
      const response = await sendOcrMessageToOffscreen(dataUrl);
      sendResponse(response);
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
});
