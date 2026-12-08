import { test } from "node:test";
import assert from "node:assert/strict";

import { MissingLocalFilesError, CURRENT_BATCH_FORMAT_VERSION, type Batch } from "../src/lib/batch.ts";
import { parseBatchJobs } from "../src/lib/parseJob.ts";
import type { PublishQueueItem } from "../src/lib/types.ts";

class FakeKeyRange {
  readonly lower: [string, number];
  readonly upper: [string, number];
  constructor(lower: [string, number], upper: [string, number]) {
    this.lower = lower;
    this.upper = upper;
  }
  static bound(lower: [string, number], upper: [string, number]) {
    return new FakeKeyRange(lower, upper);
  }
}

function createFakeIdbFactory() {
  const stores = new Map<string, Map<string, unknown>>([
    ["state", new Map()],
    ["files", new Map()],
  ]);
  let failNextFilePutWithQuota = false;

  const encodeKey = (k: unknown): string => JSON.stringify(k);

  const makeStore = (name: string, failRef: { value: unknown }) => ({
    put(val: unknown, key: unknown) {
      const req = { result: undefined as unknown, error: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => {
        if (name === "files" && failNextFilePutWithQuota) {
          failNextFilePutWithQuota = false;
          failRef.value = new DOMException("Storage quota exceeded", "QuotaExceededError");
          return;
        }
        stores.get(name)!.set(encodeKey(key), val);
        req.result = key;
        req.onsuccess?.();
      });
      return req;
    },
    get(key: unknown) {
      const req = { result: undefined as unknown, error: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => {
        req.result = stores.get(name)!.get(encodeKey(key));
        req.onsuccess?.();
      });
      return req;
    },
    delete(keyOrRange: unknown) {
      const req = { result: undefined as unknown, error: null as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null };
      queueMicrotask(() => {
        const map = stores.get(name)!;
        if (keyOrRange instanceof FakeKeyRange) {
          const [tabKey, lo] = keyOrRange.lower;
          const [, hi] = keyOrRange.upper;
          for (const k of [...map.keys()]) {
            const parsed = JSON.parse(k) as unknown;
            if (Array.isArray(parsed) && parsed[0] === tabKey && Number(parsed[1]) >= lo && Number(parsed[1]) <= hi) {
              map.delete(k);
            }
          }
        } else {
          map.delete(encodeKey(keyOrRange));
        }
        req.onsuccess?.();
      });
      return req;
    },
  });

  const fakeIdb = {
    open(_name: string) {
      const req = {
        result: null as unknown,
        error: null as unknown,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
      };
      const conn = {
        onversionchange: null as (() => void) | null,
        close() {},
        createObjectStore(name: string) {
          if (!stores.has(name)) stores.set(name, new Map());
        },
        transaction(storeNames: string | string[]) {
          const failRef: { value: unknown } = { value: null };
          const tx = {
            error: null as unknown,
            oncomplete: null as (() => void) | null,
            onabort: null as (() => void) | null,
            onerror: null as (() => void) | null,
            objectStore(name: string) {
              void storeNames;
              return makeStore(name, failRef);
            },
          };
          setTimeout(() => {
            if (failRef.value) {
              tx.error = failRef.value;
              tx.onabort?.();
            } else {
              tx.oncomplete?.();
            }
          }, 0);
          return tx;
        },
      };
      queueMicrotask(() => {
        req.result = conn;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    fakeIdb,
    stores,
    triggerQuotaOnce() {
      failNextFilePutWithQuota = true;
    },
  };
}

function makeFakeSongItem(index: number, fileSizeBytes = 1024): PublishQueueItem {
  const dir = `物料/歌手-${index}_歌曲${index}`;
  const wav = new File(["wav"], `歌曲${index}.wav`, { type: "audio/wav" });
  Object.defineProperty(wav, "size", { value: fileSizeBytes });
  Object.defineProperty(wav, "webkitRelativePath", { value: `${dir}/${wav.name}`, configurable: true });
  const png = new File(["png"], `歌曲${index}.png`, { type: "image/png" });
  Object.defineProperty(png, "webkitRelativePath", { value: `${dir}/${png.name}`, configurable: true });
  const txt = new File(["词：甲\n曲：乙\n"], `歌曲${index}.txt`, { type: "text/plain" });
  Object.defineProperty(txt, "webkitRelativePath", { value: `${dir}/${txt.name}`, configurable: true });
  return parseBatchJobs({
    files: [wav, png, txt],
    textByRelPath: { [`${dir}/${txt.name}`]: "词：甲\n曲：乙\n" },
  })[0]!;
}

test("batch-store 维护 25 首滑动窗口、即传即释、懒加载与 QuotaExceededError 降级", async () => {
  const fake = createFakeIdbFactory();
  Object.defineProperty(globalThis, "indexedDB", { value: fake.fakeIdb, configurable: true });
  Object.defineProperty(globalThis, "IDBKeyRange", { value: FakeKeyRange, configurable: true });

  const store = await import("../src/content/batch-store.ts");
  await store.resetStoreMemoryForTest();

  // 1) 纯窗口规划函数验证：字节限制与数量限制
  const bigItems = Array.from({ length: 10 }, (_, i) => makeFakeSongItem(i, 40 * 1024 * 1024));
  const bigPlan = store.planFileCacheWindow(
    { index: 0, items: bigItems },
    bigItems.map(() => []),
    store.IDB_WINDOW_ITEMS,
    store.IDB_WINDOW_MAX_BYTES,
  );
  // 40MB * 4 = 160MB <= 180MB，第 5 首 200MB 超出
  assert.deepEqual(bigPlan.cacheIndices, [0, 1, 2, 3]);

  // 2) 100 首队列：saveBatch + appendBatchFiles 仅写前 25 首（75 个文件）
  const batch: Batch = {
    formatVersion: CURRENT_BATCH_FORMAT_VERSION,
    items: [makeFakeSongItem(0)],
    index: 0,
    phase: "navigating",
    paused: false,
    autoSubmit: true,
    finishToList: false,
    scanComplete: false,
    message: "",
  };
  await store.saveBatch(batch, true);
  assert.equal(fake.stores.get("files")!.size, 3);

  for (let i = 1; i < 100; i++) batch.items.push(makeFakeSongItem(i));
  await store.appendBatchFiles(batch, 1);
  assert.equal(fake.stores.get("files")!.size, store.IDB_WINDOW_ITEMS * 3);

  // 3) 第 0 首提交完成后立即从 IDB 删除，并清空内存中 item.files，同时第 25 首进入窗口
  batch.items[0]!.status = "submitted";
  batch.index = 1;
  await store.saveBatch(batch);
  assert.equal(batch.items[0]!.files.length, 0);
  assert.equal(fake.stores.get("files")!.size, store.IDB_WINDOW_ITEMS * 3);

  // 4) 模拟刷新：loadBatch 不加载大文件实体；ensureItemFiles 按需仅加载窗口内单首，窗口外抛 MissingLocalFilesError
  const reloaded = await store.loadBatch();
  assert.ok(reloaded);
  assert.equal(reloaded.items.length, 100);
  assert.equal(reloaded.items[1]!.files.length, 0);
  assert.equal(store.itemNeedsLocalFiles(reloaded, 1), false);
  assert.equal(store.itemNeedsLocalFiles(reloaded, 30), true);

  const loadedFiles = await store.ensureItemFiles(reloaded, 1);
  assert.equal(loadedFiles.length, 3);
  assert.equal(reloaded.items[1]!.files.length, 3);

  await assert.rejects(() => store.ensureItemFiles(reloaded, 30), MissingLocalFilesError);

  // 5) 窗口扩充遇到 QuotaExceededError 时优雅降级且不丢失内存文件句柄
  const warnings: string[] = [];
  store.setStorageWarningHandler((msg) => warnings.push(msg));
  reloaded.items[1]!.status = "submitted";
  reloaded.index = 2;
  // 给第 26 首补上内存句柄使其试图进入窗口并触发 Quota 一次
  reloaded.items[26] = makeFakeSongItem(26);
  fake.triggerQuotaOnce();
  await store.saveBatch(reloaded);
  assert.equal(warnings.length, 1);
  assert.equal(reloaded.items[26]!.files.length, 3);
});
