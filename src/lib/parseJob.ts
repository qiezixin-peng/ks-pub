// parseJob.ts — 把用户拖入/选择的本地物料文件夹解析为快手词曲上传队列（PublishQueueItem[]）。
// 纯函数，无 DOM 依赖，可单测。

import type { CompositionJob, PublishQueueItem, UploadType } from "./types.ts";

export interface ParseBatchInput {
  files: File[];
  textByRelPath: Record<string, string>;
  uploadType?: UploadType;
}

/** 支持的音频扩展名（平台限制 mp3 / wav）。 */
export const AUDIO_EXT = /\.(wav|mp3)$/i;
/** 常见但不被快手词曲上传支持的音频扩展名，用于给出明确报错而非静默忽略。 */
export const UNSUPPORTED_AUDIO_EXT = /\.(m4a|flac|ogg|aac|wma)$/i;
/** 播放器截图支持的图片扩展名（平台要求 jpg/jpeg/png）。 */
export const IMG_EXT = /\.(jpe?g|png)$/i;
/** 歌词文件扩展名（平台要求 txt/lrc/krc）。 */
export const LYRIC_EXT = /\.(txt|lrc|krc)$/i;
/** 专辑封面图排除规则：封面.jpg / cover.* 不得误选为播放器截图。 */
export const COVER_NAME_RE = /^(?:封面|cover)(?:[\s_\-（(].*)?$/i;
/** 忽略系统元数据文件与目录（兼容 macOS 资源分叉 ._ 与隐藏目录、Windows 缩略图、Office 锁文件）。 */
export const IGNORED_PATH_RE =
  /(?:^|\/)(?:__MACOSX|\.DS_Store|\._[^/]*|Thumbs\.db|desktop\.ini|\.Spotlight-V100|\.Trashes|\.fseventsd|\.TemporaryItems|\.git|~\$[^/]*)(?:\/|$)/i;
/** macOS iCloud Drive 尚未下载到本地的占位文件。 */
export const ICLOUD_MATERIAL_STUB_RE = /\.(?:wav|mp3|jpe?g|png|txt|lrc|krc)\.icloud$/i;

export const MAX_FIELD_LEN = 30;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const MAX_LYRIC_BYTES = 500 * 1024;

const TEMPO_RE = /(?:[（(]\s*\d+(?:\.\d+)?x\s*[）)]|加速|加快速度|降速|减速|减慢速度|慢速|慢版|快版|speed\s*(?:up|down)|fast|slow)/i;
const DASH_RE = /[-－—–―]/;

/** 统一规范化为 Unicode NFC，避免 macOS NFD 组合字符导致同名匹配或平台提交异常。 */
function normalizeUnicode(text: string): string {
  return text.normalize("NFC");
}

function stripExt(fileName: string): string {
  return normalizeUnicode(fileName).replace(/\.[^.]+$/, "").trim();
}

/** 识别未从 macOS iCloud 下载到本地的占位文件。 */
export function findICloudMaterialStubs(files: File[]): string[] {
  return files
    .map((file) => relPath(file))
    .filter((path) => ICLOUD_MATERIAL_STUB_RE.test(path));
}

/** 解码歌词文本字节：支持 UTF-16LE/BE BOM、UTF-8 与 GB18030（兼容 Windows 与 macOS 中文编码）。 */
export function decodeTextBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

/** 从歌词文本头部提取词作者与曲作者（保留完整署名串，不误匹配「编曲」）。 */
export function parseCredits(text: string): { lyricist: string | null; composer: string | null } {
  const lines = normalizeUnicode(text).split(/\r\n|\r|\n/).map(line =>
    line.replace(/^\uFEFF?\s*(?:\[\d{1,3}:\d{2}(?:[.:]\d+)?\]\s*)*/, "").trim(),
  );
  const pick = (re: RegExp): string | null => {
    for (const line of lines) {
      const value = line.match(re)?.[1]?.trim();
      if (value) return value;
    }
    return null;
  };
  const lyricist = pick(/^(?:作词|词作者|填词|词)\s*(?:Lyrics(?:\s+by)?)?\s*[:：]\s*(.+)$/i);
  const composer = pick(/^(?:作曲|曲作者|谱曲|曲)\s*(?:Composed(?:\s+by)?|Composer|Music)?\s*[:：]\s*(.+)$/i);
  return { lyricist, composer };
}

/** 去掉扩展名及变速/版本后缀，用于匹配原曲与变速版或截图/歌词配对。 */
export function stemName(fileName: string): string {
  return stripExt(fileName)
    .replace(/[（(][^（）()]*(?:版|\d+(?:\.\d+)?x|倍速|speed)[^（）()]*[）)]/gi, "")
    .replace(/[\s_-]*(?:加速版|降速版|减速版|加快速度|减慢速度|慢速|慢版|快版|加速|降速|减速|\d+(?:\.\d+)?x|speed\s*(?:up|down))\s*$/gi, "")
    .trim();
}

/**
 * 从目录名提取歌手名。
 * 优先按 `歌手-歌名` 精确/词干后缀匹配，兼容 `歌名-歌手` 与含连字符的歌名。
 */
export function extractSingerFromDir(dirName: string, songName: string): string {
  const dir = normalizeUnicode(dirName).trim();
  const song = normalizeUnicode(songName).trim();
  if (!dir) return "";

  const dashPositions: number[] = [];
  for (let i = 0; i < dir.length; i++) {
    if (DASH_RE.test(dir[i]!)) dashPositions.push(i);
  }
  if (!dashPositions.length) return "";

  const songLower = song.toLocaleLowerCase();
  const songStem = stemName(song).toLocaleLowerCase();

  if (songLower) {
    for (const pos of dashPositions) {
      const left = dir.slice(0, pos).trim();
      const right = dir.slice(pos + 1).trim();
      if (right.toLocaleLowerCase() === songLower && left) return left;
    }
    for (const pos of dashPositions) {
      const left = dir.slice(0, pos).trim();
      const right = dir.slice(pos + 1).trim();
      if (left.toLocaleLowerCase() === songLower && right) return right;
    }
  }

  if (songStem) {
    for (const pos of dashPositions) {
      const left = dir.slice(0, pos).trim();
      const right = dir.slice(pos + 1).trim();
      if (stemName(right).toLocaleLowerCase() === songStem && left) return left;
    }
    for (const pos of dashPositions) {
      const left = dir.slice(0, pos).trim();
      const right = dir.slice(pos + 1).trim();
      if (stemName(left).toLocaleLowerCase() === songStem && right) return right;
    }
  }

  // 快手物料默认命名习惯为「歌手-歌名」：回退取首个分隔符左侧。
  return dir.slice(0, dashPositions[0]!).trim();
}

/** 选出播放器截图：严格排除「封面/cover」图片，优先按歌名精确/词干匹配。 */
export function pickPlayerScreenshot(
  images: File[],
  songName: string,
  singleAudio: boolean,
): File | undefined {
  const candidates = [...images]
    .filter(file => !COVER_NAME_RE.test(stripExt(file.name)))
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }));
  if (!candidates.length) return undefined;

  const songLower = normalizeUnicode(songName).trim().toLocaleLowerCase();
  const exact = candidates.find(file => stripExt(file.name).toLocaleLowerCase() === songLower);
  if (exact) return exact;

  const songStem = stemName(songName).toLocaleLowerCase();
  if (songStem) {
    const byStem = candidates.find(file => stemName(file.name).toLocaleLowerCase() === songStem);
    if (byStem) return byStem;
  }

  if (singleAudio) {
    const byHint = candidates.find(file => /截图|播放器|screenshot/i.test(file.name));
    if (byHint) return byHint;
    if (candidates.length === 1) return candidates[0];
  }
  return undefined;
}

/** 选出歌词文件：优先按歌名精确/词干匹配，单曲目录仅有 1 份歌词时直接匹配。 */
export function pickLyricFile(
  lyrics: File[],
  songName: string,
  singleAudio: boolean,
): File | undefined {
  const candidates = [...lyrics].sort((a, b) =>
    a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true }),
  );
  if (!candidates.length) return undefined;

  const songLower = normalizeUnicode(songName).trim().toLocaleLowerCase();
  const exact = candidates.find(file => stripExt(file.name).toLocaleLowerCase() === songLower);
  if (exact) return exact;

  const songStem = stemName(songName).toLocaleLowerCase();
  if (songStem) {
    const byStem = candidates.find(file => stemName(file.name).toLocaleLowerCase() === songStem);
    if (byStem) return byStem;
  }

  if (singleAudio && candidates.length === 1) return candidates[0];
  return undefined;
}

function projectOrderKey(dirPath: string): { base: string; tempo: number; dirPath: string } {
  const dirName = dirPath.split("/").at(-1) || dirPath;
  return {
    base: stemName(dirName).toLocaleLowerCase(),
    tempo: TEMPO_RE.test(dirName) ? 1 : 0,
    dirPath,
  };
}

/** 按最小歌曲目录分组（忽略系统元数据），原版排在变速版之前。 */
export function partitionBatchProjects(files: File[]): File[][] {
  const groups = new Map<string, File[]>();
  for (const file of files) {
    const path = relPath(file);
    if (IGNORED_PATH_RE.test(path)) continue;
    const parts = path.split("/").filter(Boolean);
    const dirPath = parts.slice(0, -1).join("/") || "__root__";
    const group = groups.get(dirPath) ?? [];
    group.push(file);
    groups.set(dirPath, group);
  }

  const audioGroups = [...groups.entries()]
    .filter(([, groupFiles]) =>
      groupFiles.some(file => AUDIO_EXT.test(file.name) || UNSUPPORTED_AUDIO_EXT.test(file.name)),
    )
    .sort(([aPath], [bPath]) => {
      const a = projectOrderKey(aPath);
      const b = projectOrderKey(bPath);
      const baseCmp = a.base.localeCompare(b.base, "zh-Hans-CN", { numeric: true });
      if (baseCmp !== 0) return baseCmp;
      if (a.tempo !== b.tempo) return a.tempo - b.tempo;
      return a.dirPath.localeCompare(b.dirPath, "zh-Hans-CN", { numeric: true });
    });

  return audioGroups.map(([, groupFiles]) => groupFiles);
}

/** 解析一组文件为快手词曲上传队列，仅保留需要的音频、截图和歌词文件。 */
export function parseBatchJobs(input: ParseBatchInput): PublishQueueItem[] {
  const { files, textByRelPath, uploadType = "词曲作品" } = input;
  if (!files.length) return [];

  const groups = new Map<string, File[]>();
  for (const file of files) {
    const path = relPath(file);
    if (IGNORED_PATH_RE.test(path)) continue;
    const parts = path.split("/").filter(Boolean);
    const dirPath = parts.slice(0, -1).join("/") || "__root__";
    const group = groups.get(dirPath) ?? [];
    group.push(file);
    groups.set(dirPath, group);
  }

  const items: PublishQueueItem[] = [];
  const sortedDirs = [...groups.keys()].sort((aPath, bPath) => {
    const a = projectOrderKey(aPath);
    const b = projectOrderKey(bPath);
    const baseCmp = a.base.localeCompare(b.base, "zh-Hans-CN", { numeric: true });
    if (baseCmp !== 0) return baseCmp;
    if (a.tempo !== b.tempo) return a.tempo - b.tempo;
    return a.dirPath.localeCompare(b.dirPath, "zh-Hans-CN", { numeric: true });
  });

  for (const dirPath of sortedDirs) {
    const groupFiles = groups.get(dirPath)!;
    const audios = groupFiles
      .filter(file => AUDIO_EXT.test(file.name))
      .sort((a, b) => {
        const tempoCmp = Number(TEMPO_RE.test(a.name)) - Number(TEMPO_RE.test(b.name));
        if (tempoCmp !== 0) return tempoCmp;
        return a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true });
      });
    const unsupportedAudios = groupFiles.filter(file => UNSUPPORTED_AUDIO_EXT.test(file.name));
    if (!audios.length) {
      if (unsupportedAudios.length) {
        throw new Error(`音频仅支持 mp3 / wav 格式，不支持：${unsupportedAudios.map(f => f.name).join("、")}`);
      }
      continue;
    }

    const dirName = dirPath === "__root__" ? "" : (dirPath.split("/").at(-1) ?? "");
    const images = groupFiles.filter(file => IMG_EXT.test(file.name));
    const lyrics = groupFiles.filter(file => LYRIC_EXT.test(file.name));
    const singleAudio = audios.length === 1;

    for (const audio of audios) {
      const songName = stripExt(audio.name);
      const actor = extractSingerFromDir(dirName, songName);
      const screenshot = pickPlayerScreenshot(images, songName, singleAudio);
      const lyric = pickLyricFile(lyrics, songName, singleAudio);
      const lyricText = lyric ? (textByRelPath[relPath(lyric)] ?? "") : "";
      const credits = parseCredits(lyricText);

      const itemFiles: File[] = [audio];
      const audioFileIndex = 0;
      let screenshotFileIndex = -1;
      if (screenshot) {
        screenshotFileIndex = itemFiles.length;
        itemFiles.push(screenshot);
      }
      let lyricFileIndex = -1;
      if (lyric) {
        lyricFileIndex = itemFiles.length;
        itemFiles.push(lyric);
      }

      const job: CompositionJob = {
        uploadType,
        musicName: songName,
        actor,
        lyricist: credits.lyricist ?? "",
        composer: credits.composer ?? "",
        audiovisualOwner: "",
        screenshotFile: screenshot ? normalizeUnicode(screenshot.name) : "",
        screenshotFileIndex,
        audioFile: normalizeUnicode(audio.name),
        audioFileIndex,
        lyricFile: lyric ? normalizeUnicode(lyric.name) : "",
        lyricFileIndex,
        lyricCharCount: lyricText.trim().length,
      };

      items.push({
        id: JSON.stringify([dirPath, normalizeUnicode(audio.name)]),
        dirName: dirName || songName,
        files: itemFiles,
        job,
        status: "pending",
      });
    }
  }

  return items;
}

/** webkitdirectory 下 File 的相对路径；普通 file input 无则退回文件名，并统一为 NFC。 */
export function relPath(file: File): string {
  const wp = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  return normalizeUnicode((wp || file.name).replaceAll("\\", "/"));
}

/** 在 content script 世界恢复目录相对路径（用于端到端自动化）。 */
export function applyRelativePaths(files: File[], relativePaths: string[]): File[] {
  files.forEach((file, index) => {
    const relativePath = relativePaths[index];
    if (!relativePath) return;
    Object.defineProperty(file, "webkitRelativePath", {
      configurable: true,
      value: normalizeUnicode(relativePath.replaceAll("\\", "/")),
    });
  });
  return files;
}
