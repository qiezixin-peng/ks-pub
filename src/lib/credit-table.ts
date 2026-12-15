// credit-table.ts — 零外部依赖解析 .xlsx 物料表格，并按 歌名+版本/歌手 索引词作者与曲作者（Chrome 111+ / Node 通用）。

export const TABLE_EXT = /\.xlsx$/i;
export const LEGACY_XLS_EXT = /\.xls$/i;

export interface CreditEntry {
  lyricist: string;
  composer: string;
  audiovisualOwner?: string;
}

function buildEntry(lyricist: string, composer: string, audiovisualOwner = ""): CreditEntry {
  return audiovisualOwner ? { lyricist, composer, audiovisualOwner } : { lyricist, composer };
}

export interface CreditTableIndex {
  fileNames: string[];
  rowCount: number;
  updatedAt: number;
  hasAudiovisualOwnerCol?: boolean;
  audiovisualOwnerRowCount?: number;
  byArtistFullTitle: Record<string, CreditEntry>;
  byArtistBaseTitle: Record<string, CreditEntry>;
  byFullTitle: Record<string, CreditEntry | null>;
  byBaseTitle: Record<string, CreditEntry | null>;
}

interface ZipEntryMeta {
  method: number;
  compSize: number;
  localOff: number;
}

const PLACEHOLDER_CREDIT_RE = /^(?:\/|-+|—+|–+|无|暂无|n\/a|na|null|none)$/i;

/** 规范化词/曲作者字段：过滤 `/`、`无`、`暂无` 等占位符；有实值时合并换行为 `/` 分隔。 */
export function cleanCreditValue(raw: string | null | undefined): string {
  const s = (raw ?? "")
    .normalize("NFC")
    .replace(/\r\n|\r|\n/g, "/")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || PLACEHOLDER_CREDIT_RE.test(s)) return "";
  return s;
}

/** 统一中英文括号与 Windows 文件名替代全角符号，用于文件夹名/歌名与表格匹配。 */
export function normalizeMatchKey(text: string): string {
  return text
    .normalize("NFC")
    .trim()
    .replace(/\(/g, "（")
    .replace(/\)/g, "）")
    .replace(/:/g, "：")
    .replace(/\?/g, "？")
    .replace(/"/g, "”")
    .replace(/[\\/*<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase();
}

function stripBaseTitle(title: string): string {
  return title
    .normalize("NFC")
    .replace(/(?:[（(][^（）()]*[）)])+\s*$/g, "")
    .replace(/[\s_-]*(?:加速版|降速版|减速版|加快速度|减慢速度|慢速|慢版|快版|加速|降速|减速|\d+(?:\.\d+)?x|speed\s*(?:up|down))\s*$/gi, "")
    .trim();
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/_x000[dDaA9]_/g, "\n")
    .replace(/&(#x[\da-fA-F]+|#\d+|lt|gt|quot|apos|amp);/g, (_m, ent: string) => {
      switch (ent) {
        case "lt": return "<";
        case "gt": return ">";
        case "quot": return '"';
        case "apos": return "'";
        case "amp": return "&";
        default: {
          const code = ent.startsWith("#x") || ent.startsWith("#X")
            ? parseInt(ent.slice(2), 16)
            : parseInt(ent.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : "";
        }
      }
    });
}

function readZipCentralDirectory(bytes: Uint8Array): Map<string, ZipEntryMeta> {
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error("暂不支持旧版 .xls 二进制格式，请用 Excel / WPS 另存为 .xlsx 后再导入");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const minOff = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOff; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("无效的 .xlsx 文件（未找到 ZIP 目录结构）");

  const cdCount = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntryMeta>();

  for (let i = 0; i < cdCount; i++) {
    if (off + 46 > bytes.length || dv.getUint32(off, true) !== 0x02014b50) {
      throw new Error("无效的 .xlsx 文件（ZIP 目录项损坏）");
    }
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = decoder.decode(bytes.subarray(off + 46, off + 46 + nameLen)).toLowerCase();
    entries.set(name, { method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryText(bytes: Uint8Array, meta: ZipEntryMeta): Promise<string> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nameLen = dv.getUint16(meta.localOff + 26, true);
  const extraLen = dv.getUint16(meta.localOff + 28, true);
  const start = meta.localOff + 30 + nameLen + extraLen;
  const slice = bytes.subarray(start, start + meta.compSize);
  if (meta.method === 0) return new TextDecoder("utf-8").decode(slice);
  if (meta.method === 8) {
    const stream = new Blob([slice as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  }
  throw new Error(`不支持的 .xlsx ZIP 压缩方式 (${meta.method})`);
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  for (let m; (m = siRe.exec(xml)); ) {
    const body = m[1]!.replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, "");
    let text = "";
    tRe.lastIndex = 0;
    for (let tm; (tm = tRe.exec(body)); ) text += tm[1]!;
    out.push(decodeXmlEntities(text));
  }
  return out;
}

function colIndexFromRef(ref: string): number {
  let idx = 0;
  for (let i = 0; i < ref.length; i++) {
    const code = ref.charCodeAt(i);
    if (code >= 65 && code <= 90) idx = idx * 26 + (code - 64);
    else if (code >= 97 && code <= 122) idx = idx * 26 + (code - 96);
    else break;
  }
  return idx - 1;
}

function resolveSheetPaths(wbXml: string, relsXml: string, available: Iterable<string>): string[] {
  const relMap = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)/g)) {
    const attrs = m[1]!;
    const id = attrs.match(/\bId="([^"]+)"/)?.[1];
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      const clean = target.replace(/^\/+/, "");
      relMap.set(id, (clean.startsWith("xl/") ? clean : `xl/${clean}`).toLowerCase());
    }
  }
  const paths: string[] = [];
  for (const m of wbXml.matchAll(/<sheet\b([^>]*)/g)) {
    const rid = m[1]!.match(/\br:id="([^"]+)"/)?.[1];
    const path = rid ? relMap.get(rid) : undefined;
    if (path) paths.push(path);
  }
  if (paths.length) return paths;
  return [...available].filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p)).sort();
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;

  for (let rm; (rm = rowRe.exec(xml)); ) {
    const cells: string[] = [];
    let nextCol = 0;
    cellRe.lastIndex = 0;
    for (let cm; (cm = cellRe.exec(rm[1]!)); ) {
      const attrs = cm[1]!;
      const body = cm[2] ?? "";
      const ref = attrs.match(/\br="([^"]+)"/)?.[1];
      const col = ref ? colIndexFromRef(ref) : nextCol;
      if (col < 0) continue;
      nextCol = col + 1;
      const type = attrs.match(/\bt="([^"]+)"/)?.[1] ?? "";
      let value = "";
      if (type === "s") {
        const idx = Number(body.match(/<v>([^<]*)<\/v>/)?.[1] ?? "-1");
        value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "";
      } else if (type === "inlineStr") {
        tRe.lastIndex = 0;
        for (let tm; (tm = tRe.exec(body)); ) value += tm[1]!;
        value = decodeXmlEntities(value);
      } else {
        const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        if (raw != null) value = decodeXmlEntities(raw);
      }
      if (value) cells[col] = value;
    }
    if (cells.length) rows.push(cells);
  }
  return rows;
}

interface SheetCols {
  headerRowIdx: number;
  titleCol: number;
  versionCol: number;
  artistCol: number;
  albumArtistCol: number;
  lyricistCol: number;
  composerCol: number;
  audiovisualOwnerCol: number;
}

function detectColumns(rows: string[][]): SheetCols | null {
  const normH = (s: string) =>
    s.normalize("NFC").replace(/^\*/, "").replace(/[（(]\s*(?:必填|选填[^）)]*)\s*[）)]/g, "").replace(/\s+/g, "").toLowerCase();

  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const row = rows[r]!;
    let titleCol = -1;
    let lyricistCol = -1;
    let composerCol = -1;
    let audiovisualOwnerCol = -1;
    const artistCols: number[] = [];
    const versionCols: number[] = [];

    for (let c = 0; c < row.length; c++) {
      const label = normH(row[c] ?? "");
      if (!label) continue;
      if (titleCol < 0 && ["单曲名", "歌曲名", "歌曲名称", "歌曲标题", "曲名", "歌名", "作品名称", "title"].includes(label)) {
        titleCol = c;
      } else if (lyricistCol < 0 && !label.includes("比例") && !label.includes("真实") && ["词作者", "作词", "词作者名称", "填词", "lyricist"].includes(label)) {
        lyricistCol = c;
      } else if (composerCol < 0 && !label.includes("比例") && !label.includes("真实") && ["曲作者", "作曲", "曲作者名称", "谱曲", "composer"].includes(label)) {
        composerCol = c;
      } else if (audiovisualOwnerCol < 0 && !label.includes("比例") && !label.includes("真实") && ["录音录像创作者", "录音录像制作者", "录音录像权人", "录音制作者", "录音录像", "audiovisualowner"].includes(label)) {
        audiovisualOwnerCol = c;
      } else if (["主要艺人", "艺人名", "歌手名", "歌手", "表演者", "艺人", "artist"].includes(label)) {
        artistCols.push(c);
      } else if (["版本", "歌曲版本", "单曲版本", "version"].includes(label)) {
        versionCols.push(c);
      }
    }

    if (titleCol >= 0 && (lyricistCol >= 0 || composerCol >= 0 || audiovisualOwnerCol >= 0)) {
      const trackArtist = artistCols.find((c) => c > titleCol);
      const albumArtist = artistCols.find((c) => c < titleCol);
      return {
        headerRowIdx: r,
        titleCol,
        versionCol: versionCols.find((c) => c > titleCol) ?? -1,
        artistCol: trackArtist ?? artistCols[0] ?? -1,
        albumArtistCol: trackArtist != null ? (albumArtist ?? -1) : -1,
        lyricistCol,
        composerCol,
        audiovisualOwnerCol,
      };
    }
  }
  return null;
}

function mergePreferMore(existing: CreditEntry | undefined, next: CreditEntry): CreditEntry {
  if (!existing) return next;
  const exScore = Number(Boolean(existing.lyricist)) + Number(Boolean(existing.composer)) + Number(Boolean(existing.audiovisualOwner));
  const nxScore = Number(Boolean(next.lyricist)) + Number(Boolean(next.composer)) + Number(Boolean(next.audiovisualOwner));
  const primary = nxScore > exScore ? next : existing;
  const fallback = primary === next ? existing : next;
  return buildEntry(
    primary.lyricist || fallback.lyricist,
    primary.composer || fallback.composer,
    primary.audiovisualOwner || fallback.audiovisualOwner || "",
  );
}

function putTitleIndex(map: Record<string, CreditEntry | null>, key: string, entry: CreditEntry): void {
  if (!key) return;
  if (!(key in map)) { map[key] = entry; return; }
  const prev = map[key];
  if (!prev) return;
  const conflictL = Boolean(prev.lyricist && entry.lyricist && prev.lyricist !== entry.lyricist);
  const conflictC = Boolean(prev.composer && entry.composer && prev.composer !== entry.composer);
  if (conflictL || conflictC) { map[key] = null; return; }
  const conflictA = Boolean(prev.audiovisualOwner && entry.audiovisualOwner && prev.audiovisualOwner !== entry.audiovisualOwner);
  const nextA = conflictA ? "" : (prev.audiovisualOwner || entry.audiovisualOwner || "");
  map[key] = buildEntry(prev.lyricist || entry.lyricist, prev.composer || entry.composer, nextA);
}

function emptyIndex(fileNames: string[]): CreditTableIndex {
  return {
    fileNames, rowCount: 0, updatedAt: Date.now(),
    hasAudiovisualOwnerCol: false, audiovisualOwnerRowCount: 0,
    byArtistFullTitle: {}, byArtistBaseTitle: {}, byFullTitle: {}, byBaseTitle: {},
  };
}

function addEntryToIndex(
  index: CreditTableIndex,
  title: string,
  version: string,
  artists: string[],
  entry: CreditEntry,
): void {
  const cleanTitle = title.normalize("NFC").trim();
  if (!cleanTitle) return;
  const cleanVer = version.normalize("NFC").trim();
  const fullTitle = cleanVer && !cleanTitle.endsWith(`（${cleanVer}）`) && !cleanTitle.endsWith(`(${cleanVer})`)
    ? `${cleanTitle}（${cleanVer}）`
    : cleanTitle;

  const fullKey = normalizeMatchKey(fullTitle);
  const baseKey = normalizeMatchKey(stripBaseTitle(cleanTitle) || cleanTitle);
  index.rowCount++;

  for (const artist of artists) {
    const artistKey = normalizeMatchKey(artist);
    if (!artistKey) continue;
    const kf = `${artistKey}||${fullKey}`;
    index.byArtistFullTitle[kf] = mergePreferMore(index.byArtistFullTitle[kf], entry);
    const kb = `${artistKey}||${baseKey}`;
    index.byArtistBaseTitle[kb] = mergePreferMore(index.byArtistBaseTitle[kb], entry);
  }
  putTitleIndex(index.byFullTitle, fullKey, entry);
  putTitleIndex(index.byBaseTitle, baseKey, entry);
}

/** 解析单个 .xlsx 文件二进制内容并构建词曲作者查询索引。 */
export async function parseCreditTableBuffer(buffer: ArrayBuffer, fileName: string): Promise<CreditTableIndex> {
  const bytes = new Uint8Array(buffer);
  const entries = readZipCentralDirectory(bytes);
  const ssMeta = entries.get("xl/sharedstrings.xml");
  const sharedStrings = ssMeta ? parseSharedStrings(await readZipEntryText(bytes, ssMeta)) : [];
  const wbMeta = entries.get("xl/workbook.xml");
  const relsMeta = entries.get("xl/_rels/workbook.xml.rels");
  const wbXml = wbMeta ? await readZipEntryText(bytes, wbMeta) : "";
  const relsXml = relsMeta ? await readZipEntryText(bytes, relsMeta) : "";
  const sheetPaths = resolveSheetPaths(wbXml, relsXml, entries.keys());
  if (!sheetPaths.length) throw new Error(`表格「${fileName}」中未找到工作表`);

  const index = emptyIndex([fileName]);
  for (const sheetPath of sheetPaths) {
    const meta = entries.get(sheetPath);
    if (!meta) continue;
    const rows = parseWorksheetRows(await readZipEntryText(bytes, meta), sharedStrings);
    const cols = detectColumns(rows);
    if (!cols) continue;
    if (cols.audiovisualOwnerCol >= 0) index.hasAudiovisualOwnerCol = true;

    for (let r = cols.headerRowIdx + 1; r < rows.length; r++) {
      const row = rows[r]!;
      const title = row[cols.titleCol] ?? "";
      if (!title.trim()) continue;
      const version = cols.versionCol >= 0 ? (row[cols.versionCol] ?? "") : "";
      const artist = cols.artistCol >= 0 ? (row[cols.artistCol] ?? "").trim() : "";
      const albumArtist = cols.albumArtistCol >= 0 ? (row[cols.albumArtistCol] ?? "").trim() : "";
      const artists = [...new Set([artist, albumArtist].filter(Boolean))];
      const lyricist = cols.lyricistCol >= 0 ? cleanCreditValue(row[cols.lyricistCol]) : "";
      const composer = cols.composerCol >= 0 ? cleanCreditValue(row[cols.composerCol]) : "";
      const audiovisualOwner = cols.audiovisualOwnerCol >= 0 ? cleanCreditValue(row[cols.audiovisualOwnerCol]) : "";
      if (audiovisualOwner) index.audiovisualOwnerRowCount = (index.audiovisualOwnerRowCount ?? 0) + 1;
      addEntryToIndex(index, title, version, artists, buildEntry(lyricist, composer, audiovisualOwner));
    }
  }
  return index;
}

/** 读取并合并一个或多个 .xlsx 文件为统一词曲作者查询表。 */
export async function parseCreditTableFiles(files: File[]): Promise<CreditTableIndex> {
  const parsed: CreditTableIndex[] = [];
  for (const file of files) {
    if (LEGACY_XLS_EXT.test(file.name) && !TABLE_EXT.test(file.name)) {
      throw new Error(`「${file.name}」为旧版 .xls 格式，请另存为 .xlsx 后再导入`);
    }
    if (!TABLE_EXT.test(file.name)) continue;
    parsed.push(await parseCreditTableBuffer(await file.arrayBuffer(), file.name));
  }
  if (!parsed.length) throw new Error("未选择有效的 .xlsx 表格文件");

  const merged = emptyIndex([...new Set(parsed.flatMap((t) => t.fileNames))]);
  for (const item of parsed) {
    merged.rowCount += item.rowCount;
    if (item.hasAudiovisualOwnerCol) merged.hasAudiovisualOwnerCol = true;
    merged.audiovisualOwnerRowCount = (merged.audiovisualOwnerRowCount ?? 0) + (item.audiovisualOwnerRowCount ?? 0);
    for (const [k, v] of Object.entries(item.byArtistFullTitle)) {
      merged.byArtistFullTitle[k] = mergePreferMore(merged.byArtistFullTitle[k], v);
    }
    for (const [k, v] of Object.entries(item.byArtistBaseTitle)) {
      merged.byArtistBaseTitle[k] = mergePreferMore(merged.byArtistBaseTitle[k], v);
    }
    for (const [k, v] of Object.entries(item.byFullTitle)) {
      if (v) putTitleIndex(merged.byFullTitle, k, v); else merged.byFullTitle[k] = null;
    }
    for (const [k, v] of Object.entries(item.byBaseTitle)) {
      if (v) putTitleIndex(merged.byBaseTitle, k, v); else merged.byBaseTitle[k] = null;
    }
  }
  if (merged.rowCount === 0) {
    throw new Error(`表格「${merged.fileNames.join("、")}」未识别到包含歌名与词/曲作者的有效数据行`);
  }
  return merged;
}

/** 按「歌手+完整歌名 → 歌手+基础歌名 → 唯一完整歌名 → 唯一基础歌名」顺序查找表格词/曲作者。 */
export function lookupCreditTable(
  table: CreditTableIndex | null | undefined,
  songName: string,
  actor: string,
): CreditEntry | null {
  if (!table || !songName.trim()) return null;
  const fullKey = normalizeMatchKey(songName);
  const baseKey = normalizeMatchKey(stripBaseTitle(songName) || songName);
  const artistKey = normalizeMatchKey(actor);

  if (artistKey) {
    const hit1 = table.byArtistFullTitle[`${artistKey}||${fullKey}`];
    if (hit1) return hit1;
    const hit2 = table.byArtistBaseTitle[`${artistKey}||${baseKey}`];
    if (hit2) return hit2;
  }
  const hit3 = table.byFullTitle[fullKey];
  if (hit3) return hit3;
  const hit4 = table.byBaseTitle[baseKey];
  return hit4 ?? null;
}
