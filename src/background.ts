// background.ts — service worker：工具栏图标点击 → 通知当前快手音乐页面切换侧栏。
// 零后端：不请求任何外部地址。
chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: "toggle-panel" }).catch(() => {
    /* 标签页尚未注入 content script（如 chrome:// 页），忽略 */
  });
});
