import {
  CURRENT_BATCH_FORMAT_VERSION, applyCreditTableToBatch, batchCompletionMessage,
  findManualInterventionIssues, prepareCurrentRetry, prepareCurrentSkip,
  rehydrateItemsIntoBatch, releaseWaitingBatch, requireCurrentFormat, runBatch, validateBatch,
  type Batch,
} from "../lib/batch";
import type { CreditTableIndex } from "../lib/credit-table";
import { applyCreditTableToJob } from "../lib/parseJob";
import type { LogLine, PublishQueueItem } from "../lib/types";
import { isExtensionContextInvalidated } from "./memory";
import { appendBatchFiles, clearBatch, ensureItemFiles, itemNeedsLocalFiles, loadBatch, saveBatch, setStorageWarningHandler } from "./batch-store";
import { isBlankUploadForm, isOccupiedUploadForm, isOnUploadPage, navigateToUploadPage, submitAndWait, waitForFreshUploadPage } from "./batch-page";
import { runPublish } from "./publish";
import { recordDiag, recordError, recordXhrTrace, setDiagRuntimeState, type XhrTraceEntry } from "./diagnostics";
import { SEL_FORM, UPLOAD_HASH, XHR_TRACE_EVENT } from "./sitemap";

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("message", (event) => {
    if (event.source === window && event.origin === location.origin && event.data?.type === XHR_TRACE_EVENT && event.data?.trace) {
      recordXhrTrace(event.data.trace as XhrTraceEntry);
    }
  });
}

export let currentBatch: Batch | null = null;
export let busy = false;
export let notice = "";
export let humanAction = "";

function setHumanAction(message: string): void {
  humanAction = message;
  changed();
}

export const logs: LogLine[] = [];
const updates = new EventTarget();
const knownItemIds = new Set<string>();
let aborter: AbortController | null = null;
let initialized: Promise<void> | undefined;
let persistence: Promise<void> = Promise.resolve();
let executeRequested = false;
let latestCreditTable: CreditTableIndex | null = null;

setStorageWarningHandler((detail) => recordDiag("warn", "controller", "IDB_QUOTA_DEGRADED", detail));

function syncKnownItemIds(batch: Batch | null): void {
  knownItemIds.clear();
  for (const item of batch?.items ?? []) knownItemIds.add(item.id);
}

function persist<T>(operation: () => Promise<T>): Promise<T> {
  const result = persistence.then(operation, operation);
  persistence = result.then(() => undefined, () => undefined);
  return result;
}

async function withPublisherLock(fn: (acquired: boolean) => Promise<void>): Promise<void> {
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") { await fn(true); return; }
  try {
    await navigator.locks.request("ks-pub-publisher", { ifAvailable: true }, (lock) => fn(Boolean(lock)));
  } catch (error) {
    if (error instanceof DOMException && (error.name === "SecurityError" || error.name === "NotSupportedError")) { await fn(true); return; }
    throw error;
  }
}

let lastDiagStep = "";

function changed(): void {
  const b = currentBatch;
  setDiagRuntimeState({
    phase: b?.phase ?? "idle", paused: Boolean(b?.paused), busy,
    index: b?.index ?? 0, total: b?.items.length ?? 0, currentSong: b?.items[b.index]?.job.musicName ?? "",
    lastStep: lastDiagStep, message: notice || b?.message || "", errorCode: b?.paused || notice ? undefined : "",
  });
  updates.dispatchEvent(new Event("change"));
}

export function subscribe(listener: () => void): void { updates.addEventListener("change", listener); }

const STAGE_NAMES: Record<string, string> = {
  fields: "填写文本信息", screenshot: "上传播放器截图", audio: "上传音频", lyric: "上传歌词", review: "终检完成",
};

function log(line: LogLine): void {
  logs.push(line);
  if (logs.length > 150) logs.shift();
  lastDiagStep = line.step;
  recordDiag(line.ok ? "info" : "error", "publish", `STEP_${line.step.toUpperCase()}`, line.msg);
  changed();
}

async function save(batch: Batch): Promise<void> {
  await persist(() => saveBatch(batch));
  currentBatch = batch;
  changed();
}

export function initializeBatch(): Promise<void> {
  return (initialized ??= (async () => {
    try {
      let canRun = false;
      await withPublisherLock(async (acquired) => {
        if (!acquired) {
          notice = "另一个标签页正在上传，请回到那个标签页操作；当前标签页未修改队列。";
          return;
        }
        currentBatch = await loadBatch();
        syncKnownItemIds(currentBatch);
        if (currentBatch && isExtensionContextInvalidated(currentBatch.message)) {
          await clearBatch();
          currentBatch = null;
          notice = "已清除扩展更新时中断的不完整队列，请重新拖入物料文件夹。";
          return;
        }
        if (currentBatch && currentBatch.phase !== "done" && currentBatch.formatVersion !== CURRENT_BATCH_FORMAT_VERSION) {
          currentBatch.paused = true;
          currentBatch.message = "此队列版本不受支持，请清除本地队列后重新拖入物料文件夹";
          await save(currentBatch);
          return;
        }
        if (currentBatch && ["filling", "submitting", "review"].includes(currentBatch.phase)) {
          const refreshWarning = currentBatch.message.startsWith("刷新后网页表单可能已清空");
          const wasRunningBeforeReload = !currentBatch.paused || refreshWarning;
          const blankRecover =
            currentBatch.phase === "filling" &&
            wasRunningBeforeReload &&
            isOnUploadPage() &&
            isBlankUploadForm();
          if (blankRecover) {
            const item = currentBatch.items[currentBatch.index];
            if (item) item.status = "pending";
            if (itemNeedsLocalFiles(currentBatch, currentBatch.index)) {
              currentBatch.phase = "ready";
              currentBatch.paused = true;
              currentBatch.message = `第 ${currentBatch.index + 1} 首未在本地缓存窗口内，请重新拖入原物料文件夹从当前进度继续`;
            } else {
              currentBatch.phase = "navigating";
              currentBatch.paused = false;
              currentBatch.message = `检测到空白上传页，自动重新上传第 ${currentBatch.index + 1}/${currentBatch.items.length} 首`;
            }
            await save(currentBatch);
          } else if (!currentBatch.paused) {
            currentBatch.paused = true;
            currentBatch.message =
              "刷新后网页表单可能已清空，本地队列仍保留。尚未提交请点「确认未提交，重填当前首」；已提交请核实后点「已在平台核实提交成功，继续」";
            await save(currentBatch);
          }
        }
        canRun = Boolean(currentBatch && !currentBatch.paused && currentBatch.phase !== "done");
      });
      changed();
      if (canRun) void execute();
    } catch (error) {
      notice = (error as Error).message;
      recordError("controller", error);
      changed();
    }
  })());
}

async function execute(): Promise<void> {
  if (busy || !currentBatch) return;
  busy = true;
  let resumeInPlace = false;
  aborter = new AbortController();
  let lastProgressAt = Date.now();
  const markProgress = () => { lastProgressAt = Date.now(); };
  const watchdog = window.setInterval(() => {
    if (!aborter || aborter.signal.aborted || humanAction) return;
    if (Date.now() - lastProgressAt > 120_000) {
      aborter.abort(new Error("超过 2 分钟没有检测到进展，已自动暂停并保留当前页面；请排查网络后重试当前首"));
    }
  }, 5_000);
  changed();

  try {
    await withPublisherLock(async (acquired) => {
      if (!acquired) throw new Error("另一个标签页正在运行上传任务，请先在那个标签页暂停");
      const batch = currentBatch;
      if (!batch) throw new Error("未找到已保存的队列");
      requireCurrentFormat(batch);
      currentBatch = batch;
      const signal = aborter!.signal;
      await runBatch(batch, {
        save: async (next) => { markProgress(); await save(next); markProgress(); },
        navigate: () => navigateToUploadPage(signal),
        freshPage: () => waitForFreshUploadPage(signal),
        fill: async (item) => {
          logs.length = 0; markProgress();
          await ensureItemFiles(batch, batch.index);
          const lyricFile = item.job.lyricFileIndex >= 0 ? item.files[item.job.lyricFileIndex] : undefined;
          const manualIssues = findManualInterventionIssues(item.job, lyricFile);
          let result;
          try {
            result = await runPublish(item.job, {
              files: item.files, signal, manualIssues,
              log: (line) => { markProgress(); log(line); },
              onStep: (step) => { markProgress(); batch.message = `${batch.index + 1}/${batch.items.length} · ${item.job.musicName} · ${STAGE_NAMES[step] ?? step}`; changed(); },
              onProgress: (detail) => { markProgress(); batch.message = `${batch.index + 1}/${batch.items.length} · ${item.job.musicName} · ${detail}`; changed(); },
            });
          } catch (error) {
            log({ step: "exception", ok: false, msg: error instanceof Error ? error.message : String(error), ts: Date.now() });
            throw error;
          }
          if (!result.ok) throw new Error(logs.at(-1)?.msg || `填写失败：${result.step}`);
          return result.needsManual ? { needsManual: result.needsManual } : undefined;
        },
        submit: (opts) => submitAndWait({ ...opts, signal, onHumanAction: (m) => { markProgress(); setHumanAction(m); } }),
      }, signal);
      resumeInPlace = batch.phase === "navigating" && !batch.paused && !signal.aborted && isOnUploadPage();
    });
  } catch (error) {
    notice = (error as Error).message; recordError("controller", error);
  } finally {
    window.clearInterval(watchdog);
    humanAction = ""; busy = false; aborter = null; changed();
    const rerun = resumeInPlace || executeRequested;
    executeRequested = false;
    if (rerun) window.setTimeout(() => void execute(), 0);
  }
}

function requestExecute(): void { if (busy) executeRequested = true; else void execute(); }

async function prepareUploadRouteForNewQueue(): Promise<void> {
  if (isOnUploadPage() && document.querySelector(SEL_FORM)) return;
  if (!isOnUploadPage()) location.hash = UPLOAD_HASH;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (isOnUploadPage() && document.querySelector(SEL_FORM)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("未能打开快手词曲上传页，请检查登录状态后重试");
}

export async function startBatch(
  items: PublishQueueItem[],
  autoSubmit: boolean,
  finishToList: boolean,
  scanComplete = true,
  awaitingTableConfirm = false,
): Promise<void> {
  await initializeBatch();
  validateBatch(items);

  if (currentBatch && currentBatch.phase !== "done") {
    requireCurrentFormat(currentBatch);
    if (currentBatch.paused) throw new Error("当前队列已暂停，请先继续或处理当前首，再追加下一批文件");
    currentBatch.scanComplete = false;
    currentBatch.message = `正在追加下一批；当前共 ${currentBatch.items.length} 首待处理…`;
    await save(currentBatch);
    await appendBatchItems(items);
    return;
  }

  if (busy) throw new Error("上传器正在收尾，请稍后再加入下一批文件");
  if (isOnUploadPage() && isOccupiedUploadForm() && currentBatch?.phase !== "done") {
    throw new Error("当前页面已有未清空的填写内容，请先处理或刷新空白上传页后再拖入");
  }

  await prepareUploadRouteForNewQueue();

  if (latestCreditTable) {
    for (const item of items) applyCreditTableToJob(item.job, latestCreditTable);
  }
  const waitTable = Boolean(awaitingTableConfirm && !latestCreditTable);
  const startBlank = isOnUploadPage() && isBlankUploadForm();
  const batch: Batch = {
    formatVersion: CURRENT_BATCH_FORMAT_VERSION,
    items,
    index: 0,
    phase: startBlank ? "navigating" : "ready",
    paused: waitTable,
    awaitingTableConfirm: waitTable,
    autoSubmit,
    finishToList,
    scanComplete,
    message: waitTable
      ? "尚未导入词曲表格（.xlsx），已暂停待命：请先在上方「① 词曲表格」导入 .xlsx（支持边扫描边导入），或点「确认无表格，直接开传」"
      : `已识别 ${items.length} 首作品，保存首首并立即开始…`,
  };
  busy = true; notice = ""; changed();
  let created = false;
  try {
    await withPublisherLock(async (acquired) => {
      if (!acquired) throw new Error("另一个标签页正在运行上传任务，请先在那里暂停");
      const saved = await loadBatch();
      if (saved && saved.phase !== "done") throw new Error("本标签页已有未完成队列，请刷新页面读取最新进度后处理");
      await persist(() => saveBatch(batch, true));
      currentBatch = batch; syncKnownItemIds(batch); created = true;
    });
  } finally { busy = false; changed(); }
  if (!created) return;
  if (currentBatch?.awaitingTableConfirm && latestCreditTable) {
    void syncCreditTable(latestCreditTable, true);
  } else if (!currentBatch?.paused) {
    void execute();
  }
}

export async function appendBatchItems(items: PublishQueueItem[]): Promise<void> {
  if (!items.length) return;
  validateBatch(items);
  const batch = currentBatch;
  if (!batch || batch.phase === "done" || batch.scanComplete !== false) throw new Error("当前没有可追加的扫描队列");
  requireCurrentFormat(batch);
  const additions: PublishQueueItem[] = [];
  for (const item of items) {
    if (knownItemIds.has(item.id)) continue;
    knownItemIds.add(item.id);
    if (latestCreditTable) applyCreditTableToJob(item.job, latestCreditTable);
    additions.push(item);
  }
  if (!additions.length) return;
  const startIndex = batch.items.length;
  batch.items.push(...additions);
  const resume = releaseWaitingBatch(batch);
  if (!resume && !batch.paused) batch.message = `已识别 ${batch.items.length} 首作品，继续扫描并上传…`;
  await persist(() => appendBatchFiles(batch, startIndex));
  changed();
  if (resume) requestExecute();
}

export async function finishBatchScan(): Promise<void> {
  const batch = currentBatch;
  if (!batch || batch.scanComplete !== false) return;
  batch.scanComplete = true;
  let resume = false;
  if (batch.phase === "waiting") {
    if (batch.index === batch.items.length) {
      batch.phase = "done";
      if (!batch.paused) batch.message = batchCompletionMessage(batch);
    } else {
      batch.phase = "ready";
      if (!batch.paused) batch.message = `扫描完成，共 ${batch.items.length} 首；准备继续上传`;
      resume = !batch.paused;
    }
  } else if (!batch.paused) {
    batch.message = `扫描完成，共 ${batch.items.length} 首；正在继续上传`;
  }
  await save(batch);
  if (resume) void execute();
}

export async function pauseBatch(): Promise<void> {
  if (!currentBatch) return;
  currentBatch.paused = true;
  currentBatch.message = "正在暂停；当前页面及进度会保留…";
  aborter?.abort(new Error("已暂停"));
  changed();
  await save(currentBatch);
}

export async function resumeBatch(): Promise<void> {
  if (busy || !currentBatch) return;
  requireCurrentFormat(currentBatch);
  if (currentBatch.awaitingTableConfirm) {
    throw new Error("请先导入词曲表格（.xlsx），或点击「确认无表格，直接开传」");
  }
  if (["filling", "submitting"].includes(currentBatch.phase)) {
    throw new Error("中断的上传或提交需要先核对结果，请使用下方恢复操作");
  }
  currentBatch.paused = false;
  notice = "";
  await save(currentBatch);
  void execute();
}

export async function confirmWithoutTable(): Promise<void> {
  if (busy || !currentBatch) return;
  requireCurrentFormat(currentBatch);
  currentBatch.awaitingTableConfirm = false;
  currentBatch.message = "已确认无表格，按歌词/默认「/」开始上传…";
  await resumeBatch();
}

export async function syncCreditTable(
  table: CreditTableIndex | null,
  applyToCurrent: boolean,
): Promise<{ updated: number; autoStarted: boolean }> {
  latestCreditTable = table;
  if (!applyToCurrent || !currentBatch || currentBatch.phase === "done" || busy) {
    return { updated: 0, autoStarted: false };
  }
  requireCurrentFormat(currentBatch);
  const updated = applyCreditTableToBatch(currentBatch, table);
  const autoStarted = Boolean(table && currentBatch.awaitingTableConfirm);
  if (autoStarted) {
    currentBatch.awaitingTableConfirm = false;
    currentBatch.paused = false;
    currentBatch.message = `已载入词曲表格（${table!.rowCount} 条），更新 ${updated} 首词曲，立即开始上传…`;
  }
  if (updated > 0 || autoStarted) {
    await save(currentBatch);
    if (autoStarted) requestExecute();
  }
  return { updated, autoStarted };
}

export async function retryCurrent(): Promise<void> {
  if (busy || !currentBatch) return;
  requireCurrentFormat(currentBatch); prepareCurrentRetry(currentBatch);
  await resumeBatch();
}

export async function skipCurrent(): Promise<void> {
  if (busy || !currentBatch) return;
  requireCurrentFormat(currentBatch); prepareCurrentSkip(currentBatch);
  notice = ""; await save(currentBatch);
  if (!currentBatch.paused && currentBatch.phase === "ready") void execute();
}

export async function confirmSubmitted(): Promise<void> {
  if (!currentBatch || !["review", "submitting"].includes(currentBatch.phase)) return;
  const batch = currentBatch;
  const index = batch.index;
  if (busy) {
    aborter?.abort(new Error("用户已核实提交成功"));
    const deadline = Date.now() + 15_000;
    while (busy && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    if (busy) throw new Error("停止当前任务超时，队列与页面均已保留；请刷新后再核实");
  }
  if (currentBatch !== batch || batch.index !== index || !["review", "submitting"].includes(batch.phase)) return;
  requireCurrentFormat(currentBatch);
  currentBatch.items[currentBatch.index]!.status = "submitted";
  currentBatch.index++;
  const atEnd = currentBatch.index === currentBatch.items.length;
  currentBatch.phase = atEnd ? (currentBatch.scanComplete === false ? "waiting" : "done") : "ready";
  currentBatch.message = currentBatch.phase === "done"
    ? batchCompletionMessage(currentBatch)
    : currentBatch.phase === "waiting"
      ? "已完成当前已识别作品，等待后续项目扫描…"
      : `已确认提交 ${currentBatch.index}/${currentBatch.items.length} 首`;
  await resumeBatch();
}

export async function discardBatch(): Promise<void> {
  if (busy) throw new Error("请先暂停任务");
  await withPublisherLock(async (acquired) => {
    if (!acquired) throw new Error("另一个标签页正在上传，不能清除它使用的队列");
    await persist(() => clearBatch());
    currentBatch = null; knownItemIds.clear(); logs.length = 0; notice = ""; lastDiagStep = "";
    recordDiag("info", "controller", "BATCH_CLEARED", "本地队列已清除");
    changed();
  });
}

export function needsLocalFilesForCurrent(): boolean {
  return Boolean(currentBatch && itemNeedsLocalFiles(currentBatch, currentBatch.index));
}

export async function rehydrateBatchItems(
  items: PublishQueueItem[],
): Promise<{ rehydrated: number; skippedCompleted: number; added: number; resumed: boolean }> {
  if (!items.length) return { rehydrated: 0, skippedCompleted: 0, added: 0, resumed: false };
  const batch = currentBatch;
  if (!batch || batch.phase === "done") throw new Error("当前没有可续传的队列");
  requireCurrentFormat(batch);
  if (latestCreditTable) for (const item of items) applyCreditTableToJob(item.job, latestCreditTable);
  const res = rehydrateItemsIntoBatch(batch, items);
  for (const item of items) knownItemIds.add(item.id);
  let resumed = false;
  if (!itemNeedsLocalFiles(batch, batch.index) && batch.paused && !batch.awaitingTableConfirm && batch.phase === "ready") {
    batch.paused = false; notice = "";
    batch.message = `已恢复第 ${batch.index + 1}/${batch.items.length} 首素材，继续上传…`;
    resumed = true;
  }
  if (res.rehydrated > 0 || res.added > 0 || resumed) {
    await persist(() => appendBatchFiles(batch, 0));
    changed();
    if (resumed) requestExecute();
  }
  return { ...res, resumed };
}
