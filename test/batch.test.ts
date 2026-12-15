import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CURRENT_BATCH_FORMAT_VERSION,
  DuplicateCompositionError,
  MissingLocalFilesError,
  applyCreditTableToBatch,
  canAppendImport,
  canRehydrateBatch,
  findManualInterventionIssues,
  prepareCurrentRetry,
  prepareCurrentSkip,
  rehydrateItemsIntoBatch,
  releaseWaitingBatch,
  requireCurrentFormat,
  runBatch,
} from "../src/lib/batch.ts";
import { normalizeMatchKey, type CreditTableIndex } from "../src/lib/credit-table.ts";
import type { Batch, BatchDriver, SubmitOpts } from "../src/lib/batch.ts";
import { parseBatchJobs } from "../src/lib/parseJob.ts";

function makeBatch(automatic = true, finishToList = false): Batch {
  const items = ["甲", "乙"].flatMap((name) => {
    const dir = `物料/歌手A-${name}`;
    const lyricText = `词：作者A\n曲：作者B\n歌词内容 ${name}`;
    const files = [
      Object.assign(new File(["wav"], `${name}.wav`), {}),
      new File(["png"], `${name}.png`),
      new File([lyricText], `${name}.txt`),
    ];
    for (const file of files) {
      Object.defineProperty(file, "webkitRelativePath", { value: `${dir}/${file.name}`, configurable: true });
    }
    return parseBatchJobs({
      files,
      textByRelPath: { [`${dir}/${name}.txt`]: lyricText },
    });
  });
  return {
    formatVersion: CURRENT_BATCH_FORMAT_VERSION,
    items,
    index: 0,
    phase: "ready",
    paused: false,
    autoSubmit: automatic,
    finishToList,
    message: "",
    scanComplete: true,
  };
}

function makeDriver(batch: Batch) {
  const events: string[] = [];
  const submits: SubmitOpts[] = [];
  const port: BatchDriver = {
    save: async (value) => {
      events.push(`save:${value.phase}:${value.index}`);
    },
    navigate: () => {
      events.push("navigate");
    },
    freshPage: async () => {
      events.push("fresh");
    },
    fill: async (item) => {
      events.push(`fill:${item.job.musicName}`);
    },
    submit: async (opts) => {
      submits.push(opts);
      events.push(`submit:${opts.automatic}:${opts.useSaveToList}`);
    },
  };
  return { events, submits, port, signal: new AbortController().signal, batch };
}

test("自动批量发布两首：提交前先持久化状态，末首遵循 finishToList", async () => {
  const b = makeBatch(true, true);
  const { events, submits, port, signal } = makeDriver(b);

  await runBatch(b, port, signal);
  assert.deepEqual(events, ["save:navigating:0", "navigate"]);

  await runBatch(b, port, signal);
  assert.equal(b.index, 1);
  assert.equal(b.phase, "navigating");
  assert.equal(b.items[0]?.status, "submitted");
  assert.equal(submits[0]?.useSaveToList, false);
  assert.equal(events.filter((e) => e === "save:ready:1").length, 0);

  await runBatch(b, port, signal);
  assert.equal(b.phase, "done");
  assert.ok(b.items.every((item) => item.status === "submitted"));
  assert.equal(submits[1]?.useSaveToList, true);
  assert.ok(events.indexOf("save:submitting:0") < events.indexOf("submit:true:false"));
});

test("重复作品自动跳过并继续下一首，末首重复时不触发提交且完成队列", async () => {
  const b = makeBatch(true);
  b.phase = "navigating";
  const { events, port, signal } = makeDriver(b);
  port.submit = async () => {
    throw new DuplicateCompositionError("该歌曲已存在，请勿重复上传");
  };

  await runBatch(b, port, signal);
  assert.equal(b.index, 1);
  assert.equal(b.paused, false);
  assert.equal(b.items[0]?.status, "skipped");
  assert.deepEqual(events.slice(-2), ["save:navigating:1", "navigate"]);

  await runBatch(b, port, signal);
  assert.equal(b.phase, "done");
  assert.ok(b.items.every((item) => item.status === "skipped"));
  assert.match(b.message, /已提交 0 首，重复跳过 2 首/);
});

test("填写或上传失败立即暂停，绝不触发提交", async () => {
  const b = makeBatch(true);
  b.phase = "navigating";
  const { events, port, signal } = makeDriver(b);
  port.fill = async () => {
    throw new Error("音频上传失败：检查不通过");
  };

  await runBatch(b, port, signal);
  assert.equal(b.paused, true);
  assert.equal(b.index, 0);
  assert.equal(b.items[0]?.status, "failed");
  assert.equal(b.message, "音频上传失败：检查不通过");
  assert.ok(!events.some((e) => e.startsWith("submit:") || e === "navigate"));
});

test("人工提交模式等待用户点击后再继续下一首", async () => {
  const b = makeBatch(false);
  b.phase = "navigating";
  const { port, signal } = makeDriver(b);
  let resolveSubmit!: () => void;
  port.submit = async (opts) => {
    assert.equal(opts.automatic, false);
    await new Promise<void>((resolve) => {
      resolveSubmit = resolve;
    });
  };
  const running = runBatch(b, port, signal);
  while (!resolveSubmit) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(b.phase, "review");
  assert.equal(b.index, 0);
  resolveSubmit();
  await running;
  assert.equal(b.index, 1);
  assert.equal(b.phase, "navigating");
});

test("中断恢复与流式扫描等待栅栏工作正常", async () => {
  const b = makeBatch(true, true);
  b.scanComplete = false;
  b.phase = "navigating";
  const { submits, port, signal } = makeDriver(b);

  // 第 1 首完成时队列仍有第 2 首，应直接推进 navigating 而非提前进入 waiting，且不应点保存至列表
  await runBatch(b, port, signal);
  assert.equal(b.phase, "navigating");
  assert.equal(b.index, 1);
  await runBatch(b, port, signal);
  assert.equal(b.phase, "waiting");
  assert.equal(submits[1]?.useSaveToList, false);

  // 追加新项并释放 waiting
  b.items.push({ ...b.items[0]!, id: "item-3", status: "pending" });
  assert.equal(canAppendImport(b), true);
  assert.equal(releaseWaitingBatch(b), true);
  assert.equal(b.phase, "navigating");

  // 中断保护与重填
  b.phase = "submitting";
  await runBatch(b, port, signal);
  assert.equal(b.paused, true);
  assert.match(b.message, /上次操作被刷新或关闭中断/);
  prepareCurrentRetry(b);
  assert.equal(b.phase, "ready");
  assert.equal(b.items[b.index]?.status, "pending");

  assert.doesNotThrow(() => requireCurrentFormat(b));
  assert.throws(() => requireCurrentFormat({ ...b, formatVersion: 99 }), /不受支持/);
});

test("缺失必填项或空歌词时填完可用信息后暂停提示人工处理，并支持跳过当前首", async () => {
  const b = makeBatch(true, false);
  b.phase = "navigating";
  const { events, port, signal } = makeDriver(b);
  port.fill = async (item) => {
    events.push(`fill:${item.id}`);
    if (item.id === b.items[0]!.id) return { needsManual: "缺少作曲、歌词文件为空" };
  };
  await runBatch(b, port, signal);
  assert.equal(b.paused, true);
  assert.equal(b.phase, "review");
  assert.equal(b.index, 0);
  assert.match(b.message, /需人工处理「甲」（缺少作曲、歌词文件为空）/);
  assert.ok(!events.some((e) => e.startsWith("submit:")));

  prepareCurrentSkip(b);
  assert.equal(b.items[0]?.status, "skipped");
  assert.equal(b.index, 1);
  assert.equal(b.phase, "ready");
  assert.equal(b.paused, false);

  assert.deepEqual(
    findManualInterventionIssues(
      {
        ...b.items[0]!.job,
        musicName: "12345678901234567890123456789012",
        lyricist: "",
        composer: "",
        audiovisualOwner: "",
      },
      new File([], "empty.txt"),
    ),
    ["歌曲名称超过30字（当前32字，需精简2字）", "缺少词作者", "缺少曲作者"],
  );
  assert.deepEqual(
    findManualInterventionIssues({
      ...b.items[0]!.job,
      audiovisualOwner: "1234567890123456789012345678901",
    }),
    ["录音录像创作者超过30字（当前31字，需精简1字）"],
  );
});

test("异步 navigate、MissingLocalFilesError 断点暂停与 rehydrateItemsIntoBatch 续传回填", async () => {
  const b = makeBatch(true, false);
  b.phase = "navigating";
  const events: string[] = [];
  const { port, signal } = makeDriver(b);
  port.navigate = async () => {
    await new Promise((r) => setTimeout(r, 5));
    events.push("async-nav");
  };

  // 1) MissingLocalFilesError 发生在填充前：应暂停在 ready + pending，而不是 marked failed
  port.fill = async () => {
    throw new MissingLocalFilesError("第 1 首未在本地缓存窗口内");
  };
  await runBatch(b, port, signal);
  assert.equal(b.paused, true);
  assert.equal(b.phase, "ready");
  assert.equal(b.items[0]?.status, "pending");
  assert.match(b.message, /未在本地缓存窗口内/);
  assert.equal(canRehydrateBatch(b, true), true);
  assert.equal(canRehydrateBatch(b, false), false);

  // 2) rehydrateItemsIntoBatch：跳过已完成项，回填缺失项文件，并追加新发现的尾项
  const freshItems = makeBatch(true, false).items;
  b.items[0]!.status = "submitted";
  b.items[0]!.files = [];
  b.items[1]!.files = [];
  b.index = 1;
  b.paused = true;
  b.phase = "ready";

  const extra = { ...freshItems[0]!, id: "item-extra" };
  const res = rehydrateItemsIntoBatch(b, [...freshItems, extra]);
  assert.equal(res.skippedCompleted, 1);
  assert.equal(res.rehydrated, 1);
  assert.equal(res.added, 1);
  assert.equal(b.items[0]!.files.length, 0);
  assert.equal(b.items[1]!.files.length, 3);

  // 3) 异步 navigate 成功执行
  b.paused = false;
  b.phase = "ready";
  port.fill = async () => undefined;
  await runBatch(b, port, signal);
  assert.deepEqual(events, ["async-nav"]);
});

test("applyCreditTableToBatch 仅更新未提交/未跳过曲目，保留已提交项", () => {
  const b = makeBatch(true, false);
  b.items[0]!.status = "submitted";
  b.items[1]!.status = "pending";

  const k0 = `${normalizeMatchKey("歌手A")}||${normalizeMatchKey("甲")}`;
  const k1 = `${normalizeMatchKey("歌手A")}||${normalizeMatchKey("乙")}`;
  const table: CreditTableIndex = {
    fileNames: ["batch.xlsx"],
    rowCount: 2,
    updatedAt: 2,
    byArtistFullTitle: {
      [k0]: { lyricist: "新词0", composer: "新曲0" },
      [k1]: { lyricist: "新词1", composer: "新曲1" },
    },
    byArtistBaseTitle: {},
    byFullTitle: {},
    byBaseTitle: {},
  };

  assert.equal(applyCreditTableToBatch(b, table), 1);
  assert.equal(b.items[0]!.job.lyricist, "作者A");
  assert.equal(b.items[1]!.job.lyricist, "新词1");
  assert.equal(b.items[1]!.job.composer, "新曲1");
  assert.equal(b.items[1]!.job.creditSource, "表格");
});
