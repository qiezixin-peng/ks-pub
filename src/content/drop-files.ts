import { TABLE_EXT } from "../lib/credit-table.ts";
import {
  AUDIO_EXT,
  IGNORED_PATH_RE,
  IMG_EXT,
  LYRIC_EXT,
  UNSUPPORTED_AUDIO_EXT,
  decodeTextBytes,
  relPath,
} from "../lib/parseJob.ts";

interface DroppedFileEntry {
  isFile: true;
  isDirectory: false;
  name: string;
  file: (success: (file: File) => void, failure?: (error: DOMException) => void) => void;
}

interface DroppedDirectoryReader {
  readEntries: (
    success: (entries: DroppedEntry[]) => void,
    failure?: (error: DOMException) => void,
  ) => void;
}

interface DroppedDirectoryEntry {
  isFile: false;
  isDirectory: true;
  name: string;
  createReader: () => DroppedDirectoryReader;
}

type DroppedEntry = DroppedFileEntry | DroppedDirectoryEntry;

interface DroppedFileHandle {
  kind: "file";
  name: string;
  getFile: () => Promise<File>;
}

interface DroppedDirectoryHandle {
  kind: "directory";
  name: string;
  entries: () => AsyncIterable<[string, DroppedHandle]>;
}

type DroppedHandle = DroppedFileHandle | DroppedDirectoryHandle;

export interface CapturedDropSource {
  entries: DroppedEntry[];
  handlePromises: Array<Promise<DroppedHandle | null>>;
  fallbackFiles: File[];
  meta: {
    itemCount: number;
    fileCount: number;
    entryCount: number;
    handleCount: number;
    entryNames: string[];
  };
}

export function yieldScanTurn(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: 80 });
      return;
    }
    setTimeout(resolve, 16);
  });
}

/** 读取目录内所有歌词文本文件（.txt/.lrc/.krc），自动兼容 UTF-8 与 GB18030。 */
export async function readLyricTexts(files: File[]): Promise<Record<string, string>> {
  const output: Record<string, string> = {};
  let readCount = 0;
  for (const file of files) {
    if (!LYRIC_EXT.test(file.name)) continue;
    try {
      output[relPath(file)] = decodeTextBytes(await file.arrayBuffer());
    } catch {
      /* 单个歌词读取失败不阻断整批识别，后续校验会报告具体缺失 */
    }
    readCount += 1;
    if (readCount % 4 === 0) await yieldScanTurn();
  }
  return output;
}

function withRelativePath(file: File, path: string): File {
  if (relPath(file) !== file.name) return file;
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
}

async function readDirectory(reader: DroppedDirectoryReader): Promise<DroppedEntry[]> {
  const entries: DroppedEntry[] = [];
  while (true) {
    const batch = await new Promise<DroppedEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!batch.length) return entries;
    entries.push(...batch);
  }
}

function isMaterialFile(name: string): boolean {
  return (
    AUDIO_EXT.test(name) ||
    UNSUPPORTED_AUDIO_EXT.test(name) ||
    IMG_EXT.test(name) ||
    LYRIC_EXT.test(name) ||
    TABLE_EXT.test(name)
  );
}

async function filesFromEntry(entry: DroppedEntry, parent = ""): Promise<File[]> {
  const path = `${parent}${entry.name}`;
  if (IGNORED_PATH_RE.test(path)) return [];
  if (entry.isFile) {
    try {
      const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
      return [withRelativePath(file, path)];
    } catch {
      if (!isMaterialFile(entry.name)) return [];
      throw new Error(`无法读取文件「${path}」（请确认文件未损坏、未被占用；macOS iCloud 目录请先下载到本地）`);
    }
  }
  if (!entry.isDirectory) return [];
  try {
    const children = await readDirectory(entry.createReader());
    const nested = await Promise.all(children.map((child) => filesFromEntry(child, `${path}/`)));
    return nested.flat();
  } catch (error) {
    if (entry.name.startsWith(".")) return [];
    throw error;
  }
}

async function filesFromHandle(handle: DroppedHandle, parent = ""): Promise<File[]> {
  const path = `${parent}${handle.name}`;
  if (IGNORED_PATH_RE.test(path)) return [];
  if (handle.kind === "file") {
    try {
      const file = await handle.getFile();
      return [withRelativePath(file, path)];
    } catch {
      if (!isMaterialFile(handle.name)) return [];
      throw new Error(`无法读取文件「${path}」（请确认文件未损坏、未被占用；macOS iCloud 目录请先下载到本地）`);
    }
  }
  if (handle.kind !== "directory") return [];
  try {
    const nested: File[][] = [];
    for await (const [, child] of handle.entries()) {
      nested.push(await filesFromHandle(child, `${path}/`));
    }
    return nested.flat();
  } catch (error) {
    if (handle.name.startsWith(".")) return [];
    throw error;
  }
}

/** 必须在 drop 事件同步回调内立即捕获 DataTransfer 引用，避免浏览器在微任务/await 后清空。 */
export function captureDropSource(data: DataTransfer): CapturedDropSource {
  const items = [...(data.items ?? [])];
  const fallbackFiles = [...(data.files ?? [])];
  const entries = items
    .map((item) => {
      const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => DroppedEntry | null })
        .webkitGetAsEntry;
      return getter?.call(item) ?? null;
    })
    .filter((entry): entry is DroppedEntry => entry != null);

  const handlePromises: Array<Promise<DroppedHandle | null>> = [];
  if (!entries.length) {
    for (const item of items) {
      if (item.kind !== "file") continue;
      const getter = (
        item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<DroppedHandle | null> }
      ).getAsFileSystemHandle;
      if (typeof getter === "function") {
        handlePromises.push(Promise.resolve(getter.call(item)).catch(() => null));
      }
    }
  }

  return {
    entries,
    handlePromises,
    fallbackFiles,
    meta: {
      itemCount: items.length,
      fileCount: fallbackFiles.length,
      entryCount: entries.length,
      handleCount: handlePromises.length,
      entryNames: entries.slice(0, 20).map((e) => `${e.isDirectory ? "dir" : "file"}:${e.name}`),
    },
  };
}

export async function readCapturedDrop(source: CapturedDropSource): Promise<File[]> {
  if (source.entries.length > 0) {
    return (await Promise.all(source.entries.map((entry) => filesFromEntry(entry)))).flat();
  }
  if (source.handlePromises.length > 0) {
    const handles = (await Promise.all(source.handlePromises)).filter(
      (handle): handle is DroppedHandle => handle != null,
    );
    if (handles.length > 0) {
      return (await Promise.all(handles.map((handle) => filesFromHandle(handle)))).flat();
    }
  }
  return source.fallbackFiles;
}

export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  return readCapturedDrop(captureDropSource(data));
}
