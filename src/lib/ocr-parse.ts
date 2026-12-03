// ocr-parse.ts — 从播放器截图 OCR 原始文本提取歌曲名称、歌手名、词作者与曲作者（纯函数，可单测）。
import type { CompositionJob } from "./types.ts";

export interface ParsedScreenshotInfo {
  musicName: string;
  actor: string;
  lyricist: string;
  composer: string;
}

/** 仅消除汉字与全角标点之间因 OCR 产生的多余空格，保留英文单词空格。 */
export function collapseCjkSpaces(text: string): string {
  return text
    .normalize("NFC")
    .replace(
      /([\p{Script=Han}\u3000-\u303f\uff00-\uffef])\s+(?=[\p{Script=Han}\u3000-\u303f\uff00-\uffef])/gu,
      "$1",
    )
    .replace(/\s*([\\/])\s*/g, "$1")
    .replace(/\s+\.(wav|mp3)\b/gi, ".$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function cleanCreditValue(raw: string): string {
  return collapseCjkSpaces(raw).replace(/^[:：\s]+/, "").trim();
}

function cleanSongTitleLine(raw: string): string {
  return collapseCjkSpaces(raw)
    .replace(/\s+(?:VIP|SVIP)\b.*$/g, "")
    .replace(/\s+[a-z]{1,2}$/g, (tail) => (["to", "me", "up", "go", "in", "on", "no", "it", "be", "my", "do", "us", "by", "at"].includes(tail.trim().toLowerCase()) ? tail : ""))
    .trim();
}

function cleanArtistLine(raw: string): string {
  return collapseCjkSpaces(raw)
    .replace(/\s*[>»·*=+|]+$/g, "")
    .replace(/\s*(?:已?关注)(?:\s*[>»·x*=+|]+)?$/i, "")
    .replace(/\s+(?:[注河]|[*x]|[a-z]{1,2})$/gi, "")
    .trim();
}

function isPlaceholderSongTitle(title: string): boolean {
  const t = title.trim();
  if (!t) return true;
  if (/^\d+$/.test(t)) return true;
  return /^(?:audio|track|song|untitled|test|demo|master|mix|未命名|新歌曲|音频)[\s_-]*\d*$/i.test(t);
}

/** 从播放器截图上下两块 OCR 文本中提取歌名、歌手与词曲作者。 */
export function parseScreenshotOcrText(
  creditsText: string,
  titleArtistText: string,
): ParsedScreenshotInfo {
  const creditLines = creditsText
    .split(/\r\n|\r|\n/)
    .map((line) => collapseCjkSpaces(line))
    .filter(Boolean);

  let composer = "";
  let lyricist = "";
  for (const line of creditLines) {
    if (!composer) {
      const m = line.match(/^(?:作曲|曲作者|谱曲|曲)\s*[:：;]\s*(.+)$/i);
      if (m?.[1]) composer = cleanCreditValue(m[1]);
    }
    if (!lyricist) {
      const m = line.match(/^(?:作词|词作者|填词|词)\s*[:：;]\s*(.+)$/i);
      if (m?.[1]) lyricist = cleanCreditValue(m[1]);
    }
  }

  const infoLines = titleArtistText
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const musicName = infoLines[0] ? cleanSongTitleLine(infoLines[0]) : "";
  const actor = infoLines[1] ? cleanArtistLine(infoLines[1]) : "";

  return { musicName, actor, lyricist, composer };
}

/** 方案 A：截图 OCR 补齐缺失项，同时保留文件夹/歌词文件中已准确提取到的无误差字段。 */
export function mergeJobWithOcr(
  job: CompositionJob,
  ocr: ParsedScreenshotInfo,
): CompositionJob {
  const nextMusicName = isPlaceholderSongTitle(job.musicName) && ocr.musicName
    ? ocr.musicName
    : job.musicName;
  const nextActor = job.actor.trim() || ocr.actor;
  const nextLyricist = job.lyricist.trim() || ocr.lyricist;
  const nextComposer = job.composer.trim() || ocr.composer;

  return {
    ...job,
    musicName: nextMusicName,
    actor: nextActor,
    lyricist: nextLyricist,
    composer: nextComposer,
    ocrDone: true,
  };
}

/** 仅当歌名属于占位名或歌手/必填词曲作者缺失时，才调用截图 OCR 补齐，避免无意义耗时。 */
export function needsScreenshotOcr(job: CompositionJob): boolean {
  if (isPlaceholderSongTitle(job.musicName)) return true;
  if (!job.actor.trim()) return true;
  if (job.uploadType !== "曲作品" && !job.lyricist.trim()) return true;
  if (job.uploadType !== "词作品" && !job.composer.trim()) return true;
  return false;
}
