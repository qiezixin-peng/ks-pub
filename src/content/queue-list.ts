import type { PublishQueueItem, PublishQueueStatus } from "../lib/types";

export const STATUS_LABEL: Record<PublishQueueStatus, string> = {
  pending: "待处理",
  running: "上传中",
  review: "待提交",
  failed: "需处理",
  submitted: "已提交",
  skipped: "重复，已跳过",
};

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
    ["录音录像创作者", "留空不填"],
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
  sync: (items: PublishQueueItem[]) => void;
}

/** 增量同步队列卡片 DOM，大批量导入或状态推进时不整列表销毁重绘，详情行按需展开再构建。 */
export function createQueueListRenderer(container: HTMLElement): QueueListRenderer {
  let renderedIds: string[] = [];
  let expandedId = "";
  const cardMap = new Map<string, { badge: HTMLSpanElement; status?: PublishQueueStatus }>();

  return {
    sync(items: PublishQueueItem[]) {
      const appendOnly =
        items.length >= renderedIds.length && renderedIds.every((id, index) => items[index]?.id === id);
      if (!appendOnly) {
        container.textContent = "";
        cardMap.clear();
        renderedIds = [];
      }

      if (items.length > renderedIds.length) {
        const frag = document.createDocumentFragment();
        for (let index = renderedIds.length; index < items.length; index++) {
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
        container.append(frag);
      }

      for (const item of items) {
        const entry = cardMap.get(item.id);
        if (entry && entry.status !== item.status) {
          entry.status = item.status;
          entry.badge.className = `ks-pub-badge ${item.status}`;
          entry.badge.textContent = STATUS_LABEL[item.status];
        }
      }
    },
  };
}
