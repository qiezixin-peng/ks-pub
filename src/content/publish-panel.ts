import { CURRENT_BATCH_FORMAT_VERSION, canAppendImport, canRehydrateBatch, findManualInterventionIssues, type Batch } from "../lib/batch";
import { type CreditTableIndex } from "../lib/credit-table";
import { applyRelativePaths } from "../lib/parseJob";
import type { UploadType } from "../lib/types";
import { APP_VERSION } from "../lib/version";
import {
  appendBatchItems, busy, confirmSubmitted, confirmWithoutTable, currentBatch, discardBatch,
  finishBatchScan, humanAction, initializeBatch, logs, needsLocalFilesForCurrent, notice,
  pauseBatch, rehydrateBatchItems, resumeBatch, retryCurrent, skipCurrent, startBatch,
  subscribe, syncCreditTable,
} from "./batch-controller";
import { runMaterialImport, type ImportSource } from "./batch-importer";
import { readFormFieldValues } from "./batch-page";
import { clearCreditTable } from "./batch-store";
import { createCreditTableBar } from "./credit-table-bar";
import { clearDiagnostics, getDiagSnapshot, recordDiag, syncPanelAttributes } from "./diagnostics";
import { captureDropSource } from "./drop-files";
import {
  MEMORY_ERROR_EVENT, assertExtensionContext, clearMemory,
  isExtensionContextInvalidated, readMemory, rememberSafely, writeMemory,
} from "./memory";
import { probePage } from "./probe";
import { createQueueListRenderer } from "./queue-list";
import { PANEL_ROOT_ID, SEL_AUDIO_ITEM, SEL_FORM, SEL_IMG_PREVIEW, SEL_LYRIC_NAME } from "./sitemap";

const MAX_SKIPPED_DOM_ITEMS = 200;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export function buildPublishPanel(body: HTMLElement): void {
  body.textContent = "";

  const options = el("details", "ks-pub-section ks-pub-prefs");
  options.append(el("summary", "", "填写偏好 · 自动记住"));
  const uploadTypeLabel = el("label", "ks-pub-kv");
  const uploadType = el("select", "ks-pub-inp");
  uploadType.setAttribute("aria-label", "上传类型");
  for (const value of ["词曲作品", "词作品", "曲作品"] as const) {
    const opt = document.createElement("option");
    opt.value = value; opt.textContent = value; uploadType.append(opt);
  }
  uploadTypeLabel.append(el("span", "ks-pub-k", "上传类型"), uploadType);
  options.append(uploadTypeLabel);

  const checkField = (labelText: string, defaultChecked: boolean) => {
    const label = el("label", "ks-pub-kv");
    const input = el("input", "ks-pub-chk");
    input.type = "checkbox"; input.checked = defaultChecked;
    label.append(el("span", "ks-pub-k", labelText), input);
    options.append(label);
    return input;
  };
  const autoSubmit = checkField("填完自动提交", true);
  const finishToList = checkField("末首保存至列表", false);
  options.append(el("div", "ks-pub-status", "固定规则：「录音录像创作者」按表格填写（空白或缺失则跳过不填）；仅上传播放器截图、音频与歌词，自动跳过曲谱与权利证明。"));
  const forget = el("button", "ks-pub-next", "清除长期记忆");
  forget.type = "button";
  options.append(forget);

  let settingsReady = false;
  let settingsError = "";
  const editedSettings = new Set<string>();
  const restoreSettings = Promise.all([
    readMemory<UploadType>("setting:uploadType").then((saved) => {
      if (!editedSettings.has("uploadType") && (saved === "词曲作品" || saved === "词作品" || saved === "曲作品")) uploadType.value = saved;
    }),
    readMemory<boolean>("setting:autoSubmit").then((saved) => { if (!editedSettings.has("autoSubmit") && typeof saved === "boolean") autoSubmit.checked = saved; }),
    readMemory<boolean>("setting:finishToList").then((saved) => { if (!editedSettings.has("finishToList") && typeof saved === "boolean") finishToList.checked = saved; }),
  ])
    .catch(() => { settingsError = "无法读取填写偏好，请重新加载扩展后刷新页面。"; })
    .finally(() => { settingsReady = true; render(); });

  uploadType.addEventListener("change", () => { editedSettings.add("uploadType"); rememberSafely(writeMemory("setting:uploadType", uploadType.value as UploadType)); });
  autoSubmit.addEventListener("change", () => { editedSettings.add("autoSubmit"); rememberSafely(writeMemory("setting:autoSubmit", autoSubmit.checked)); });
  finishToList.addEventListener("change", () => { editedSettings.add("finishToList"); rememberSafely(writeMemory("setting:finishToList", finishToList.checked)); });

  const drop = el("div", "ks-pub-drop");
  const dropTitle = el("div", "ks-pub-drop-title", "② 拖入物料文件夹（自动批量上传）");
  const dropSub = el("div", "ks-pub-drop-sub", "未导表：拖入物料后先扫描待命，补导表格自动开传，或手动确认无表格开传");
  const dropActions = el("div", "ks-pub-drop-actions");
  const picker = el("input", "ks-pub-file");
  picker.type = "file"; picker.webkitdirectory = true; picker.multiple = true;
  const stopScanBtn = el("button", "ks-pub-next ks-pub-stop-scan", "停止扫描");
  stopScanBtn.type = "button"; stopScanBtn.hidden = true;
  dropActions.append(picker, stopScanBtn);
  drop.append(dropTitle, dropSub, dropActions);

  const status = el("div", "ks-pub-status");
  status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
  const progress = el("progress", "ks-pub-progress");
  progress.setAttribute("aria-label", "本批上传进度");
  const progressText = el("div", "ks-pub-progress-text");
  const batchMeta = el("div", "ks-pub-batch-meta"); batchMeta.hidden = true;
  const humanNotice = el("div", "ks-pub-human");
  humanNotice.setAttribute("role", "status"); humanNotice.setAttribute("aria-live", "polite");

  const errors = el("div", "ks-pub-logline err");
  const skippedReport = el("details", "ks-pub-section ks-pub-skipped");
  const skippedSummary = el("summary", "", "");
  const copySkippedBtn = el("button", "ks-pub-next ks-pub-copy-skipped", "复制全部明细");
  copySkippedBtn.type = "button";
  const skippedList = el("div", "ks-pub-skipped-list");
  skippedReport.append(skippedSummary, copySkippedBtn, skippedList); skippedReport.hidden = true;

  const controls = el("div", "ks-pub-actions");
  const recover = el("div", "ks-pub-recover");
  const pause = el("button", "ks-pub-run", "暂停");
  const pauseHint = el("div", "ks-pub-status");
  const retry = el("button", "ks-pub-next", "确认未提交，重填当前首");
  const confirmed = el("button", "ks-pub-next", "已在平台核实提交成功，继续");
  const skipBtn = el("button", "ks-pub-next", "跳过当前首，继续下一首");
  const clear = el("button", "ks-pub-next", "清空队列");
  for (const btn of [pause, retry, confirmed, skipBtn, clear]) btn.type = "button";
  controls.append(pause, clear);
  recover.append(retry, confirmed, skipBtn);

  const queue = el("div", "ks-pub-queue");
  const logBox = el("div", "ks-pub-log");
  const diagActions = el("div", "ks-pub-actions");
  const diagnose = el("button", "ks-pub-next", "显示启动诊断");
  const copyDiag = el("button", "ks-pub-next", "复制诊断日志");
  const clearDiag = el("button", "ks-pub-next", "清空日志");
  for (const btn of [diagnose, copyDiag, clearDiag]) btn.type = "button";
  diagActions.append(diagnose, copyDiag, clearDiag);
  const diagnostic = el("textarea", "ks-pub-inp");
  diagnostic.readOnly = true; diagnostic.hidden = true; diagnostic.rows = 10;
  const technical = el("details", "ks-pub-section ks-pub-technical");
  technical.append(el("summary", "", "技术信息 · 排查问题时打开"), diagActions, diagnostic, logBox);

  let localError = "";
  let importStage = "";
  let importing = false;
  let importAborter: AbortController | null = null;
  let skippedFailures: string[] = [];
  let skippedRendered = false;
  let activeCreditTable: CreditTableIndex | null = null;
  let tableStatusNote = "";
  let tableRevision = 0;

  let statBatch: Batch | null = null;
  let statKey = "";
  let statSubmitted = 0;
  let statSkipped = 0;
  let statAoFilled = 0;
  let statTableMissed = 0;
  let statDefaultCredit = 0;
  let statManual = 0;

  const queueList = createQueueListRenderer(queue);
  const tableBar = createCreditTableBar({
    onChange: (table, source) => {
      activeCreditTable = table;
      tableRevision++;
      if (source === "restore") {
        void syncCreditTable(table, false);
        if (table && !currentBatch) tableStatusNote = `已载入词曲表格（${table.rowCount} 条），拖入物料目录即可使用`;
        render();
        return;
      }
      void syncCreditTable(table, true)
        .then(({ updated, autoStarted }) => {
          if (autoStarted) tableStatusNote = "";
          else if (table) {
            tableStatusNote = currentBatch && currentBatch.phase !== "done"
              ? (["filling", "review", "submitting"].includes(currentBatch.phase) && updated > 0
                ? `已更新 ${updated} 首未上传作品词曲；若当前首已在左侧填完，点「确认未提交，重填当前首」可刷新`
                : `已载入词曲表格（${table.rowCount} 条），已更新 ${updated} 首未传词曲`)
              : `已载入词曲表格（${table.rowCount} 条），拖入物料目录即可使用`;
          } else tableStatusNote = updated > 0 ? `已清除词曲表格，${updated} 首未传作品已回退歌词 / 默认「/」` : "";
          render();
        })
        .catch((error) => { localError = (error as Error).message; render(); });
      render();
    },
    onError: (msg) => { localError = msg; render(); errors.scrollIntoView({ block: "nearest" }); },
    isBusy: () => busy,
  });
  const restoreTable = tableBar.loadSaved();

  const blockedMessage = () =>
    currentBatch?.paused && ["filling", "review", "submitting"].includes(currentBatch.phase)
      ? "旧任务已暂停，尚未提交请点击「确认未提交，重填当前首」。要换一批物料，请先点击「清空队列」。"
      : busy
        ? "上传器正在切换状态，请稍后再拖入。"
        : "已有未完成队列，请点击「继续」，或先「清空队列」再拖入文件夹。";

  function syncSkippedDom(): void {
    if (!skippedReport.open || skippedRendered) return;
    skippedRendered = true;
    skippedList.textContent = "";
    const frag = document.createDocumentFragment();
    const limit = Math.min(skippedFailures.length, MAX_SKIPPED_DOM_ITEMS);
    for (let i = 0; i < limit; i++) frag.append(el("div", "", `• ${skippedFailures[i]}`));
    if (skippedFailures.length > MAX_SKIPPED_DOM_ITEMS) {
      frag.append(el("div", "", `…其余 ${skippedFailures.length - MAX_SKIPPED_DOM_ITEMS} 个未通过文件夹已省略`));
    }
    skippedList.append(frag);
  }
  skippedReport.addEventListener("toggle", syncSkippedDom);

  function readProgressStats(batch: Batch): {
    submitted: number; skipped: number; aoFilled: number; tableMissed: number; defaultCredit: number; manual: number;
  } {
    const key = `${tableRevision}:${Boolean(activeCreditTable)}:${batch.items.length}:${batch.index}:${batch.phase}:${batch.items[batch.index]?.status ?? ""}:${batch.items[batch.index - 1]?.status ?? ""}`;
    if (batch !== statBatch || key !== statKey) {
      statBatch = batch; statKey = key;
      let submitted = 0, skipped = 0, aoFilled = 0, tableMissed = 0, defaultCredit = 0, manual = 0;
      for (const item of batch.items) {
        if (item.status === "submitted") submitted++;
        else if (item.status === "skipped") skipped++;
        if (item.job.audiovisualOwner.trim()) aoFilled++;
        if (activeCreditTable && item.job.tableMatched === false) tableMissed++;
        if (item.job.creditSource?.includes("默认/")) defaultCredit++;
        if (findManualInterventionIssues(item.job).length > 0) manual++;
      }
      statSubmitted = submitted; statSkipped = skipped; statAoFilled = aoFilled;
      statTableMissed = tableMissed; statDefaultCredit = defaultCredit; statManual = manual;
    }
    return {
      submitted: statSubmitted, skipped: statSkipped, aoFilled: statAoFilled,
      tableMissed: statTableMissed, defaultCredit: statDefaultCredit, manual: statManual,
    };
  }

  function render(): void {
    const batch = currentBatch;
    const rehydratable = canRehydrateBatch(batch, needsLocalFilesForCurrent());
    const appendable = canAppendImport(batch);
    const active = importing || busy || Boolean(batch && batch.phase !== "done");

    picker.disabled = importing || (!appendable && !rehydratable && active) || !settingsReady || Boolean(settingsError);
    stopScanBtn.hidden = !importing;
    stopScanBtn.disabled = !importing;
    uploadType.disabled = active || !settingsReady || Boolean(settingsError);
    autoSubmit.disabled = active || !settingsReady || Boolean(settingsError);
    finishToList.disabled = active || !settingsReady || Boolean(settingsError);
    forget.disabled = busy || importing || !settingsReady;
    tableBar.setDisabled(busy);

    dropSub.textContent = rehydratable
      ? "请重新拖入原物料文件夹从当前断点继续（已提交作品会自动跳过）"
      : activeCreditTable
        ? `已绑定词曲表（${activeCreditTable.rowCount} 条），拖入目录即刻流式开传（跳过封面 / 曲谱 / 权利证明）`
        : "未导表：拖入物料后先扫描待命，补导表格自动开传，或手动确认无表格开传";

    status.textContent = importing
      ? importStage
      : !settingsReady
        ? "正在读取填写偏好…"
        : batch?.message || tableStatusNote || "可将 .xlsx 拖入①表格区，或将物料目录拖入②物料区（支持同时导入）";

    progress.hidden = progressText.hidden = !batch;
    if (!batch) progressText.textContent = "";
    batchMeta.hidden = true; batchMeta.textContent = "";
    if (batch) {
      progress.max = Math.max(1, batch.items.length);
      progress.value = batch.index;
      const counts = readProgressStats(batch);
      progressText.textContent = `进度 ${batch.index}/${batch.items.length} · 已提交 ${counts.submitted} · 重复跳过 ${counts.skipped}`;
      const metaParts: string[] = [];
      if (counts.aoFilled > 0) metaParts.push(`含录音录像创作者 ${counts.aoFilled} 首`);
      if (counts.tableMissed > 0) metaParts.push(`未命中表格 ${counts.tableMissed} 首`);
      if (counts.defaultCredit > 0) metaParts.push(`含词曲默认「/」${counts.defaultCredit} 首`);
      if (counts.manual > 0) metaParts.push(`超30字/缺项需人工 ${counts.manual} 首`);
      if (metaParts.length) {
        batchMeta.textContent = metaParts.join(" · ");
        batchMeta.hidden = false;
      }
    }

    const awaitingTable = Boolean(batch?.paused && batch.awaitingTableConfirm);
    const pausedManual =
      batch?.paused &&
      !busy &&
      (awaitingTable ||
        rehydratable ||
        batch.message.startsWith("需人工处理") ||
        /重新登录|验证码|安全验证|限流|操作频繁|网络异常/.test(batch.message))
        ? rehydratable && !batch.message.startsWith("需人工处理")
          ? `需人工处理：${batch.message}`
          : batch.message
        : "";
    humanNotice.textContent = humanAction || pausedManual;
    humanNotice.hidden = !(humanAction || pausedManual);
    errors.textContent = pausedManual ? "" : localError || settingsError || notice;

    const interrupted = Boolean(batch?.paused && ["filling", "submitting"].includes(batch.phase));
    pause.textContent = busy
      ? (batch?.paused ? "正在暂停…" : "暂停")
      : awaitingTable
        ? "确认无表格，直接开传"
        : batch?.paused ? "继续" : "暂停";
    pause.disabled = !batch || batch.phase === "done" || (Boolean(batch.paused) && !awaitingTable && (busy || interrupted || rehydratable));
    pause.hidden = !batch || batch.phase === "done";
    controls.hidden = !batch;
    controls.style.gridTemplateColumns = pause.hidden ? "1fr" : "";
    pauseHint.textContent =
      !busy && interrupted
        ? batch?.phase === "filling"
          ? "当前上传已中断，请核对页面后点击「确认未提交，重填当前首」。"
          : "提交结果尚未确认，请先到作品列表核对结果，再选择下方对应操作。"
        : "";
    retry.disabled = !batch || busy || !batch.paused || !["filling", "review", "submitting"].includes(batch.phase);
    confirmed.disabled = !batch || !["review", "submitting"].includes(batch.phase);
    skipBtn.disabled = retry.disabled;
    retry.hidden = retry.disabled;
    confirmed.hidden = confirmed.disabled;
    skipBtn.hidden = skipBtn.disabled;
    recover.hidden = retry.hidden && confirmed.hidden && skipBtn.hidden;
    clear.disabled = !batch || busy || importing;

    if (batch && batch.formatVersion !== CURRENT_BATCH_FORMAT_VERSION) {
      pause.disabled = retry.disabled = confirmed.disabled = skipBtn.disabled = true;
    }

    skippedReport.hidden = !skippedFailures.length;
    if (skippedFailures.length) {
      const okCount = batch?.items.length ?? 0;
      copySkippedBtn.textContent = `复制全部明细（${skippedFailures.length}条）`;
      skippedSummary.textContent = okCount
        ? `已跳过 ${skippedFailures.length} 个未通过校验的文件夹（其余 ${okCount} 首正常队列中）· 查看明细`
        : `未通过校验的文件夹明细（共 ${skippedFailures.length} 个）`;
      syncSkippedDom();
    }

    queueList.sync(batch?.items ?? [], batch?.index ?? 0, tableRevision);

    if (technical.open) {
      logBox.textContent = logs.map((line) => `${line.ok ? "✓" : "✗"} ${line.step} · ${line.msg}`).join("\n");
      logBox.scrollTop = logBox.scrollHeight;
    }
    syncPanelAttributes(body.closest(`#${PANEL_ROOT_ID}`));
  }

  const resetSkippedUi = () => { skippedFailures = []; skippedRendered = false; skippedList.textContent = ""; skippedReport.open = false; };
  const fail = (msg: string) => { localError = msg; render(); errors.scrollIntoView({ block: "nearest" }); };
  const action = (task: () => Promise<void>) => { localError = ""; void task().catch((error) => { localError = (error as Error).message; render(); }); };
  forget.onclick = () => action(async () => {
    if (busy || importing) return;
    await clearMemory();
    await clearCreditTable().catch(() => undefined);
    tableBar.setTable(null); tableStatusNote = "";
    uploadType.value = "词曲作品"; autoSubmit.checked = true; finishToList.checked = false;
    forget.textContent = "长期记忆已清除";
  });
  pause.onclick = () => action(currentBatch?.awaitingTableConfirm ? confirmWithoutTable : currentBatch?.paused ? resumeBatch : pauseBatch);
  retry.onclick = () => action(retryCurrent);
  confirmed.onclick = () => action(confirmSubmitted);
  skipBtn.onclick = () => action(skipCurrent);
  clear.onclick = () => action(async () => { await discardBatch(); resetSkippedUi(); });
  stopScanBtn.onclick = () => importAborter?.abort(new DOMException("已手动停止扫描剩余目录", "AbortError"));

  async function importMaterial(source: ImportSource): Promise<void> {
    const rehydratable = canRehydrateBatch(currentBatch, needsLocalFilesForCurrent());
    const appendable = canAppendImport(currentBatch);
    if (importing || (!appendable && !rehydratable && (busy || (currentBatch && currentBatch.phase !== "done")))) {
      return fail(importing ? "正在扫描文件夹，请稍候或先点「停止扫描」。" : blockedMessage());
    }
    localError = ""; tableStatusNote = ""; resetSkippedUi();
    try { await assertExtensionContext(); } catch (error) { return fail((error as Error).message); }

    importStage = "已收到文件，正在流式扫描…"; importing = true; importAborter = new AbortController();
    render();
    try {
      await Promise.all([restoreSettings, restoreTable]);
      if (settingsError) throw new Error(settingsError);
      const mode = rehydratable ? "rehydrate" : "normal";
      const result = await runMaterialImport(
        {
          getUploadType: () => uploadType.value as UploadType,
          getAutoSubmit: () => autoSubmit.checked,
          getFinishToList: () => finishToList.checked,
          getCreditTable: () => activeCreditTable,
          onTableFiles: (files) => tableBar.importTableFiles(files),
          onStage: (message) => { importStage = message; status.textContent = message; },
          assertValidContext: assertExtensionContext,
          isContextInvalidated: isExtensionContextInvalidated,
          startBatch, appendBatchItems, finishBatchScan, rehydrateBatchItems,
        },
        { source, mode, signal: importAborter.signal },
      );
      if (result.failures.length) skippedFailures = result.failures;
      if (result.aborted) {
        tableStatusNote = result.recognized > 0 ? `已停止继续扫描；已入队 ${result.recognized} 首作品继续处理` : "已停止扫描";
      } else if (mode === "rehydrate" && result.rehydrated === 0 && result.added === 0 && needsLocalFilesForCurrent()) {
        throw new Error("拖入目录中未匹配到当前待传作品，请确认拖入的是原物料文件夹");
      } else if (!result.recognized && result.failures.length) {
        throw new Error(`共有 ${result.failures.length} 个文件夹未通过校验，请展开下方明细查看原因`);
      }
    } catch (error) {
      importing = false; importAborter = null;
      const message = (error as Error).message;
      localError = currentBatch?.message === message ? "" : message;
      render();
      return;
    }
    importing = false; importAborter = null;
    render();
  }

  picker.addEventListener("change", () => {
    const files = [...(picker.files ?? [])];
    picker.value = "";
    const manifest = picker.dataset.ksPubE2eRelativePaths;
    delete picker.dataset.ksPubE2eRelativePaths;
    if (manifest) {
      try { applyRelativePaths(files, JSON.parse(manifest) as string[]); }
      catch { fail("端到端测试路径清单无效"); return; }
    }
    void importMaterial({ kind: "files", files });
  });

  const dropTarget = body.closest(`#${PANEL_ROOT_ID}`) ?? body;
  dropTarget.addEventListener("dragenter", (e) => { if (tableBar.root.contains(e.target as Node)) drop.classList.remove("is-dragover"); }, true);
  for (const name of ["dragenter", "dragover"]) {
    dropTarget.addEventListener(name, (e) => {
      e.preventDefault(); e.stopPropagation();
      const dt = (e as DragEvent).dataTransfer;
      if (dt) dt.dropEffect = "copy";
      drop.classList.add("is-dragover");
    });
  }
  dropTarget.addEventListener("dragleave", (e) => {
    const related = (e as DragEvent).relatedTarget as Node | null;
    if (!related || !dropTarget.contains(related)) drop.classList.remove("is-dragover");
  });
  dropTarget.addEventListener("drop", (e) => {
    e.preventDefault(); e.stopPropagation();
    drop.classList.remove("is-dragover");
    const data = (e as DragEvent).dataTransfer;
    if (!data) return;
    const captured = captureDropSource(data);
    recordDiag("info", "panel", "DROP_CAPTURED", "收到物料拖入事件", captured.meta);
    void importMaterial({ kind: "drop", captured });
  });

  const buildDiagPayload = () => JSON.stringify({
    version: APP_VERSION, probe: probePage(), route: location.hash, busy, importing,
    phase: currentBatch?.phase ?? "无队列", paused: currentBatch?.paused, status: status.textContent, error: errors.textContent,
    hasForm: Boolean(document.querySelector(SEL_FORM)), formValues: readFormFieldValues(),
    uploadedCounts: { screenshot: document.querySelectorAll(SEL_IMG_PREVIEW).length, audio: document.querySelectorAll(SEL_AUDIO_ITEM).length, lyric: document.querySelectorAll(SEL_LYRIC_NAME).length },
    diag: getDiagSnapshot(),
  }, null, 2);

  const copyText = (text: string, onOk: () => void) => {
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(onOk, () => { document.execCommand("copy"); onOk(); });
    else { document.execCommand("copy"); onOk(); }
  };
  copySkippedBtn.onclick = () => copyText(skippedFailures.join("\n"), () => { copySkippedBtn.textContent = "已复制全部明细"; });

  const openDiag = (copy: boolean) => {
    const text = buildDiagPayload();
    diagnostic.hidden = false;
    diagnostic.value = text;
    diagnostic.focus();
    diagnostic.select();
    if (copy) copyText(text, () => { copyDiag.textContent = "已复制诊断日志"; });
  };
  diagnose.onclick = () => openDiag(false);
  copyDiag.onclick = () => openDiag(true);
  clearDiag.onclick = () => { clearDiagnostics(); logs.length = 0; diagnostic.value = ""; render(); };

  technical.addEventListener("toggle", render);
  window.addEventListener(MEMORY_ERROR_EVENT, () => {
    localError = "本次偏好未能保存为长期记忆，请检查扩展状态；当前队列仍保留。";
    render();
  });

  body.classList.add("ks-pub-publish-layout");
  const summaryCard = el("div", "ks-pub-summary-card");
  summaryCard.append(progressText, progress, batchMeta, status, humanNotice, errors, controls, recover, pauseHint);
  const fixed = el("div", "ks-pub-fixed-top");
  fixed.append(tableBar.root, drop, summaryCard);
  const scrolling = el("div", "ks-pub-scroll-content");
  scrolling.append(skippedReport, queue, options, technical);
  body.append(fixed, scrolling);

  subscribe(render);
  render();
  void initializeBatch();
}
