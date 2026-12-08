import { CURRENT_BATCH_FORMAT_VERSION, canAppendImport, validateBatch } from "../lib/batch";
import { LEGACY_XLS_EXT, TABLE_EXT, type CreditTableIndex } from "../lib/credit-table";
import { IGNORED_PATH_RE, applyRelativePaths, findICloudMaterialStubs, parseBatchJobs, partitionBatchProjects, relPath } from "../lib/parseJob";
import type { PublishQueueItem, UploadType } from "../lib/types";
import { APP_VERSION } from "../lib/version";
import {
  appendBatchItems, busy, currentBatch, discardBatch, finishBatchScan, humanAction,
  initializeBatch, logs, notice, pauseBatch, resumeBatch, retryCurrent,
  confirmSubmitted, skipCurrent, startBatch, subscribe,
} from "./batch-controller";
import { readFormFieldValues } from "./batch-page";
import { clearCreditTable } from "./batch-store";
import { createCreditTableBar } from "./credit-table-bar";
import { clearDiagnostics, getDiagSnapshot, recordDiag, syncPanelAttributes } from "./diagnostics";
import { captureDropSource, readCapturedDrop, readLyricTexts, yieldScanTurn } from "./drop-files";
import {
  MEMORY_ERROR_EVENT, assertExtensionContext, clearMemory, isExtensionContextInvalidated,
  readMemory, rememberSafely, writeMemory,
} from "./memory";
import { probePage } from "./probe";
import { createQueueListRenderer } from "./queue-list";
import { PANEL_ROOT_ID, SEL_AUDIO_ITEM, SEL_FORM, SEL_IMG_PREVIEW, SEL_LYRIC_NAME } from "./sitemap";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text = "",
): HTMLElementTagNameMap[K] {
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
    opt.value = value; opt.textContent = value;
    uploadType.append(opt);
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
  options.append(el("div", "ks-pub-status", "固定规则：「录音录像创作者」留空不填；仅上传播放器截图、音频与歌词，自动跳过曲谱与权利证明。"));
  const forget = el("button", "ks-pub-next", "清除长期记忆");
  forget.type = "button";
  options.append(forget);

  let settingsReady = false;
  let settingsError = "";
  const editedSettings = new Set<string>();
  const restoreSettings = Promise.all([
    readMemory<UploadType>("setting:uploadType").then((saved) => {
      if (!editedSettings.has("uploadType") && (saved === "词曲作品" || saved === "词作品" || saved === "曲作品")) {
        uploadType.value = saved;
      }
    }),
    readMemory<boolean>("setting:autoSubmit").then((saved) => {
      if (!editedSettings.has("autoSubmit") && typeof saved === "boolean") {
        autoSubmit.checked = saved;
      }
    }),
    readMemory<boolean>("setting:finishToList").then((saved) => {
      if (!editedSettings.has("finishToList") && typeof saved === "boolean") {
        finishToList.checked = saved;
      }
    }),
  ])
    .catch(() => {
      settingsError = "无法读取填写偏好，请重新加载扩展后刷新页面。";
    })
    .finally(() => {
      settingsReady = true;
      render();
    });

  uploadType.addEventListener("change", () => {
    editedSettings.add("uploadType");
    rememberSafely(writeMemory("setting:uploadType", uploadType.value as UploadType));
  });
  autoSubmit.addEventListener("change", () => {
    editedSettings.add("autoSubmit");
    rememberSafely(writeMemory("setting:autoSubmit", autoSubmit.checked));
  });
  finishToList.addEventListener("change", () => {
    editedSettings.add("finishToList");
    rememberSafely(writeMemory("setting:finishToList", finishToList.checked));
  });

  const drop = el("div", "ks-pub-drop");
  drop.append(
    el("div", "ks-pub-drop-title", "拖入快手物料文件夹"),
    el("div", "ks-pub-drop-sub", "自动识别版本并并发上传，跳过封面 / 曲谱 / 权利证明"),
  );
  const picker = el("input", "ks-pub-file");
  picker.type = "file";
  picker.webkitdirectory = true;
  picker.multiple = true;
  drop.append(picker);

  const status = el("div", "ks-pub-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const progress = el("progress", "ks-pub-progress");
  progress.setAttribute("aria-label", "本批上传进度");
  const progressText = el("div", "ks-pub-progress-text");

  const humanNotice = el("div", "ks-pub-human");
  humanNotice.setAttribute("role", "status");
  humanNotice.setAttribute("aria-live", "polite");

  const errors = el("div", "ks-pub-logline err");
  const skippedReport = el("details", "ks-pub-section ks-pub-skipped");
  const skippedSummary = el("summary", "", "");
  const skippedList = el("div", "ks-pub-skipped-list");
  skippedReport.append(skippedSummary, skippedList);
  skippedReport.hidden = true;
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
  diagnostic.readOnly = true;
  diagnostic.hidden = true;
  diagnostic.rows = 10;
  const technical = el("details", "ks-pub-section ks-pub-technical");
  technical.append(el("summary", "", "技术信息 · 排查问题时打开"), diagActions, diagnostic, logBox);

  let localError = "";
  let importStage = "";
  let importing = false;
  let skippedFailures: string[] = [];
  let activeCreditTable: CreditTableIndex | null = null;
  let tableStatusNote = "";
  const queueList = createQueueListRenderer(queue);
  const tableBar = createCreditTableBar({
    onChange: (table) => {
      activeCreditTable = table;
      if (table) tableStatusNote = `已载入词曲表格（${table.rowCount} 条），拖入物料文件夹即可使用`;
      render();
    },
    onError: (msg) => { localError = msg; render(); errors.scrollIntoView({ block: "nearest" }); },
    isBusy: () => importing || busy,
  });
  const restoreTable = tableBar.loadSaved();

  const blockedMessage = () =>
    currentBatch?.paused && ["filling", "review", "submitting"].includes(currentBatch.phase)
      ? "旧任务已暂停，尚未提交请点击「确认未提交，重填当前首」。要换一批物料，请先点击「清空队列」。"
      : busy
        ? "上传器正在切换状态，请稍后再拖入。"
        : "已有未完成队列，请点击「继续」，或先「清空队列」再拖入文件夹。";

  function render(): void {
    const batch = currentBatch;
    const active = importing || busy || Boolean(batch && batch.phase !== "done");
    const appendable = canAppendImport(batch);

    picker.disabled = importing || (!appendable && active) || !settingsReady || Boolean(settingsError);
    uploadType.disabled = active || !settingsReady || Boolean(settingsError);
    autoSubmit.disabled = active || !settingsReady || Boolean(settingsError);
    finishToList.disabled = active || !settingsReady || Boolean(settingsError);
    forget.disabled = busy || importing || !settingsReady;
    tableBar.setDisabled(importing || busy);

    status.textContent = importing
      ? importStage
      : !settingsReady
        ? "正在读取填写偏好…"
        : batch?.message || tableStatusNote || "拖入物料文件夹即可自动填写并上传（优先取 .xlsx 表格词曲，缺项回退 txt，再缺失填 /）";

    progress.hidden = progressText.hidden = !batch;
    if (batch) {
      progress.max = Math.max(1, batch.items.length);
      progress.value = batch.index;
      const submittedCount = batch.items.filter((item) => item.status === "submitted").length;
      const skippedCount = batch.items.filter((item) => item.status === "skipped").length;
      progressText.textContent = `进度 ${batch.index}/${batch.items.length} · 已提交 ${submittedCount} · 重复跳过 ${skippedCount}`;
    }

    const manualNotice =
      batch?.paused && batch.phase === "review" && batch.message.startsWith("需人工处理") ? batch.message : "";
    humanNotice.textContent = humanAction || manualNotice;
    humanNotice.hidden = !(humanAction || manualNotice);
    errors.textContent = localError || settingsError || notice;

    const interrupted = Boolean(batch?.paused && ["filling", "submitting"].includes(batch.phase));
    pause.textContent = busy ? (batch?.paused ? "正在暂停…" : "暂停") : batch?.paused ? "继续" : "暂停";
    pause.disabled = !batch || batch.phase === "done" || (Boolean(batch.paused) && (busy || interrupted));
    pause.hidden = !batch || batch.phase === "done";
    controls.hidden = !batch;
    controls.style.gridTemplateColumns = pause.hidden ? "1fr" : "";
    pauseHint.textContent =
      !busy && interrupted
        ? batch?.phase === "filling"
          ? "当前上传已中断，请核对页面后点击「确认未提交，重填当前首」。"
          : "提交结果尚未确认，请先到作品列表核对结果，再选择下方对应操作。"
        : "";
    retry.disabled =
      !batch || busy || !batch.paused || !["filling", "review", "submitting"].includes(batch.phase);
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
      skippedSummary.textContent = okCount
        ? `已跳过 ${skippedFailures.length} 个未通过校验的文件夹（其余 ${okCount} 首正常队列中）· 查看明细`
        : `未通过校验的文件夹明细（共 ${skippedFailures.length} 个）`;
    }

    queueList.sync(batch?.items ?? []);

    if (technical.open) {
      logBox.textContent = logs.map((line) => `${line.ok ? "✓" : "✗"} ${line.step} · ${line.msg}`).join("\n");
      logBox.scrollTop = logBox.scrollHeight;
    }
    syncPanelAttributes(body.closest(`#${PANEL_ROOT_ID}`));
  }

  const fail = (msg: string) => {
    localError = msg;
    render();
    errors.scrollIntoView({ block: "nearest" });
  };
  const action = (task: () => Promise<void>) => {
    localError = "";
    void task().catch((error) => { localError = (error as Error).message; render(); });
  };
  forget.onclick = () => action(async () => {
    if (busy || importing) return;
    await clearMemory();
    await clearCreditTable().catch(() => {});
    tableBar.setTable(null); tableStatusNote = "";
    uploadType.value = "词曲作品"; autoSubmit.checked = true; finishToList.checked = false;
    forget.textContent = "长期记忆已清除";
  });
  pause.onclick = () => action(currentBatch?.paused ? resumeBatch : pauseBatch);
  retry.onclick = () => action(retryCurrent);
  confirmed.onclick = () => action(confirmSubmitted);
  skipBtn.onclick = () => action(skipCurrent);
  clear.onclick = () => action(async () => {
    await discardBatch();
    skippedFailures = []; skippedList.textContent = ""; skippedReport.open = false;
  });

  async function importFiles(readFiles: () => Promise<File[]>): Promise<void> {
    const appendable = canAppendImport(currentBatch);
    if (importing || (!appendable && (busy || (currentBatch && currentBatch.phase !== "done")))) {
      return fail(importing ? "正在读取文件夹，请稍候。" : blockedMessage());
    }
    localError = ""; tableStatusNote = ""; skippedFailures = []; skippedList.textContent = ""; skippedReport.open = false;
    try { await assertExtensionContext(); } catch (error) { return fail((error as Error).message); }

    importStage = "已收到文件，正在读取…";
    importing = true; render();

    try {
      const files = await readFiles();
      await Promise.all([restoreSettings, restoreTable]);
      if (settingsError) throw new Error(settingsError);
      if (!files.length) throw new Error("没有读取到文件，请拖入快手物料文件夹或 .xlsx 表格");

      const validFiles = files.filter((file) => !IGNORED_PATH_RE.test(relPath(file)));
      const xlsxFiles = validFiles.filter((file) => TABLE_EXT.test(file.name));
      const legacyXls = validFiles.filter((file) => LEGACY_XLS_EXT.test(file.name) && !TABLE_EXT.test(file.name));
      if (xlsxFiles.length) {
        importStage = `正在解析词曲表格（${xlsxFiles.length} 个）…`; status.textContent = importStage;
        await tableBar.importTableFiles(xlsxFiles);
      } else if (legacyXls.length && !partitionBatchProjects(files).length) {
        throw new Error(`「${legacyXls[0]!.name}」为旧版 .xls 格式，请用 Excel / WPS 另存为 .xlsx 后再导入`);
      }

      const projects = partitionBatchProjects(files);
      const icloudStubs = findICloudMaterialStubs(files);
      if (!projects.length && icloudStubs.length) {
        throw new Error(`检测到 macOS iCloud 未下载占位文件（如 ${icloudStubs[0]}），请先在访达中右键「立即下载」到本地后再拖入`);
      }
      if (!projects.length) {
        if (xlsxFiles.length) { importing = false; render(); return; }
        throw new Error("没有找到音频文件（支持 mp3/wav）");
      }

      const IMPORT_CHUNK_SIZE = 10;
      let started = false;
      let recognized = 0;
      let lastStageAt = 0;
      const pendingAdditions: PublishQueueItem[] = [];
      const failures: string[] = [];

      const flushAdditions = async () => {
        if (!pendingAdditions.length) return;
        await appendBatchItems(pendingAdditions.splice(0, pendingAdditions.length));
      };

      try {
        for (const [projectIndex, projectFiles] of projects.entries()) {
          if (projectIndex > 0) await yieldScanTurn();
          await assertExtensionContext();
          const now = Date.now();
          if (projectIndex === 0 || now - lastStageAt >= 120) {
            lastStageAt = now;
            importStage = `正在扫描项目 ${projectIndex + 1}/${projects.length}；已加入 ${recognized} 首…`;
            status.textContent = importStage;
          }

          let items: PublishQueueItem[] = [];
          try {
            items = parseBatchJobs({
              files: projectFiles,
              textByRelPath: await readLyricTexts(projectFiles),
              uploadType: uploadType.value as UploadType,
              creditTable: activeCreditTable,
            });
            if (items.length) validateBatch(items);
          } catch (error) {
            if (isExtensionContextInvalidated(error)) throw error;
            const name = relPath(projectFiles[0] ?? new File([], "未知项目")).split("/").slice(-2, -1)[0] ?? "未知项目";
            failures.push(`${name}：${(error as Error).message}`);
            continue;
          }
          if (!items.length) continue;

          if (!started) {
            await startBatch(items, autoSubmit.checked, finishToList.checked, false);
            started = true; recognized += items.length; render();
          } else {
            pendingAdditions.push(...items); recognized += items.length;
            if (pendingAdditions.length >= IMPORT_CHUNK_SIZE) await flushAdditions();
          }
        }
        await flushAdditions();
      } finally {
        if (started) await finishBatchScan();
      }

      if (failures.length) {
        skippedFailures = failures;
        const frag = document.createDocumentFragment();
        for (const msg of failures) frag.append(el("div", "", `• ${msg}`));
        skippedList.append(frag);
      }
      if (!recognized) {
        throw new Error(failures.length ? `共有 ${failures.length} 个文件夹未通过校验，请展开下方明细查看原因` : "没有识别到可上传作品");
      }
    } catch (error) {
      importing = false;
      const message = (error as Error).message;
      localError = currentBatch?.message === message ? "" : message;
      render();
      return;
    }

    importing = false;
    render();
  }

  picker.addEventListener("change", () => {
    const files = [...(picker.files ?? [])];
    picker.value = "";
    const manifest = picker.dataset.ksPubE2eRelativePaths;
    delete picker.dataset.ksPubE2eRelativePaths;
    if (manifest) {
      try {
        applyRelativePaths(files, JSON.parse(manifest) as string[]);
      } catch {
        localError = "端到端测试路径清单无效";
        render();
        return;
      }
    }
    void importFiles(async () => files);
  });

  const dropTarget = body.closest(`#${PANEL_ROOT_ID}`) ?? body;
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
    recordDiag("info", "panel", "DROP_CAPTURED", "收到拖入事件", captured.meta);
    void importFiles(() => readCapturedDrop(captured));
  });

  const buildDiagPayload = () => JSON.stringify({
    version: APP_VERSION,
    probe: probePage(),
    route: location.hash,
    busy, importing,
    phase: currentBatch?.phase ?? "无队列",
    paused: currentBatch?.paused,
    status: status.textContent,
    error: errors.textContent,
    hasForm: Boolean(document.querySelector(SEL_FORM)),
    formValues: readFormFieldValues(),
    uploadedCounts: { screenshot: document.querySelectorAll(SEL_IMG_PREVIEW).length, audio: document.querySelectorAll(SEL_AUDIO_ITEM).length, lyric: document.querySelectorAll(SEL_LYRIC_NAME).length },
    diag: getDiagSnapshot(),
  }, null, 2);

  const openDiag = (copy: boolean) => {
    const text = buildDiagPayload();
    diagnostic.hidden = false;
    diagnostic.value = text;
    diagnostic.focus();
    diagnostic.select();
    if (!copy) return;
    const markCopied = () => { copyDiag.textContent = "已复制诊断日志"; };
    if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text).then(markCopied, () => { document.execCommand("copy"); markCopied(); });
    else { document.execCommand("copy"); markCopied(); }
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
  summaryCard.append(progressText, progress, status, humanNotice, errors, controls, recover, pauseHint);
  const fixed = el("div", "ks-pub-fixed-top");
  fixed.append(drop, tableBar.root, summaryCard);
  const scrolling = el("div", "ks-pub-scroll-content");
  scrolling.append(skippedReport, queue, options, technical);
  body.append(fixed, scrolling);

  subscribe(render);
  render();
  void initializeBatch();
}
