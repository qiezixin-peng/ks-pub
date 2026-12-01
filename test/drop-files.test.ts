import { test } from "node:test";
import assert from "node:assert/strict";

import { captureDropSource, readCapturedDrop } from "../src/content/drop-files.ts";
import { relPath } from "../src/lib/parseJob.ts";

function fakeEntryFile(name: string, content = "x") {
  const fileObj = new File([content], name, { type: "application/octet-stream" });
  return {
    name,
    isFile: true as const,
    isDirectory: false as const,
    file: (cb: (f: File) => void) => cb(fileObj),
  };
}

function fakeEntryDir(name: string, children: unknown[], batchSize = 2) {
  return {
    name,
    isFile: false as const,
    isDirectory: true as const,
    createReader: () => {
      let offset = 0;
      return {
        readEntries: (cb: (entries: unknown[]) => void) => {
          const slice = children.slice(offset, offset + batchSize);
          offset += slice.length;
          cb(slice);
        },
      };
    },
  };
}

test("captureDropSource 在 drop 同步结束后立刻清空 dataTransfer 时仍可遍历目录并跳过系统文件", async () => {
  const root = fakeEntryDir("【快手】物料", [
    fakeEntryDir("__MACOSX", [fakeEntryFile("._temp.wav")]),
    fakeEntryDir("姜南溪-一抹春妆赴春光", [
      fakeEntryFile(".DS_Store"),
      fakeEntryFile("一抹春妆赴春光.wav", "wav"),
      fakeEntryFile("一抹春妆赴春光.png", "png"),
      fakeEntryFile("一抹春妆赴春光.txt", "txt"),
    ]),
  ]);

  const items = [{ kind: "file", type: "", webkitGetAsEntry: () => root }];
  const files: File[] = [];
  const dt = { items, files } as unknown as DataTransfer;

  const captured = captureDropSource(dt);
  // 模拟 Chromium 在 drop 事件派发结束瞬间清空 DataTransfer
  items.length = 0;
  files.length = 0;
  await new Promise((r) => setTimeout(r, 20));

  const out = await readCapturedDrop(captured);
  assert.equal(captured.meta.itemCount, 1);
  assert.equal(captured.meta.entryCount, 1);
  assert.deepEqual(captured.meta.entryNames, ["dir:【快手】物料"]);
  assert.deepEqual(
    out.map((f) => relPath(f)),
    [
      "【快手】物料/姜南溪-一抹春妆赴春光/一抹春妆赴春光.wav",
      "【快手】物料/姜南溪-一抹春妆赴春光/一抹春妆赴春光.png",
      "【快手】物料/姜南溪-一抹春妆赴春光/一抹春妆赴春光.txt",
    ],
  );
});

test("webkitGetAsEntry 返回 null 时回退 getAsFileSystemHandle 并抗同步清空", async () => {
  const makeFileHandle = (name: string) => ({
    kind: "file" as const,
    name,
    getFile: async () => new File(["wav"], name, { type: "audio/wav" }),
  });
  const makeDirHandle = (name: string, children: Array<[string, unknown]>) => ({
    kind: "directory" as const,
    name,
    entries: async function* () {
      for (const pair of children) yield pair;
    },
  });

  const dirHandle = makeDirHandle("【快手】物料", [
    [".DS_Store", makeFileHandle(".DS_Store")],
    ["姜南溪-测试歌", makeDirHandle("姜南溪-测试歌", [["测试歌.wav", makeFileHandle("测试歌.wav")]])],
  ]);

  const items = [
    {
      kind: "file",
      type: "",
      webkitGetAsEntry: () => null,
      getAsFileSystemHandle: async () => dirHandle,
    },
  ];
  const files: File[] = [];
  const captured = captureDropSource({ items, files } as unknown as DataTransfer);
  items.length = 0;
  await new Promise((r) => setTimeout(r, 20));

  const out = await readCapturedDrop(captured);
  assert.equal(captured.meta.entryCount, 0);
  assert.equal(captured.meta.handleCount, 1);
  assert.deepEqual(
    out.map((f) => relPath(f)),
    ["【快手】物料/姜南溪-测试歌/测试歌.wav"],
  );
});

test("entry 与 handle 均不可用时回退 dataTransfer.files 且抗同步清空", async () => {
  const wav = new File(["wav"], "测试歌.wav", { type: "audio/wav" });
  const items = [{ kind: "file", type: "audio/wav" }];
  const files = [wav];
  const captured = captureDropSource({ items, files } as unknown as DataTransfer);
  items.length = 0;
  files.length = 0;
  await new Promise((r) => setTimeout(r, 10));

  const out = await readCapturedDrop(captured);
  assert.equal(out.length, 1);
  assert.equal(out[0], wav);
});

test("非物料损坏文件或苹果点目录读取失败安全跳过，物料损坏文件明确报错", async () => {
  const brokenNonMaterial = {
    name: "broken.psd",
    isFile: true as const,
    isDirectory: false as const,
    file: (_cb: (f: File) => void, err?: (e: DOMException) => void) =>
      err?.(new DOMException("unreadable", "NotReadableError")),
  };
  const unreadableDotDir = {
    name: ".Trashes",
    isFile: false as const,
    isDirectory: true as const,
    createReader: () => ({
      readEntries: (_cb: (e: unknown[]) => void, err?: (e: DOMException) => void) =>
        err?.(new DOMException("denied", "SecurityError")),
    }),
  };
  const root = fakeEntryDir("【快手】物料", [
    unreadableDotDir,
    fakeEntryDir("姜南溪-容错歌", [
      brokenNonMaterial,
      fakeEntryFile("._容错歌.wav", "garbage"),
      fakeEntryFile("容错歌.wav", "wav"),
    ]),
  ]);

  const captured = captureDropSource({
    items: [{ kind: "file", type: "", webkitGetAsEntry: () => root }],
    files: [],
  } as unknown as DataTransfer);
  const out = await readCapturedDrop(captured);
  assert.deepEqual(
    out.map((f) => relPath(f)),
    ["【快手】物料/姜南溪-容错歌/容错歌.wav"],
  );

  const brokenAudio = {
    name: "bad.wav",
    isFile: true as const,
    isDirectory: false as const,
    file: (_cb: (f: File) => void, err?: (e: DOMException) => void) =>
      err?.(new DOMException("iCloud placeholder", "NotReadableError")),
  };
  const capturedBad = captureDropSource({
    items: [{ kind: "file", type: "", webkitGetAsEntry: () => brokenAudio }],
    files: [],
  } as unknown as DataTransfer);
  await assert.rejects(() => readCapturedDrop(capturedBad), /macOS iCloud 目录请先下载到本地/);
});
