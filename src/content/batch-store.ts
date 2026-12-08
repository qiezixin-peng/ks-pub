import type { Batch } from "../lib/batch";
import type { CreditTableIndex } from "../lib/credit-table";

// 仅在浏览器当前域名的 IndexedDB 缓存文件实体，进度刷新时不重写已有二进制数据。
type SavedBatch = Omit<Batch, "items"> & {
  items: Array<Omit<Batch["items"][number], "files"> & { fileKeys: number[] }>;
};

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
let writeTail: Promise<void> = Promise.resolve();
const FILE_WRITE_CHUNK_SIZE = 4;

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

export async function saveBatch(batch: Batch, includeFiles = false): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const key = batchKey();
    if (includeFiles) {
      const unique = new Map<File, number>();
      const entries: Array<{ index: number; file: File }> = [];
      const nextFileKeys = batch.items.map(item => item.files.map(file => {
        let index = unique.get(file);
        if (index == null) {
          index = unique.size;
          unique.set(file, index);
          entries.push({ index, file });
        }
        return index;
      }));
      await deleteFiles(connection, key);
      await putFiles(connection, key, entries);
      fileKeys = nextFileKeys;
    }
    await putState(connection, key, serializeBatch(batch, fileKeys));
  });
}

/** 仅增量写入新增条目的文件，不重写队列中已缓存的大音频文件。 */
export async function appendBatchFiles(batch: Batch, startIndex: number): Promise<void> {
  await serializeWrite(async () => {
    const connection = await db();
    const key = batchKey();
    const nextFileKeys = fileKeys.map(keys => [...keys]);
    const entries: Array<{ index: number; file: File }> = [];
    let nextKey = fileKeys.flat().reduce((max, value) => Math.max(max, value + 1), 0);
    const unique = new Map<File, number>();
    for (let itemIndex = startIndex; itemIndex < batch.items.length; itemIndex++) {
      const keys = batch.items[itemIndex]!.files.map(file => {
        let index = unique.get(file);
        if (index == null) {
          index = nextKey++;
          unique.set(file, index);
          entries.push({ index, file });
        }
        return index;
      });
      nextFileKeys[itemIndex] = keys;
    }
    await putFiles(connection, key, entries);
    await putState(connection, key, serializeBatch(batch, nextFileKeys));
    fileKeys = nextFileKeys;
  });
}

export async function loadBatch(): Promise<Batch | null> {
  const connection = await db();
  const key = batchKey();
  const saved = await request<SavedBatch | undefined>(
    connection.transaction("state").objectStore("state").get(key),
  );
  if (!saved) return null;
  fileKeys = saved.items.map(item => item.fileKeys);
  const tx = connection.transaction("files");
  const unique = new Map<number, Promise<File>>();
  for (const keys of fileKeys) {
    for (const index of keys) {
      if (!unique.has(index)) unique.set(index, request(tx.objectStore("files").get([key, index])));
    }
  }
  const items = await Promise.all(saved.items.map(async ({ fileKeys: keys, ...item }) => {
    const files = await Promise.all(keys.map(index => unique.get(index)!));
    if (files.some(file => !file)) throw new Error("本地素材缓存已失效，请重新拖入文件夹");
    return { ...item, files };
  }));
  return { ...saved, items };
}

export async function clearBatch(): Promise<void> {
  const connection = await db();
  const key = batchKey();
  const tx = connection.transaction(["state", "files"], "readwrite");
  const complete = done(tx);
  tx.objectStore("state").delete(key);
  tx.objectStore("files").delete(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]));
  await complete;
  fileKeys = [];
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
