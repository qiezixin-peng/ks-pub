import { TABLE_EXT } from "../lib/credit-table.ts";
import {
  AUDIO_EXT,
  IGNORED_PATH_RE,
  IMG_EXT,
  LYRIC_EXT,
  UNSUPPORTED_AUDIO_EXT,
  compareProjectOrderKeys,
  decodeTextBytes,
  projectOrderKey,
  relPath,
  sortProjectPaths,
} from "../lib/parseJob.ts";

export const MAX_DROP_CONCURRENCY = 4;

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

/** 限制目录与文件读取并发数，避免一次拖入上万文件时打满浏览器文件句柄。 */
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!items.length) return [];
  const workers = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;

  const runWorker = async () => {
    while (!failed) {
      signal?.throwIfAborted();
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, () => runWorker()));
  return results;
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

async function readDirectory(reader: DroppedDirectoryReader, signal?: AbortSignal): Promise<DroppedEntry[]> {
  const entries: DroppedEntry[] = [];
  let round = 0;
  while (true) {
    signal?.throwIfAborted();
    const batch = await new Promise<DroppedEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!batch.length) return entries;
    entries.push(...batch);
    round += 1;
    if (round % 10 === 0) await yieldScanTurn();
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

async function readEntryFileSafe(entry: DroppedFileEntry, path: string): Promise<File | null> {
  try {
    const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
    return withRelativePath(file, path);
  } catch {
    if (!isMaterialFile(entry.name)) return null;
    throw new Error(`无法读取文件「${path}」（请确认文件未损坏、未被占用；macOS iCloud 目录请先下载到本地）`);
  }
}

async function readEntryChildrenSafe(entry: DroppedDirectoryEntry, signal?: AbortSignal): Promise<DroppedEntry[]> {
  try {
    return await readDirectory(entry.createReader(), signal);
  } catch (error) {
    if (entry.name.startsWith(".")) return [];
    throw error;
  }
}

async function readHandleFileSafe(handle: DroppedFileHandle, path: string): Promise<File | null> {
  try {
    const file = await handle.getFile();
    return withRelativePath(file, path);
  } catch {
    if (!isMaterialFile(handle.name)) return null;
    throw new Error(`无法读取文件「${path}」（请确认文件未损坏、未被占用；macOS iCloud 目录请先下载到本地）`);
  }
}

async function filesFromEntry(entry: DroppedEntry, parent = ""): Promise<File[]> {
  const path = `${parent}${entry.name}`;
  if (IGNORED_PATH_RE.test(path)) return [];
  if (entry.isFile) {
    const file = await readEntryFileSafe(entry, path);
    return file ? [file] : [];
  }
  if (!entry.isDirectory) return [];
  const children = await readEntryChildrenSafe(entry);
  const nested = await mapWithLimit(children, MAX_DROP_CONCURRENCY, (child) =>
    filesFromEntry(child, `${path}/`),
  );
  return nested.flat();
}

async function filesFromHandle(handle: DroppedHandle, parent = ""): Promise<File[]> {
  const path = `${parent}${handle.name}`;
  if (IGNORED_PATH_RE.test(path)) return [];
  if (handle.kind === "file") {
    const file = await readHandleFileSafe(handle, path);
    return file ? [file] : [];
  }
  if (handle.kind !== "directory") return [];
  try {
    const childFiles: Array<{ handle: DroppedFileHandle; path: string }> = [];
    const childDirs: DroppedDirectoryHandle[] = [];
    for await (const [, child] of handle.entries()) {
      const childPath = `${path}/${child.name}`;
      if (IGNORED_PATH_RE.test(childPath)) continue;
      if (child.kind === "file") childFiles.push({ handle: child, path: childPath });
      else if (child.kind === "directory") childDirs.push(child);
    }
    const direct = (
      await mapWithLimit(childFiles, MAX_DROP_CONCURRENCY, (item) =>
        readHandleFileSafe(item.handle, item.path),
      )
    ).filter((file): file is File => file != null);
    const subFiles = await mapWithLimit(childDirs, MAX_DROP_CONCURRENCY, (dir) =>
      filesFromHandle(dir, `${path}/`),
    );
    return [...direct, ...subFiles.flat()];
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
    return (await mapWithLimit(source.entries, MAX_DROP_CONCURRENCY, (entry) => filesFromEntry(entry))).flat();
  }
  if (source.handlePromises.length > 0) {
    const handles = (await Promise.all(source.handlePromises)).filter(
      (handle): handle is DroppedHandle => handle != null,
    );
    if (handles.length > 0) {
      return (await mapWithLimit(handles, MAX_DROP_CONCURRENCY, (handle) => filesFromHandle(handle))).flat();
    }
  }
  return source.fallbackFiles;
}

export interface TopLevelDropResult {
  files: File[];
  hasDirectory: boolean;
}

/** 仅读取拖拽顶层文件并判断是否含目录，绝不递归目录树（供词曲表格区防误拖堵塞）。 */
export async function readTopLevelDropFiles(source: CapturedDropSource): Promise<TopLevelDropResult> {
  if (source.entries.length > 0) {
    const hasDirectory = source.entries.some((entry) => entry.isDirectory);
    const topFiles = source.entries.filter((entry): entry is DroppedFileEntry => entry.isFile);
    const read = await mapWithLimit(topFiles, MAX_DROP_CONCURRENCY, async (entry) =>
      IGNORED_PATH_RE.test(entry.name) ? null : readEntryFileSafe(entry, entry.name),
    );
    return {
      files: read.filter((file): file is File => file != null),
      hasDirectory,
    };
  }
  if (source.handlePromises.length > 0) {
    const handles = (await Promise.all(source.handlePromises)).filter(
      (handle): handle is DroppedHandle => handle != null,
    );
    if (handles.length > 0) {
      const hasDirectory = handles.some((handle) => handle.kind === "directory");
      const topFiles = handles.filter((handle): handle is DroppedFileHandle => handle.kind === "file");
      const read = await mapWithLimit(topFiles, MAX_DROP_CONCURRENCY, async (handle) =>
        IGNORED_PATH_RE.test(handle.name) ? null : readHandleFileSafe(handle, handle.name),
      );
      return {
        files: read.filter((file): file is File => file != null),
        hasDirectory,
      };
    }
  }
  return {
    files: source.fallbackFiles.filter((file) => !IGNORED_PATH_RE.test(file.name)),
    hasDirectory: false,
  };
}

export interface StreamDropCallbacks {
  onTableFiles?: (files: File[]) => Promise<void> | void;
  onDirectoryFiles: (dirPath: string, files: File[]) => Promise<void>;
}

export interface StreamDropSummary {
  scannedDirs: number;
  emittedDirs: number;
}

async function emitDirectoryGroup(
  dirPath: string,
  files: File[],
  callbacks: StreamDropCallbacks,
  summary: StreamDropSummary,
): Promise<void> {
  if (!files.length) return;
  const tableFiles = files.filter((file) => TABLE_EXT.test(file.name));
  const otherFiles = files.filter((file) => !TABLE_EXT.test(file.name));
  if (tableFiles.length && callbacks.onTableFiles) {
    await callbacks.onTableFiles(tableFiles);
  }
  if (otherFiles.length) {
    summary.emittedDirs += 1;
    await callbacks.onDirectoryFiles(dirPath, otherFiles);
  }
}

function sortDirNodes<T extends { path: string }>(nodes: T[]): T[] {
  return nodes
    .map((node) => ({ node, key: projectOrderKey(node.path) }))
    .sort((a, b) => compareProjectOrderKeys(a.key, b.key))
    .map((item) => item.node);
}

interface TreeChildren<TFile, TDir> {
  files: Array<{ ref: TFile; path: string }>;
  dirs: Array<{ ref: TDir; path: string }>;
}

async function streamTree<TFile, TDir>(
  root: TreeChildren<TFile, TDir>,
  readFile: (ref: TFile, path: string) => Promise<File | null>,
  readDir: (ref: TDir, parentPath: string, signal?: AbortSignal) => Promise<TreeChildren<TFile, TDir>>,
  callbacks: StreamDropCallbacks,
  summary: StreamDropSummary,
  signal?: AbortSignal,
): Promise<void> {
  if (root.files.length) {
    const files = (await mapWithLimit(root.files, MAX_DROP_CONCURRENCY, (item) => readFile(item.ref, item.path), signal))
      .filter((file): file is File => file != null);
    await emitDirectoryGroup("__root__", files, callbacks, summary);
  }
  const stack = sortDirNodes(root.dirs).reverse();
  while (stack.length) {
    signal?.throwIfAborted();
    if (summary.scannedDirs > 0) await yieldScanTurn();
    signal?.throwIfAborted();
    const current = stack.pop()!;
    summary.scannedDirs += 1;
    const children = await readDir(current.ref, current.path, signal);
    if (children.files.length) {
      const files = (await mapWithLimit(children.files, MAX_DROP_CONCURRENCY, (item) => readFile(item.ref, item.path), signal))
        .filter((file): file is File => file != null);
      await emitDirectoryGroup(current.path, files, callbacks, summary);
    }
    if (children.dirs.length) stack.push(...sortDirNodes(children.dirs).reverse());
  }
}

/** 按原版优先顺序流式逐目录遍历拖拽输入，不等整棵大目录扫完再返回，并严格限制文件读取并发。 */
export async function streamCapturedDrop(
  source: CapturedDropSource,
  callbacks: StreamDropCallbacks,
  signal?: AbortSignal,
): Promise<StreamDropSummary> {
  const summary: StreamDropSummary = { scannedDirs: 0, emittedDirs: 0 };

  if (source.entries.length > 0) {
    const splitEntries = (entries: DroppedEntry[], prefix: string): TreeChildren<DroppedFileEntry, DroppedDirectoryEntry> => {
      const files: Array<{ ref: DroppedFileEntry; path: string }> = [];
      const dirs: Array<{ ref: DroppedDirectoryEntry; path: string }> = [];
      for (const entry of entries) {
        const childPath = `${prefix}${entry.name}`;
        if (IGNORED_PATH_RE.test(childPath)) continue;
        if (entry.isFile) files.push({ ref: entry, path: childPath });
        else if (entry.isDirectory) dirs.push({ ref: entry, path: childPath });
      }
      return { files, dirs };
    };
    await streamTree(
      splitEntries(source.entries, ""),
      readEntryFileSafe,
      async (dir, parentPath, sig) => splitEntries(await readEntryChildrenSafe(dir, sig), `${parentPath}/`),
      callbacks,
      summary,
      signal,
    );
    return summary;
  }

  if (source.handlePromises.length > 0) {
    const handles = (await Promise.all(source.handlePromises)).filter((h): h is DroppedHandle => h != null);
    if (handles.length > 0) {
      const root: TreeChildren<DroppedFileHandle, DroppedDirectoryHandle> = { files: [], dirs: [] };
      for (const handle of handles) {
        if (IGNORED_PATH_RE.test(handle.name)) continue;
        if (handle.kind === "file") root.files.push({ ref: handle, path: handle.name });
        else if (handle.kind === "directory") root.dirs.push({ ref: handle, path: handle.name });
      }
      await streamTree(
        root,
        readHandleFileSafe,
        async (dir, parentPath, sig) => {
          const out: TreeChildren<DroppedFileHandle, DroppedDirectoryHandle> = { files: [], dirs: [] };
          let seen = 0;
          try {
            for await (const [, child] of dir.entries()) {
              sig?.throwIfAborted();
              seen += 1;
              if (seen % 500 === 0) await yieldScanTurn();
              const childPath = `${parentPath}/${child.name}`;
              if (IGNORED_PATH_RE.test(childPath)) continue;
              if (child.kind === "file") out.files.push({ ref: child, path: childPath });
              else if (child.kind === "directory") out.dirs.push({ ref: child, path: childPath });
            }
          } catch (error) {
            if (!dir.name.startsWith(".")) throw error;
          }
          return out;
        },
        callbacks,
        summary,
        signal,
      );
      return summary;
    }
  }

  const fallbackGroups = new Map<string, File[]>();
  const fallbackTables: File[] = [];
  for (const file of source.fallbackFiles) {
    const path = relPath(file);
    if (IGNORED_PATH_RE.test(path)) continue;
    if (TABLE_EXT.test(file.name)) { fallbackTables.push(file); continue; }
    const parts = path.split("/").filter(Boolean);
    const dirPath = parts.slice(0, -1).join("/") || "__root__";
    const group = fallbackGroups.get(dirPath) ?? [];
    group.push(file);
    fallbackGroups.set(dirPath, group);
  }
  if (fallbackTables.length && callbacks.onTableFiles) await callbacks.onTableFiles(fallbackTables);
  for (const [idx, dirPath] of sortProjectPaths([...fallbackGroups.keys()]).entries()) {
    signal?.throwIfAborted();
    if (idx > 0) await yieldScanTurn();
    summary.scannedDirs += 1;
    summary.emittedDirs += 1;
    await callbacks.onDirectoryFiles(dirPath, fallbackGroups.get(dirPath)!);
  }
  return summary;
}

export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  return readCapturedDrop(captureDropSource(data));
}
