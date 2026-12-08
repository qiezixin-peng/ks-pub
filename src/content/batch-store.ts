import { MissingLocalFilesError, type Batch } from "../lib/batch.ts";
import type { CreditTableIndex } from "../lib/credit-table.ts";

// 在浏览器 IndexedDB 仅维护当前首附近滑动窗口的待上传文件；已完成作品会即传即释，避免大批量占用数十 GB 配额。
export const IDB_WINDOW_ITEMS = 25;
export const IDB_WINDOW_MAX_BYTES = 180 * 1024 * 1024;

type SavedBatch = Omit<Batch, "items"> & {
  items: Array<Omit<Batch["items"][number], "files"> & { fileKeys: number[] }>;
};

export interface WindowPlan {
  releaseIndices: number[];
  cacheIndices: number[];
}

export function planFileCacheWindow(
  batch: Pick<Batch, "index" | "items">,
  existingKeys: ReadonlyArray<ReadonlyArray<number>>,
  maxItems = IDB_WINDOW_ITEMS,
  maxBytes = IDB_WINDOW_MAX_BYTES,
): WindowPlan {
  const releaseIndices: number[] = [];
  const cacheIndices: number[] = [];
  let accumulatedBytes = 0;
  const windowEnd = Math.min(batch.items.length, Math.max(0, batch.index) + maxItems);

  for (let i = 0; i < batch.items.length; i++) {
    const item = batch.items[i]!;
    const done = i < batch.index || item.status === "submitted" || item.status === "skipped";
    if (done) {
      if ((existingKeys[i]?.length ?? 0) > 0 || item.files.length > 0) {
        releaseIndices.push(i);
      }
      continue;
    }
    if (i >= batch.index && i < windowEnd) {
      const itemBytes = item.files.reduce((sum, file) => sum + (file.size || 0), 0);
      const alreadyCached = (existingKeys[i]?.length ?? 0) > 0;
      const canFit = i === batch.index || accumulatedBytes + itemBytes <= maxBytes;
      if (alreadyCached) {
        accumulatedBytes += itemBytes;
      } else if (item.files.length > 0 && canFit) {
        cacheIndices.push(i);
        accumulatedBytes += itemBytes;
      }
    }
  }
  return { releaseIndices, cacheIndices };
}

let database: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("ks-pub-batches", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("state");
      request.result.createObjectStore("files");
    };
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => {
        connection.close();
        database = undefined;
      };
      resolve(connection);
    };
    request.onerror = () => reject(request.error);
  });
}

let memoryTabKey = "";

function generateTabKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ks-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function batchKey(): string {
  try {
    let key = sessionStorage.getItem("ks-pub-batch-tab");
    if (!key) {
      key = memoryTabKey || generateTabKey();
      sessionStorage.setItem("ks-pub-batch-tab", key);
    }
    memoryTabKey = key;
    return key;
  } catch {
    return (memoryTabKey ||= generateTabKey());
  }
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("本地队列保存失败"));
    tx.onerror = () => reject(tx.error);
  });
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

let fileKeys: number[][] = [];
let nextFileKeyId = 0;
let writeTail: Promise<void> = Promise.resolve();
let quotaDegraded = false;
let quotaWarningHandler: ((detail: string) => void) | undefined;
const FILE_WRITE_CHUNK_SIZE = 4;

export function setStorageWarningHandler(handler: ((detail: string) => void) | undefined): void {
  quotaWarningHandler = handler;
}

export async function resetStoreMemoryForTest(): Promise<void> {
  if (database) {
    const conn = await database.catch(() => undefined);
    conn?.close();
  }
  database = undefined;
  fileKeys = [];
  nextFileKeyId = 0;
  writeTail = Promise.resolve();
  quotaDegraded = false;
  memoryTabKey = "";
}

function serializeWrite(operation: () => Promise<void>): Promise<void> {
  const result = writeTail.then(operation, operation);
  writeTail = result.catch(() => undefined);
  return result;
}

function yieldStorageTurn(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(() => resolve(), { timeout: 80 });
      return;
    }
    setTimeout(resolve, 16);
  });
}

async function deleteFiles(connection: IDBDatabase, key: string): Promise<void> {
  const tx = connection.transaction("files", "readwrite");
  const complete = done(tx);
  tx.objectStore("files").delete(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]));
  await complete;
}

async function deleteFileKeys(connection: IDBDatabase, key: string, keysToDelete: number[]): Promise<void> {
  if (!keysToDelete.length) return;
  const tx = connection.transaction("files", "readwrite");
  const complete = done(tx);
  const store = tx.objectStore("files");
  for (const fileIndex of keysToDelete) {
    store.delete([key, fileIndex]);
  }
  await complete;
}

function isQuotaError(error: unknown): boolean {
  if (error && typeof error === "object" && "name" in error) {
    const name = String((error as { name?: unknown }).name);
    if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  }
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /quota|storage.*full|disk space/i.test(msg);
}

async function putFiles(
  connection: IDBDatabase,
  key: string,
  entries: Array<{ index: number; file: File }>,
): Promise<void> {
  for (let offset = 0; offset < entries.length; offset += FILE_WRITE_CHUNK_SIZE) {
    const tx = connection.transaction("files", "readwrite");
    const complete = done(tx);
    for (const entry of entries.slice(offset, offset + FILE_WRITE_CHUNK_SIZE)) {
      tx.objectStore("files").put(entry.file, [key, entry.index]);
    }
    await complete;
    if (offset + FILE_WRITE_CHUNK_SIZE < entries.length) await yieldStorageTurn();
  }
}

function serializeBatch(batch: Batch, keys: number[][]): SavedBatch {
  return {
    ...batch,
    items: batch.items.map(({ files: _files, ...item }, index) => ({
      ...item,
      fileKeys: keys[index] ?? [],
    })),
  };
}

async function putState(connection: IDBDatabase, key: string, saved: SavedBatch): Promise<void> {
  const tx = connection.transaction("state", "readwrite");
  const complete = done(tx);
  tx.objectStore("state").put(saved, key);
  await complete;
}

async function syncBatchWindow(connection: IDBDatabase, key: string, batch: Batch): Promise<void> {
  const nextFileKeys = batch.items.map((_, index) => [...(fileKeys[index] ?? [])]);
  const plan = planFileCacheWindow(batch, nextFileKeys, IDB_WINDOW_ITEMS, IDB_WINDOW_MAX_BYTES);

  if (plan.releaseIndices.length > 0) {
    const keysToDelete: number[] = [];
    for (const idx of plan.releaseIndices) {
      keysToDelete.push(...(nextFileKeys[idx] ?? []));
      nextFileKeys[idx] = [];
      batch.items[idx]!.files = [];
    }
    await deleteFileKeys(connection, key, keysToDelete);
    if (keysToDelete.length > 0) quotaDegraded = false;
  }

  for (const itemIndex of plan.cacheIndices) {
    if (quotaDegraded) break;
    const item = batch.items[itemIndex]!;
    const unique = new Map<File, number>();
    const entries: Array<{ index: number; file: File }> = [];
    const assigned = item.files.map((file) => {
      let id = unique.get(file);
      if (id == null) {
        id = nextFileKeyId++;
        unique.set(file, id);
        entries.push({ index: id, file });
      }
      return id;
    });
    try {
      await putFiles(connection, key, entries);
      nextFileKeys[itemIndex] = assigned;
    } catch (error) {
      await deleteFileKeys(connection, key, entries.map((e) => e.index)).catch(() => undefined);
      if (isQuotaError(error)) {
        quotaDegraded = true;
        nextFileKeys[itemIndex] = [];
        quotaWarningHandler?.(`IndexedDB 空间不足，已降级为仅内存句柄续传（第 ${itemIndex + 1} 首起停止预写缓存）`);
        break;
      }
      throw error;
    }
  }

  fileKeys = nextFileKeys;
  await putState(connection, key, serializeBatch(batch, nextFileKeys));
}

export async function saveBatch(batch: Batch, includeFiles = false): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const key = batchKey();
    if (includeFiles) {
      await deleteFiles(connection, key);
      fileKeys = [];
      nextFileKeyId = 0;
      quotaDegraded = false;
    }
    await syncBatchWindow(connection, key, batch);
  });
}

/** 仅按滑动窗口增量缓存近端待传作品，不再把上万首全部音频写入 IndexedDB。 */
export async function appendBatchFiles(batch: Batch, _startIndex = 0): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const key = batchKey();
    await syncBatchWindow(connection, key, batch);
  });
}

export function hasCachedItemFiles(index: number): boolean {
  return (fileKeys[index]?.length ?? 0) > 0;
}

export function itemNeedsLocalFiles(batch: Batch, index: number): boolean {
  const item = batch.items[index];
  if (!item || item.status === "submitted" || item.status === "skipped") return false;
  if (item.files.length > 0) return false;
  return !hasCachedItemFiles(index);
}

/** 按需读取单首待上传作品的缓存文件，不在启动时一次性读取整个大队列文件。 */
export async function ensureItemFiles(batch: Batch, index: number): Promise<File[]> {
  const item = batch.items[index];
  if (!item) throw new MissingLocalFilesError("队列位置无效");
  if (item.files.length > 0) return item.files;

  const keys = fileKeys[index] ?? [];
  if (!keys.length) {
    throw new MissingLocalFilesError(
      `第 ${index + 1} 首「${item.job.musicName}」未在本地缓存窗口内，请重新拖入原物料文件夹从当前位置继续（已完成作品会自动跳过）`,
    );
  }

  const connection = await db();
  const key = batchKey();
  const tx = connection.transaction("files");
  const store = tx.objectStore("files");
  const loaded = await Promise.all(keys.map((fileIndex) => request<File | undefined>(store.get([key, fileIndex]))));
  if (loaded.some((file) => !file)) {
    fileKeys[index] = [];
    throw new MissingLocalFilesError(
      `第 ${index + 1} 首「${item.job.musicName}」本地缓存已失效，请重新拖入原物料文件夹续传`,
    );
  }
  item.files = loaded as File[];
  return item.files;
}

export async function loadBatch(): Promise<Batch | null> {
  const connection = await db();
  const key = batchKey();
  const saved = await request<SavedBatch | undefined>(
    connection.transaction("state").objectStore("state").get(key),
  );
  if (!saved) return null;
  fileKeys = saved.items.map((item) => item.fileKeys);
  nextFileKeyId = 0;
  for (const keys of fileKeys) {
    for (const fileKey of keys) {
      if (fileKey >= nextFileKeyId) nextFileKeyId = fileKey + 1;
    }
  }
  const items = saved.items.map(({ fileKeys: _keys, ...item }) => ({ ...item, files: [] as File[] }));
  return { ...saved, items };
}

export async function clearBatch(): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const key = batchKey();
    const tx = connection.transaction(["state", "files"], "readwrite");
    const complete = done(tx);
    tx.objectStore("state").delete(key);
    tx.objectStore("files").delete(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]));
    await complete;
    fileKeys = [];
    nextFileKeyId = 0;
    quotaDegraded = false;
  });
}

const CREDIT_TABLE_KEY = "ks-pub-credit-table-v1";

export async function saveCreditTable(table: CreditTableIndex): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const tx = connection.transaction("state", "readwrite");
    const complete = done(tx);
    tx.objectStore("state").put(table, CREDIT_TABLE_KEY);
    await complete;
  });
}

export async function loadCreditTable(): Promise<CreditTableIndex | null> {
  const connection = await db();
  const saved = await request<CreditTableIndex | undefined>(
    connection.transaction("state").objectStore("state").get(CREDIT_TABLE_KEY),
  );
  return saved ?? null;
}

export async function clearCreditTable(): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const tx = connection.transaction("state", "readwrite");
    const complete = done(tx);
    tx.objectStore("state").delete(CREDIT_TABLE_KEY);
    await complete;
  });
}
