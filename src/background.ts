// background.ts — service worker：点击扩展图标时切换当前标签页的侧栏面板。

chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: "toggle-panel" }).catch(() => {
    /* 标签页尚未注入 content script（如 chrome:// 页），忽略 */
  });
});
