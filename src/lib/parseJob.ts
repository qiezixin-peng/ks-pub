// parseJob.ts — 把用户拖入/选择的本地物料文件夹解析为快手词曲上传队列（PublishQueueItem[]）。
// 纯函数，无 DOM 依赖，可单测。

import { cleanCreditValue, lookupCreditTable, type CreditTableIndex } from "./credit-table.ts";
import type { CompositionJob, PublishQueueItem, UploadType } from "./types.ts";

export interface ParseBatchInput {
  files: File[];
  textByRelPath: Record<string, string>;
  uploadType?: UploadType;
  creditTable?: CreditTableIndex | null;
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
export const ZH_COLLATOR = new Intl.Collator("zh-Hans-CN", { numeric: true });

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

/** 仅剥离变速/版本后缀，不误伤名字中的点号（如歌手名「晚安.wav」）或整首歌名（如「Speed Up」）。 */
function stripTempoSuffix(text: string): string {
  const base = normalizeUnicode(text).trim();
  const noParen =
    base.replace(/[（(][^（）()]*(?:版|\d+(?:\.\d+)?x|倍速|speed)[^（）()]*[）)]/gi, "").trim() || base;
  const noTail = noParen
    .replace(/[\s_]+(?:加速版|降速版|减速版|加快速度|减慢速度|慢速|慢版|快版|加速|降速|减速|\d+(?:\.\d+)?x|speed\s*(?:up|down))\s*$/gi, "")
    .trim();
  return noTail || noParen;
}

/** 去掉扩展名及变速/版本后缀，用于匹配原曲与变速版或截图/歌词配对。 */
export function stemName(fileName: string): string {
  return stripTempoSuffix(stripExt(fileName));
}

function findDashPositions(text: string): number[] {
  const positions: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (DASH_RE.test(text[i]!)) positions.push(i);
  }
  return positions;
}

function matchDashSide(
  text: string,
  targets: string[],
): { left: string; right: string; matchedSide: "left" | "right" } | null {
  const dashPositions = findDashPositions(text);
  if (!dashPositions.length) return null;

  const normalized = targets.map(t => normalizeUnicode(t).trim()).filter(Boolean);
  const exactSet = new Set(normalized.map(t => t.toLocaleLowerCase()));
  const stemSet = new Set(normalized.map(t => stripTempoSuffix(t).toLocaleLowerCase()).filter(Boolean));

  const tryMatch = (useStem: boolean) => {
    const set = useStem ? stemSet : exactSet;
    const norm = (s: string) => (useStem ? stripTempoSuffix(s) : s).toLocaleLowerCase();
    for (const pos of dashPositions) {
      const left = text.slice(0, pos).trim();
      const right = text.slice(pos + 1).trim();
      if (left && set.has(norm(right))) return { left, right, matchedSide: "right" as const };
    }
    for (const pos of dashPositions) {
      const left = text.slice(0, pos).trim();
      const right = text.slice(pos + 1).trim();
      if (right && set.has(norm(left))) return { left, right, matchedSide: "left" as const };
    }
    return null;
  };

  return tryMatch(false) ?? tryMatch(true);
}

/**
 * 从目录名提取歌手名。
 * 优先按 `歌手-歌名` 精确/词干后缀匹配，兼容 `歌名-歌手` 与含连字符的歌名。
 */
export function extractSingerFromDir(dirName: string, songName: string): string {
  const dir = normalizeUnicode(dirName).trim();
  const dashPositions = findDashPositions(dir);
  if (!dashPositions.length) return "";

  const matched = matchDashSide(dir, [songName]);
  if (matched) return matched.matchedSide === "right" ? matched.left : matched.right;

  // 快手物料默认命名习惯为「歌手-歌名」：回退取首个分隔符左侧。
  return dir.slice(0, dashPositions[0]!).trim();
}

/** 联合文件夹名、音频文件名与非封面截图文件名解析歌名与歌手，兼容「歌手-歌名.mp3」命名。 */
export function resolveSongAndActor(
  dirName: string,
  rawAudioName: string,
  hintSongStems: string[] = [],
): { songName: string; actor: string } {
  const dir = normalizeUnicode(dirName).trim();
  const raw = normalizeUnicode(rawAudioName).trim();
  if (!raw) return { songName: "", actor: extractSingerFromDir(dir, "") };

  const rawSameAsDir = Boolean(dir && raw.toLocaleLowerCase() === dir.toLocaleLowerCase());
  const dirMatchedRaw = dir && !rawSameAsDir ? matchDashSide(dir, [raw]) : null;
  if (dirMatchedRaw) {
    return {
      songName: raw,
      actor: dirMatchedRaw.matchedSide === "right" ? dirMatchedRaw.left : dirMatchedRaw.right,
    };
  }

  let actor = "";
  if (dir) {
    const dirMatchedHint = hintSongStems.length ? matchDashSide(dir, hintSongStems) : null;
    if (dirMatchedHint) {
      actor = dirMatchedHint.matchedSide === "right" ? dirMatchedHint.left : dirMatchedHint.right;
    } else {
      const dirDashes = findDashPositions(dir);
      if (dirDashes.length) actor = dir.slice(0, dirDashes[0]!).trim();
    }
  }

  if (actor) {
    const rawMatchedActor = matchDashSide(raw, [actor]);
    if (rawMatchedActor) {
      return {
        songName: rawMatchedActor.matchedSide === "left" ? rawMatchedActor.right : rawMatchedActor.left,
        actor,
      };
    }
    return { songName: raw, actor };
  }

  const rawDashes = findDashPositions(raw);
  if (!rawDashes.length) return { songName: raw, actor: "" };

  const rawMatchedHint = matchDashSide(raw, [...(dir ? [dir] : []), ...hintSongStems]);
  if (rawMatchedHint) {
    if (dir && rawMatchedHint.left.toLocaleLowerCase() === dir.toLocaleLowerCase()) {
      return { songName: rawMatchedHint.right, actor: rawMatchedHint.left };
    }
    return rawMatchedHint.matchedSide === "right"
      ? { songName: rawMatchedHint.right, actor: rawMatchedHint.left }
      : { songName: rawMatchedHint.left, actor: rawMatchedHint.right };
  }

  const firstDash = rawDashes[0]!;
  return {
    actor: raw.slice(0, firstDash).trim(),
    songName: raw.slice(firstDash + 1).trim() || raw,
  };
}

function matchByCandidateNames(
  candidates: File[],
  candidateNames: string[],
): File | undefined {
  const names = candidateNames.map(n => normalizeUnicode(n).trim()).filter(Boolean);
  for (const name of names) {
    const lower = name.toLocaleLowerCase();
    const exact = candidates.find(file => stripExt(file.name).toLocaleLowerCase() === lower);
    if (exact) return exact;
  }
  for (const name of names) {
    const stem = stripTempoSuffix(name).toLocaleLowerCase();
    if (!stem) continue;
    const byStem = candidates.find(file => stemName(file.name).toLocaleLowerCase() === stem);
    if (byStem) return byStem;
  }
  return undefined;
}

/** 选出播放器截图：严格排除「封面/cover」图片，优先按歌名精确/词干匹配。 */
export function pickPlayerScreenshot(
  images: File[],
  songName: string,
  singleAudio: boolean,
  aliases: string[] = [],
): File | undefined {
  const candidates = [...images]
    .filter(file => !COVER_NAME_RE.test(stripExt(file.name)))
    .sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));
  if (!candidates.length) return undefined;

  const matched = matchByCandidateNames(candidates, [songName, ...aliases]);
  if (matched) return matched;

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
  aliases: string[] = [],
): File | undefined {
  const candidates = [...lyrics].sort((a, b) => ZH_COLLATOR.compare(a.name, b.name));
  if (!candidates.length) return undefined;

  const matched = matchByCandidateNames(candidates, [songName, ...aliases]);
  if (matched) return matched;

  if (singleAudio && candidates.length === 1) return candidates[0];
  return undefined;
}

export interface ProjectOrderKey {
  base: string;
  tempo: number;
  dirPath: string;
}

export function projectOrderKey(dirPath: string): ProjectOrderKey {
  const dirName = dirPath.split("/").at(-1) || dirPath;
  return {
    base: stemName(dirName).toLocaleLowerCase(),
    tempo: TEMPO_RE.test(dirName) ? 1 : 0,
    dirPath,
  };
}

export function compareProjectOrderKeys(a: ProjectOrderKey, b: ProjectOrderKey): number {
  const baseCmp = ZH_COLLATOR.compare(a.base, b.base);
  if (baseCmp !== 0) return baseCmp;
  if (a.tempo !== b.tempo) return a.tempo - b.tempo;
  return ZH_COLLATOR.compare(a.dirPath, b.dirPath);
}

export function compareProjectPaths(aPath: string, bPath: string): number {
  return compareProjectOrderKeys(projectOrderKey(aPath), projectOrderKey(bPath));
}

/** 预计算排序键的 Schwartzian transform，避免 9,000+ 目录排序时重复执行正则与区域比较。 */
export function sortProjectPaths(paths: string[]): string[] {
  return paths
    .map(dirPath => ({ dirPath, key: projectOrderKey(dirPath) }))
    .sort((a, b) => compareProjectOrderKeys(a.key, b.key))
    .map(entry => entry.dirPath);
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

  return [...groups.entries()]
    .filter(([, groupFiles]) =>
      groupFiles.some(file => AUDIO_EXT.test(file.name) || UNSUPPORTED_AUDIO_EXT.test(file.name)),
    )
    .map(([dirPath, groupFiles]) => ({ key: projectOrderKey(dirPath), groupFiles }))
    .sort((a, b) => compareProjectOrderKeys(a.key, b.key))
    .map(entry => entry.groupFiles);
}

/** 按「表格 > 歌词 > 默认/」重算单首作品词曲署名，供首次入队与补导/替换表格复用。 */
export function applyCreditTableToJob(
  job: CompositionJob,
  creditTable: CreditTableIndex | null | undefined,
): boolean {
  const hit = lookupCreditTable(creditTable, job.musicName, job.actor);
  const txtLyric =
    job.txtLyricist !== undefined
      ? cleanCreditValue(job.txtLyricist)
      : job.creditSource === "歌词"
        ? cleanCreditValue(job.lyricist)
        : "";
  const txtComp =
    job.txtComposer !== undefined
      ? cleanCreditValue(job.txtComposer)
      : job.creditSource === "歌词"
        ? cleanCreditValue(job.composer)
        : "";
  const pick = (fromTable: string | undefined, fromTxt: string) => {
    if (fromTable) return { value: fromTable, src: "表格" };
    if (fromTxt) return { value: fromTxt, src: "歌词" };
    return { value: "/", src: "默认/" };
  };
  const lyricistRes = job.uploadType === "曲作品" ? null : pick(hit?.lyricist, txtLyric);
  const composerRes = job.uploadType === "词作品" ? null : pick(hit?.composer, txtComp);
  const nextLyricist = lyricistRes?.value ?? "";
  const nextComposer = composerRes?.value ?? "";
  const nextAudiovisualOwner = cleanCreditValue(hit?.audiovisualOwner);
  const nextTableMatched = creditTable ? Boolean(hit) : undefined;
  const nextSource = [...new Set([lyricistRes?.src, composerRes?.src].filter(Boolean))].join("+");
  const changed =
    job.lyricist !== nextLyricist ||
    job.composer !== nextComposer ||
    job.audiovisualOwner !== nextAudiovisualOwner ||
    job.tableMatched !== nextTableMatched ||
    (job.creditSource ?? "") !== nextSource;
  job.lyricist = nextLyricist;
  job.composer = nextComposer;
  job.audiovisualOwner = nextAudiovisualOwner;
  job.tableMatched = nextTableMatched;
  job.creditSource = nextSource;
  return changed;
}

/** 解析一组文件为快手词曲上传队列，仅保留需要的音频、截图和歌词文件。 */
export function parseBatchJobs(input: ParseBatchInput): PublishQueueItem[] {
  const { files, textByRelPath, uploadType = "词曲作品", creditTable } = input;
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
  const sortedDirs = sortProjectPaths([...groups.keys()]);

  for (const dirPath of sortedDirs) {
    const groupFiles = groups.get(dirPath)!;
    const audios = groupFiles
      .filter(file => AUDIO_EXT.test(file.name))
      .sort((a, b) => {
        const tempoCmp = Number(TEMPO_RE.test(a.name)) - Number(TEMPO_RE.test(b.name));
        if (tempoCmp !== 0) return tempoCmp;
        return ZH_COLLATOR.compare(a.name, b.name);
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
    const nonCoverImageStems = images
      .map(file => stripExt(file.name))
      .filter(name => !COVER_NAME_RE.test(name));
    const lyrics = groupFiles.filter(file => LYRIC_EXT.test(file.name));
    const singleAudio = audios.length === 1;

    for (const audio of audios) {
      const rawAudioName = stripExt(audio.name);
      const { songName, actor } = resolveSongAndActor(dirName, rawAudioName, nonCoverImageStems);
      const aliases = rawAudioName !== songName ? [rawAudioName] : [];
      const screenshot = pickPlayerScreenshot(images, songName, singleAudio, aliases);
      const lyric = pickLyricFile(lyrics, songName, singleAudio, aliases);
      const lyricText = lyric ? (textByRelPath[relPath(lyric)] ?? "") : "";
      const credits = parseCredits(lyricText);
      const txtLyricist = cleanCreditValue(credits.lyricist) || undefined;
      const txtComposer = cleanCreditValue(credits.composer) || undefined;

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
        lyricist: "",
        composer: "",
        creditSource: "",
        audiovisualOwner: "",
        screenshotFile: screenshot ? normalizeUnicode(screenshot.name) : "",
        screenshotFileIndex,
        audioFile: normalizeUnicode(audio.name),
        audioFileIndex,
        lyricFile: lyric ? normalizeUnicode(lyric.name) : "",
        lyricFileIndex,
        lyricCharCount: lyricText.trim().length,
        ...(txtLyricist ? { txtLyricist } : {}),
        ...(txtComposer ? { txtComposer } : {}),
      };
      applyCreditTableToJob(job, creditTable);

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
