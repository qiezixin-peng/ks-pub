import type { PublishQueueItem, PublishQueueStatus } from "../lib/types.ts";

export const QUEUE_PAGE_SIZE = 50;

export const STATUS_LABEL: Record<PublishQueueStatus, string> = {
  pending: "待处理",
  running: "上传中",
  review: "待提交",
  failed: "需处理",
  submitted: "已提交",
  skipped: "重复，已跳过",
};

export interface QueuePageWindow {
  paged: boolean;
  page: number;
  totalPages: number;
  start: number;
  end: number;
}

/** 计算当前可见队列窗口：超过 50 首自动启用分页，始终只向 DOM 挂载不超过一页的节点。 */
export function computeQueuePageWindow(
  total: number,
  currentIndex: number,
  manualPage: number | null,
  pageSize = QUEUE_PAGE_SIZE,
): QueuePageWindow {
  if (total <= 0) return { paged: false, page: 0, totalPages: 1, start: 0, end: 0 };
  const safeSize = Math.max(1, pageSize);
  if (total <= safeSize) return { paged: false, page: 0, totalPages: 1, start: 0, end: total };

  const totalPages = Math.ceil(total / safeSize);
  const clampedIdx = Math.max(0, Math.min(total - 1, currentIndex));
  const currentPage = Math.floor(clampedIdx / safeSize);
  const rawPage = manualPage === null ? currentPage : manualPage;
  const page = Math.max(0, Math.min(totalPages - 1, rawPage));
  const start = page * safeSize;
  const end = Math.min(total, start + safeSize);
  return { paged: true, page, totalPages, start, end };
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

function populateDetailRows(card: HTMLDetailsElement, item: PublishQueueItem): void {
  const rows: Array<[string, string]> = [
    ["上传类型", item.job.uploadType],
    ["歌曲名称", item.job.musicName],
    ["歌手名", item.job.actor],
    ["词作者", item.job.lyricist || "（留空）"],
    ["曲作者", item.job.composer || "（留空）"],
    ["录音录像创作者", item.job.audiovisualOwner || "（空白跳过）"],
    ["播放器截图", item.job.screenshotFile],
    ["音频", item.job.audioFile],
    ["歌词文件", `${item.job.lyricFile}（${item.job.lyricCharCount} 字符）`],
    ["跳过字段", "曲谱、权利证明"],
  ];
  for (const [label, value] of rows) {
    card.append(el("div", "ks-pub-kv", `${label}：${value}`));
  }
}

export interface QueueListRenderer {
  sync: (items: PublishQueueItem[], currentIndex?: number, revision?: number) => void;
}

/** 窗口化增量同步队列卡片 DOM，数千首导入或高频推进时恒定 O(50) 更新。 */
export function createQueueListRenderer(container: HTMLElement): QueueListRenderer {
  let renderedStart = 0;
  let renderedRevision = 0;
  let renderedIds: string[] = [];
  let expandedId = "";
  let manualPage: number | null = null;
  let latestItems: PublishQueueItem[] = [];
  let latestIndex = 0;
  const cardMap = new Map<string, { badge: HTMLSpanElement; status?: PublishQueueStatus }>();

  const pager = el("div", "ks-pub-queue-pager");
  const pageInfo = el("span", "ks-pub-pager-info");
  const pagerBtns = el("div", "ks-pub-pager-btns");
  const locateBtn = el("button", "ks-pub-next", "定位当前");
  const prevBtn = el("button", "ks-pub-next", "上一页");
  const nextBtn = el("button", "ks-pub-next", "下一页");
  for (const btn of [locateBtn, prevBtn, nextBtn]) btn.type = "button";
  pagerBtns.append(locateBtn, prevBtn, nextBtn);
  pager.append(pageInfo, pagerBtns);
  const listWrap = el("div", "ks-pub-queue-items");

  const renderWindow = (items: PublishQueueItem[], currentIndex: number, revision = 0) => {
    latestItems = items;
    latestIndex = currentIndex;

    if (!items.length) {
      manualPage = null;
      renderedStart = 0;
      renderedRevision = revision;
      renderedIds = [];
      cardMap.clear();
      listWrap.textContent = "";
      container.textContent = "";
      return;
    }

    const win = computeQueuePageWindow(items.length, currentIndex, manualPage, QUEUE_PAGE_SIZE);
    const activePage = Math.floor(Math.max(0, Math.min(items.length - 1, currentIndex)) / QUEUE_PAGE_SIZE);

    if (win.paged) {
      if (pager.parentNode !== container) {
        container.textContent = "";
        container.append(pager, listWrap);
      }
      pageInfo.textContent = `第 ${win.start + 1}–${win.end} / ${items.length} 首`;
      locateBtn.disabled = manualPage === null && win.page === activePage;
      prevBtn.disabled = win.page <= 0;
      nextBtn.disabled = win.page >= win.totalPages - 1;
    } else if (listWrap.parentNode !== container || pager.parentNode === container) {
      container.textContent = "";
      container.append(listWrap);
    }

    const sliceCount = win.end - win.start;
    const canAppendWithinWindow =
      revision === renderedRevision &&
      win.start === renderedStart &&
      sliceCount >= renderedIds.length &&
      renderedIds.every((id, offset) => items[win.start + offset]?.id === id);

    if (!canAppendWithinWindow) {
      listWrap.textContent = "";
      cardMap.clear();
      renderedIds = [];
      renderedStart = win.start;
      renderedRevision = revision;
    }

    if (sliceCount > renderedIds.length) {
      const frag = document.createDocumentFragment();
      for (let index = win.start + renderedIds.length; index < win.end; index++) {
        const item = items[index]!;
        const card = el("details", "ks-pub-song");
        card.open = item.id === expandedId;
        const summary = el(
          "summary",
          "ks-pub-song-summary",
          `${index + 1}. ${item.job.musicName} · ${item.job.actor}`,
        );
        const badge = el("span", `ks-pub-badge ${item.status}`, STATUS_LABEL[item.status]);
        summary.append(badge);
        card.append(summary);

        let built = false;
        const ensureRows = () => {
          if (built) return;
          built = true;
          populateDetailRows(card, item);
        };
        if (card.open) ensureRows();
        card.addEventListener("toggle", () => {
          if (!card.open) return;
          expandedId = item.id;
          ensureRows();
        });

        cardMap.set(item.id, { badge, status: item.status });
        renderedIds.push(item.id);
        frag.append(card);
      }
      listWrap.append(frag);
    }

    for (let index = win.start; index < win.end; index++) {
      const item = items[index]!;
      const entry = cardMap.get(item.id);
      if (entry && entry.status !== item.status) {
        entry.status = item.status;
        entry.badge.className = `ks-pub-badge ${item.status}`;
        entry.badge.textContent = STATUS_LABEL[item.status];
      }
    }
  };

  locateBtn.onclick = () => {
    manualPage = null;
    renderWindow(latestItems, latestIndex, renderedRevision);
  };
  prevBtn.onclick = () => {
    const win = computeQueuePageWindow(latestItems.length, latestIndex, manualPage, QUEUE_PAGE_SIZE);
    if (win.page <= 0) return;
    manualPage = win.page - 1;
    renderWindow(latestItems, latestIndex, renderedRevision);
  };
  nextBtn.onclick = () => {
    const win = computeQueuePageWindow(latestItems.length, latestIndex, manualPage, QUEUE_PAGE_SIZE);
    if (win.page >= win.totalPages - 1) return;
    manualPage = win.page + 1;
    renderWindow(latestItems, latestIndex, renderedRevision);
  };

  return {
    sync(items: PublishQueueItem[], currentIndex = 0, revision = 0) {
      renderWindow(items, currentIndex, revision);
    },
  };
}
