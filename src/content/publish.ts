// publish.ts — 快手音乐「词曲上传」页面驱动器：
// 选择「词曲作品」，填歌名/歌手/词曲作者，按表格按需填写「录音录像创作者」（空白或缺失跳过），仅上传播放器截图/音频/歌词，跳过曲谱/权利证明。
import type { CompositionJob, LogLine, PublishStep, UploadType } from "../lib/types";
import { createWaitWake, detectAuthOrCaptchaBlock, formatPlatformFailure } from "./batch-page";
import { KsPubError, captureDomDiagnostics, recordDiag, recordError } from "./diagnostics";
import {
  CLASS_IMG_IDLE, CLASS_LYRIC_ERROR, CLASS_UPLOAD_FULL,
  LBL_ACTOR, LBL_AUDIO, LBL_AUDIOVISUAL_OWNER, LBL_COMPOSER, LBL_LYRIC, LBL_LYRICIST,
  LBL_MUSIC_NAME, LBL_RIGHTS, LBL_SCREENSHOT, LBL_SHEET_MUSIC, LBL_UPLOAD_TYPE,
  MIN_SCREENSHOT_SIZE, PANEL_ROOT_ID,
  SEL_AUDIO_ITEM, SEL_AUDIO_PLAYER, SEL_AUDIO_PROGRESS, SEL_FOOTER_BUTTON, SEL_FORM,
  SEL_FORM_ERROR, SEL_FORM_ITEM, SEL_FORM_ITEM_LABEL, SEL_IMG_PREVIEW, SEL_IMG_PROGRESS,
  SEL_IMG_ROOT, SEL_LYRIC_ERR_ICON, SEL_LYRIC_NAME, SEL_LYRIC_OK_ICON, SEL_LYRIC_PROGRESS,
  SEL_RADIO, SEL_TEXT_INPUT, SEL_TOAST_ERROR, SEL_UPLOAD_INPUT,
  TXT_CONTINUE_UPLOAD, TXT_SAVE_TO_LIST, UPLOAD_EVENT,
} from "./sitemap";

export interface RunOpts {
  files: File[];
  log: (line: LogLine) => void;
  onStep?: (step: PublishStep) => void;
  onProgress?: (detail: string) => void;
  signal?: AbortSignal;
  manualIssues?: string[];
}

interface UploadEventData {
  type?: string;
  startedAt?: number;
  kind?: string;
  stage?: string;
  ok?: boolean;
  errorMsg?: string;
}

function visible(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden" && !element.closest(`#${PANEL_ROOT_ID}`);
}

function isOnUploadPage(): boolean { return location.hash.includes("/work/composition/upload"); }

function normalizeLabel(text: string | null | undefined): string {
  return (text ?? "").replace(/^\*\s*/, "").replace(/\s+/g, " ").trim();
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  const check = () => {
    signal?.throwIfAborted();
    if (!isOnUploadPage()) {
      const blocked = detectAuthOrCaptchaBlock();
      if (blocked) throw new KsPubError(blocked.code, blocked.message, { hash: location.hash });
      throw new KsPubError("ERR_NOT_UPLOAD_PAGE", "页面已离开词曲上传页，已停止当前填写", { hash: location.hash });
    }
  };
  await Promise.resolve();
  check();
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(150, deadline - Date.now())));
    check();
  }
}

function findForm(): HTMLElement {
  const form = document.querySelector<HTMLElement>(SEL_FORM);
  if (!form || !visible(form)) {
    const blocked = detectAuthOrCaptchaBlock();
    if (blocked) throw new KsPubError(blocked.code, blocked.message);
    throw new KsPubError("ERR_FORM_NOT_FOUND", "未找到快手词曲上传表单，请确认已登录并处于词曲上传页");
  }
  return form;
}

function findFormItem(form: ParentNode, labelText: string): HTMLElement | null {
  for (const item of form.querySelectorAll<HTMLElement>(SEL_FORM_ITEM)) {
    if (item.closest(`#${PANEL_ROOT_ID}`)) continue;
    if (normalizeLabel(item.querySelector(SEL_FORM_ITEM_LABEL)?.textContent) === labelText) return item;
  }
  return null;
}

function nativeSet(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
}

async function selectUploadType(form: HTMLElement, uploadType: UploadType, signal?: AbortSignal): Promise<void> {
  const item = findFormItem(form, LBL_UPLOAD_TYPE);
  if (!item) throw new KsPubError("ERR_FIELD_MISSING", "未找到「选择上传类型」表单项", { field: LBL_UPLOAD_TYPE });
  const target = [...item.querySelectorAll<HTMLElement>(SEL_RADIO)].find(
    (radio) => normalizeLabel(radio.textContent) === uploadType,
  );
  if (!target) throw new KsPubError("ERR_FIELD_MISSING", `未找到上传类型选项「${uploadType}」`, { uploadType });
  const isChecked = () =>
    target.classList.contains("is-checked") ||
    Boolean(target.querySelector<HTMLInputElement>('input[type="radio"]')?.checked);
  if (!isChecked()) {
    target.scrollIntoView({ block: "center" });
    target.click();
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline && !isChecked()) await sleep(25, signal);
    if (!isChecked()) throw new KsPubError("ERR_FIELD_MISMATCH", `无法选中上传类型「${uploadType}」`, { uploadType });
    await sleep(25, signal);
  }
}

async function fillTextField(
  form: HTMLElement,
  labelText: string,
  value: string,
  signal?: AbortSignal,
  allowOverLimit = false,
): Promise<void> {
  const item = findFormItem(form, labelText);
  if (!item) throw new KsPubError("ERR_FIELD_MISSING", `未找到字段「${labelText}」`, { field: labelText });
  const input = item.querySelector<HTMLInputElement>(SEL_TEXT_INPUT);
  if (!input || !visible(input)) {
    throw new KsPubError("ERR_FIELD_MISSING", `字段「${labelText}」输入框不可见`, { field: labelText });
  }
  if (input.disabled || input.readOnly) {
    throw new KsPubError("ERR_FIELD_MISMATCH", `字段「${labelText}」当前不可编辑`, { field: labelText });
  }
  input.scrollIntoView({ block: "center" });
  nativeSet(input, value);
  await sleep(16, signal);
  const maxLen = input.maxLength > 0 ? input.maxLength : 0;
  const expected = allowOverLimit && maxLen > 0 && value.length > maxLen ? value.slice(0, maxLen) : value;
  if (input.value !== expected && !(allowOverLimit && input.value.length > 0)) {
    throw new KsPubError("ERR_FIELD_MISMATCH", `字段「${labelText}」回填校验失败（期望「${value}」，实际「${input.value}」）`, { field: labelText, expected: value, actual: input.value });
  }
}

async function ensureFieldEmpty(form: HTMLElement, labelText: string, signal?: AbortSignal): Promise<void> {
  const item = findFormItem(form, labelText);
  if (!item) throw new KsPubError("ERR_FIELD_MISSING", `未找到字段「${labelText}」`, { field: labelText });
  const input = item.querySelector<HTMLInputElement>(SEL_TEXT_INPUT);
  if (!input) throw new KsPubError("ERR_FIELD_MISSING", `字段「${labelText}」输入框缺失`, { field: labelText });
  if (input.value !== "") { nativeSet(input, ""); await sleep(16, signal); }
  if (input.value !== "") {
    throw new KsPubError("ERR_FIELD_MISMATCH", `字段「${labelText}」必须为空，当前值「${input.value}」`, { field: labelText, actual: input.value });
  }
}

function validateScreenshotDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      URL.revokeObjectURL(url);
      if (width < MIN_SCREENSHOT_SIZE || height < MIN_SCREENSHOT_SIZE || width !== height) {
        reject(new KsPubError("ERR_SCREENSHOT_DIMS", `播放器截图「${file.name}」尺寸为 ${width}×${height}，平台要求正方形且不小于 ${MIN_SCREENSHOT_SIZE}×${MIN_SCREENSHOT_SIZE}`, { fileName: file.name, width, height }));
        return;
      }
      resolve({ width, height });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new KsPubError("ERR_SCREENSHOT_DIMS", `无法解析播放器截图「${file.name}」，请检查图片文件是否损坏`, { fileName: file.name })); };
    img.src = url;
  });
}

function snapshotErrorNodes(): Map<Element, string> {
  const map = new Map<Element, string>();
  for (const el of document.querySelectorAll(SEL_TOAST_ERROR)) {
    if (visible(el)) map.set(el, el.textContent?.trim() ?? "");
  }
  return map;
}

function findRelevantErrorToast(
  baseline: Map<Element, string>,
  fileName: string,
  siblingFileNames: string[],
): { text: string; direct: boolean } | null {
  let generic: string | null = null;
  for (const el of document.querySelectorAll(SEL_TOAST_ERROR)) {
    if (!visible(el)) continue;
    const text = el.textContent?.trim() ?? "";
    if (!text || baseline.get(el) === text) continue;
    if (fileName && text.includes(fileName)) return { text, direct: true };
    if (siblingFileNames.some((other) => other && text.includes(other))) continue;
    generic ??= text;
  }
  return generic ? { text: generic, direct: false } : null;
}

function injectFileToInput(item: HTMLElement, labelText: string, file: File): void {
  const input = item.querySelector<HTMLInputElement>(SEL_UPLOAD_INPUT);
  if (!input) throw new KsPubError("ERR_UPLOAD_INPUT_MISSING", `未找到「${labelText}」上传输入框`, { field: labelText });
  if (input.disabled) throw new KsPubError("ERR_UPLOAD_INPUT_MISSING", `「${labelText}」上传控件当前被禁用`, { field: labelText });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.value = "";
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function readProgressPercent(container: ParentNode, selector: string): string {
  const progress = container.querySelector<HTMLElement>(selector);
  if (!progress) return "";
  const aria = progress.getAttribute("aria-valuenow");
  return aria ? `${aria}%` : progress.textContent?.trim() || "";
}

async function uploadAndWait(opts: {
  form: HTMLElement;
  labelText: string;
  file: File;
  kind: "image" | "audio" | "lyric";
  timeoutMs: number;
  signal?: AbortSignal;
  baselineErrors?: Map<Element, string>;
  siblingFileNames?: string[];
  skipScroll?: boolean;
  onProgress?: (detail: string) => void;
  isComplete: (item: HTMLElement) => boolean;
  isDomFailed?: (item: HTMLElement) => string;
  progressSelector: string;
}): Promise<void> {
  const { form, labelText, file, kind, timeoutMs, signal, onProgress, isComplete, isDomFailed, progressSelector } = opts;
  const baselineErrors = opts.baselineErrors ?? snapshotErrorNodes();
  const siblingFileNames = opts.siblingFileNames ?? [];
  const item = findFormItem(form, labelText);
  if (!item) throw new KsPubError("ERR_UPLOAD_INPUT_MISSING", `未找到「${labelText}」上传表单项`, { field: labelText });
  if (!opts.skipScroll) item.scrollIntoView({ block: "center" });

  const startedAt = Date.now();
  let xhrError = "";
  const waiter = createWaitWake(signal);

  const onMessage = (event: MessageEvent) => {
    const data = event.data as UploadEventData | undefined;
    if (
      event.source !== window || event.origin !== location.origin ||
      data?.type !== UPLOAD_EVENT || data.kind !== kind ||
      !Number.isFinite(data.startedAt) || (data.startedAt ?? 0) < startedAt
    ) return;
    if (data.ok === false) { xhrError = data.errorMsg?.trim() || `${labelText}接口返回失败`; waiter.wake(); }
    else if (data.ok === true && data.stage === "partFile") onProgress?.(`${labelText}分片上传中`);
  };

  const domObserver = new MutationObserver(() => waiter.wake());
  domObserver.observe(item, { subtree: true, childList: true, characterData: true, attributes: true });
  window.addEventListener("message", onMessage);
  recordDiag("info", "upload", "UPLOAD_START", `开始上传${labelText}：${file.name}`, { kind, fileName: file.name, size: file.size });

  try {
    injectFileToInput(item, labelText, file);
    let lastPct = "";
    let domFailSince: number | null = null;
    let genericToastSince: number | null = null;
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (xhrError) throw new KsPubError("ERR_UPLOAD_XHR", formatPlatformFailure(`${labelText}上传`, xhrError), { kind, fileName: file.name });

      const toast = findRelevantErrorToast(baselineErrors, file.name, siblingFileNames);
      if (toast?.direct) throw new KsPubError("ERR_UPLOAD_TOAST", formatPlatformFailure(`${labelText}上传`, toast.text), { kind, fileName: file.name });
      genericToastSince = toast ? (genericToastSince ?? Date.now()) : null;
      if (toast && Date.now() - (genericToastSince ?? Date.now()) >= 500) {
        throw new KsPubError("ERR_UPLOAD_TOAST", formatPlatformFailure(`${labelText}上传`, toast.text), { kind, fileName: file.name });
      }

      const liveItem = findFormItem(findForm(), labelText) ?? item;
      const pct = readProgressPercent(liveItem, progressSelector);
      if (pct && pct !== lastPct) { lastPct = pct; onProgress?.(`${labelText}上传 ${pct}`); }
      if (isComplete(liveItem)) {
        recordDiag("info", "upload", "UPLOAD_DONE", `${labelText}上传完成：${file.name}`, { kind, elapsedMs: Date.now() - startedAt });
        return;
      }

      const domErr = isDomFailed?.(liveItem) ?? "";
      domFailSince = domErr ? (domFailSince ?? Date.now()) : null;
      if (domErr && Date.now() - (domFailSince ?? Date.now()) >= 350) {
        throw new KsPubError("ERR_UPLOAD_DOM_FAIL", formatPlatformFailure(`${labelText}上传`, domErr), { kind, fileName: file.name });
      }
      await waiter.pause(150);
    }

    const blocked = detectAuthOrCaptchaBlock();
    if (blocked) throw new KsPubError(blocked.code, blocked.message, { kind, fileName: file.name });
    throw new KsPubError("ERR_UPLOAD_TIMEOUT", `${labelText}上传超时（超过 ${Math.round(timeoutMs / 1000)} 秒未完成）`, {
      kind, fileName: file.name, timeoutMs,
    });
  } finally {
    domObserver.disconnect();
    waiter.dispose();
    window.removeEventListener("message", onMessage);
  }
}

function isScreenshotDone(item: HTMLElement): boolean {
  const root = item.querySelector(SEL_IMG_ROOT);
  return Boolean(item.querySelector(SEL_IMG_PREVIEW)) && !item.querySelector(SEL_IMG_PROGRESS) && !root?.classList.contains(CLASS_IMG_IDLE);
}

function isAudioDone(item: HTMLElement): boolean {
  const src = (item.querySelector<HTMLAudioElement>(SEL_AUDIO_PLAYER)?.getAttribute("src") ?? "").trim();
  return src.length > 0 && !item.querySelector(SEL_AUDIO_PROGRESS) && Boolean(item.querySelector(`.${CLASS_UPLOAD_FULL}`));
}

function checkAudioDomFailure(item: HTMLElement): string {
  if (!item.querySelector(SEL_AUDIO_ITEM)) return "";
  const hasProgress = Boolean(item.querySelector(SEL_AUDIO_PROGRESS));
  const hasNoMore = Boolean(item.querySelector(`.${CLASS_UPLOAD_FULL}`));
  const src = (item.querySelector<HTMLAudioElement>(SEL_AUDIO_PLAYER)?.getAttribute("src") ?? "").trim();
  return !hasProgress && hasNoMore && !src ? "音频上传组件未生成预览地址（请检查音频编码或平台检测报错）" : "";
}

function isLyricDone(item: HTMLElement): boolean {
  const nameEl = item.querySelector(SEL_LYRIC_NAME);
  if (!nameEl || nameEl.classList.contains(CLASS_LYRIC_ERROR)) return false;
  return Boolean(nameEl.querySelector(SEL_LYRIC_OK_ICON)) && !item.querySelector(SEL_LYRIC_PROGRESS) && Boolean(item.querySelector(`${SEL_IMG_ROOT}.${CLASS_UPLOAD_FULL}`));
}

function checkLyricDomFailure(item: HTMLElement): string {
  const nameEl = item.querySelector(SEL_LYRIC_NAME);
  return nameEl?.classList.contains(CLASS_LYRIC_ERROR) || item.querySelector(SEL_LYRIC_ERR_ICON) ? "歌词上传状态异常" : "";
}

/** 填写单首快手词曲作品信息并完成播放器截图、音频、歌词文件上传。 */
export async function runPublish(
  job: CompositionJob,
  opts: RunOpts,
): Promise<{ ok: boolean; step: PublishStep; needsManual?: string }> {
  const { files, log, onStep, onProgress, signal, manualIssues = [] } = opts;
  const emit = (step: string, ok: boolean, msg: string) => log({ step, ok, msg, ts: Date.now() });

  try {
    if (!isOnUploadPage()) {
      throw new KsPubError("ERR_NOT_UPLOAD_PAGE", "当前不在快手词曲上传页（#/work/composition/upload）", { hash: location.hash });
    }
    const form = findForm();
    const screenshotFile = files[job.screenshotFileIndex];
    const audioFile = files[job.audioFileIndex];
    const lyricFile = job.lyricFileIndex >= 0 ? files[job.lyricFileIndex] : undefined;
    if (!screenshotFile || !audioFile) {
      throw new KsPubError("ERR_FILES_MISSING", "当前作品缺少必须的播放器截图或音频文件对象");
    }
    const hasValidLyric = Boolean(lyricFile && lyricFile.size > 0);
    const hasManual = manualIssues.length > 0;

    onStep?.("fields");
    const dims = await validateScreenshotDimensions(screenshotFile);
    emit("check", true, `截图尺寸校验通过：${screenshotFile.name}（${dims.width}×${dims.height}）`);

    await selectUploadType(form, job.uploadType, signal);
    emit("fields", true, `选择上传类型：${job.uploadType}`);

    await fillTextField(form, LBL_MUSIC_NAME, job.musicName, signal, hasManual);
    await fillTextField(form, LBL_ACTOR, job.actor, signal, hasManual);
    if (job.uploadType !== "曲作品") await fillTextField(form, LBL_LYRICIST, job.lyricist, signal, hasManual);
    if (job.uploadType !== "词作品") await fillTextField(form, LBL_COMPOSER, job.composer, signal, hasManual);
    if (job.audiovisualOwner) {
      await fillTextField(form, LBL_AUDIOVISUAL_OWNER, job.audiovisualOwner, signal, hasManual);
    } else if (findFormItem(form, LBL_AUDIOVISUAL_OWNER)) {
      await ensureFieldEmpty(form, LBL_AUDIOVISUAL_OWNER, signal);
    }
    emit("fields", true, `文本字段已填完：歌名「${job.musicName}」，歌手「${job.actor}」，词/曲来源：${job.creditSource || "歌词/默认"}，录音录像创作者：${job.audiovisualOwner || "空白跳过"}`);
    recordDiag("info", "publish", "FIELDS_OK", `字段填写完成：${job.musicName}`);

    const sharedBaselineErrors = snapshotErrorNodes();
    findFormItem(form, LBL_SCREENSHOT)?.scrollIntoView({ block: "center" });
    const groupAc = new AbortController();
    const forwardAbort = () => groupAc.abort(signal?.reason);
    if (signal?.aborted) groupAc.abort(signal.reason);
    else signal?.addEventListener("abort", forwardAbort, { once: true });

    const allNames = [screenshotFile.name, ...(hasValidLyric && lyricFile ? [lyricFile.name] : []), audioFile.name];
    const state = { image: "上传中", audio: "上传中", lyric: hasValidLyric ? "上传中" : "无(跳过)" };
    const pushProgress = () => onProgress?.(`截图${state.image} · 音频${state.audio} · 歌词${state.lyric}`);
    onStep?.("audio");
    pushProgress();
    emit("skip", true, `按约定跳过「${LBL_SHEET_MUSIC}」与「${LBL_RIGHTS}」`);

    let firstError: unknown = null;
    const specs: Array<{
      kind: "image" | "audio" | "lyric"; stepName: string; labelText: string; file: File;
      timeoutMs: number; delayMs: number; doneMsg: string;
      isComplete: (item: HTMLElement) => boolean; isDomFailed?: (item: HTMLElement) => string; progressSelector: string;
    }> = [
      { kind: "image", stepName: "screenshot", labelText: LBL_SCREENSHOT, file: screenshotFile, timeoutMs: 60_000, delayMs: 0, doneMsg: `播放器截图上传完成：${screenshotFile.name}`, isComplete: isScreenshotDone, progressSelector: SEL_IMG_PROGRESS },
      ...(hasValidLyric && lyricFile
        ? [{ kind: "lyric" as const, stepName: "lyric", labelText: LBL_LYRIC, file: lyricFile, timeoutMs: 60_000, delayMs: 40, doneMsg: `歌词文件上传完成：${lyricFile.name}`, isComplete: isLyricDone, isDomFailed: checkLyricDomFailure, progressSelector: SEL_LYRIC_PROGRESS }]
        : []),
      { kind: "audio", stepName: "audio", labelText: LBL_AUDIO, file: audioFile, timeoutMs: 300_000, delayMs: 80, doneMsg: `音频上传并校验完成：${audioFile.name}`, isComplete: isAudioDone, isDomFailed: checkAudioDomFailure, progressSelector: SEL_AUDIO_PROGRESS },
    ];
    try {
      await Promise.allSettled(specs.map(async (spec) => {
        try {
          if (spec.delayMs > 0) await sleep(spec.delayMs, groupAc.signal);
          await uploadAndWait({
            form, labelText: spec.labelText, file: spec.file, kind: spec.kind, timeoutMs: spec.timeoutMs,
            signal: groupAc.signal, baselineErrors: sharedBaselineErrors,
            siblingFileNames: allNames.filter((n) => n !== spec.file.name), skipScroll: true,
            onProgress: (d) => { state[spec.kind] = d.startsWith(spec.labelText) ? d.slice(spec.labelText.length) : d; pushProgress(); },
            isComplete: spec.isComplete, isDomFailed: spec.isDomFailed, progressSelector: spec.progressSelector,
          });
          state[spec.kind] = "已完成";
          pushProgress();
          emit(spec.stepName, true, spec.doneMsg);
        } catch (err) {
          if (!firstError && !signal?.aborted) { firstError = err; groupAc.abort(err); }
          throw err;
        }
      }));
    } finally {
      signal?.removeEventListener("abort", forwardAbort);
    }
    signal?.throwIfAborted();
    if (firstError) throw firstError;

    onStep?.("review");
    if (hasManual) {
      const reason = manualIssues.join("、");
      emit("review", false, `已上传素材并保留页面，存在缺失/超限项需人工操作：${reason}`);
      recordDiag("warn", "publish", "MANUAL_INTERVENTION_REQUIRED", `暂停等待人工处理：${reason}`, { musicName: job.musicName, manualIssues });
      return { ok: true, step: "review", needsManual: reason };
    }

    const finalForm = findForm();
    const checks: Array<[string, string]> = [
      [LBL_MUSIC_NAME, job.musicName],
      [LBL_ACTOR, job.actor],
      ...(job.uploadType !== "曲作品" ? [[LBL_LYRICIST, job.lyricist] as [string, string]] : []),
      ...(job.uploadType !== "词作品" ? [[LBL_COMPOSER, job.composer] as [string, string]] : []),
      ...(job.audiovisualOwner || findFormItem(finalForm, LBL_AUDIOVISUAL_OWNER)
        ? [[LBL_AUDIOVISUAL_OWNER, job.audiovisualOwner] as [string, string]]
        : []),
    ];
    for (const [label, expected] of checks) {
      const actual = findFormItem(finalForm, label)?.querySelector<HTMLInputElement>(SEL_TEXT_INPUT)?.value ?? "";
      if (actual !== expected) {
        throw new KsPubError("ERR_FINAL_AUDIT", `提交前终检失败：「${label}」期望「${expected}」，实际「${actual}」`, { label, expected, actual });
      }
    }

    const screenshotItem = findFormItem(finalForm, LBL_SCREENSHOT);
    const audioItem = findFormItem(finalForm, LBL_AUDIO);
    const lyricItem = findFormItem(finalForm, LBL_LYRIC);
    if (!screenshotItem || !isScreenshotDone(screenshotItem)) throw new KsPubError("ERR_FINAL_AUDIT", "提交前终检失败：播放器截图未处于完成状态");
    if (!audioItem || !isAudioDone(audioItem)) throw new KsPubError("ERR_FINAL_AUDIT", "提交前终检失败：音频未处于完成状态");
    if (hasValidLyric && (!lyricItem || !isLyricDone(lyricItem))) throw new KsPubError("ERR_FINAL_AUDIT", "提交前终检失败：歌词文件未处于完成状态");

    const formErrors = [...finalForm.querySelectorAll(SEL_FORM_ERROR)]
      .filter((el) => {
        if (!visible(el)) return false;
        const item = el.closest(SEL_FORM_ITEM);
        // 快手对播放器截图配置了 trigger:"blur"，异步上传成功只触发 change，可能残留旧错误提示直到点击提交调用 validate() 才清除。
        if (item === screenshotItem && isScreenshotDone(screenshotItem)) {
          recordDiag("warn", "publish", "STALE_SHOT_ERROR_IGNORED", `忽略已上传截图上的残留校验提示：${el.textContent?.trim() ?? ""}`);
          return false;
        }
        return true;
      })
      .map((el) => el.textContent?.trim())
      .filter(Boolean);
    if (formErrors.length) throw new KsPubError("ERR_FINAL_AUDIT", `提交前终检发现表单校验错误：${formErrors.join("；")}`, { formErrors });

    const submitBtns = [...document.querySelectorAll<HTMLButtonElement>(SEL_FOOTER_BUTTON)].filter(
      (btn) => visible(btn) && (btn.textContent?.trim() === TXT_CONTINUE_UPLOAD || btn.textContent?.trim() === TXT_SAVE_TO_LIST),
    );
    if (!submitBtns.length || submitBtns.some((btn) => btn.disabled || btn.classList.contains("is-disabled"))) {
      throw new KsPubError("ERR_FINAL_AUDIT", "提交前终检失败：平台提交按钮不可用，请检查表单状态");
    }

    emit("review", true, "全部必填字段与音频/截图/歌词上传终检通过，准备提交");
    recordDiag("info", "publish", "REVIEW_READY", `终检通过，待提交：${job.musicName}`);
    return { ok: true, step: "review" };
  } catch (error) {
    if (!signal?.aborted) recordError("publish", error, { dom: captureDomDiagnostics() });
    throw error;
  }
}
