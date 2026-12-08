import { DuplicateCompositionError } from "../lib/batch";
import { KsPubError, captureDomDiagnostics, recordDiag, recordError } from "./diagnostics";
import {
  LBL_ACTOR,
  LBL_AUDIOVISUAL_OWNER,
  LBL_COMPOSER,
  LBL_LYRICIST,
  LBL_MUSIC_NAME,
  LIST_HASH,
  PANEL_ROOT_ID,
  RE_DUPLICATE_COMPOSITION,
  RE_SUBMIT_SUCCESS,
  SEL_AUDIO_ITEM,
  SEL_FOOTER_BUTTON,
  SEL_FORM,
  SEL_FORM_ERROR,
  SEL_FORM_ITEM,
  SEL_FORM_ITEM_LABEL,
  SEL_IMG_PREVIEW,
  SEL_LYRIC_NAME,
  SEL_MODAL_BOX,
  SEL_MODAL_CONFIRM_BTN,
  SEL_MODAL_MESSAGE,
  SEL_MODAL_WRAPPER,
  SEL_TEXT_INPUT,
  SEL_TOAST_ERROR,
  SEL_TOAST_SUCCESS,
  SUBMISSION_ERROR_EVENT,
  SUBMISSION_EVENT,
  TXT_CONTINUE_UPLOAD,
  TXT_MODAL_CONFIRM,
  TXT_SAVE_TO_LIST,
  UPLOAD_HASH,
} from "./sitemap";

export function wait(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function visible(element: Element | null): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden" &&
    !element.closest(`#${PANEL_ROOT_ID}`)
  );
}

export function isOnUploadPage(): boolean {
  return location.hash.includes("/work/composition/upload");
}

function getForm(): HTMLElement | null {
  const form = document.querySelector<HTMLElement>(SEL_FORM);
  return form && visible(form) ? form : null;
}

export function isBlankUploadForm(): boolean {
  const form = getForm();
  if (!form) return false;
  const hasText = [...form.querySelectorAll<HTMLInputElement>(SEL_TEXT_INPUT)].some(
    (input) => input.value.trim().length > 0,
  );
  if (hasText) return false;
  if (
    form.querySelector(SEL_IMG_PREVIEW) ||
    form.querySelector(SEL_AUDIO_ITEM) ||
    form.querySelector(SEL_LYRIC_NAME)
  ) {
    return false;
  }
  return true;
}

export function isOccupiedUploadForm(): boolean {
  const form = getForm();
  return Boolean(form && !isBlankUploadForm());
}

/** 仅读表单内指定标签输入框的值（用于诊断或状态排查）。 */
export function readFormFieldValues(): Record<string, string> {
  const form = getForm();
  if (!form) return {};
  const result: Record<string, string> = {};
  const wanted = new Set([LBL_MUSIC_NAME, LBL_ACTOR, LBL_LYRICIST, LBL_COMPOSER, LBL_AUDIOVISUAL_OWNER]);
  for (const item of form.querySelectorAll<HTMLElement>(SEL_FORM_ITEM)) {
    const label = item.querySelector(SEL_FORM_ITEM_LABEL)?.textContent?.replace(/^\*\s*/, "").trim() ?? "";
    if (!wanted.has(label)) continue;
    const input = item.querySelector<HTMLInputElement>(SEL_TEXT_INPUT);
    if (input) result[label] = input.value;
  }
  return result;
}

export async function navigateToUploadPage(signal?: AbortSignal): Promise<void> {
  if (!isOnUploadPage()) {
    // 从列表页或首页切回上传页时仅改 hash，保活当前页面与流式扫描器。
    location.hash = UPLOAD_HASH;
    return;
  }
  const oldForm = getForm();
  if (!oldForm || isBlankUploadForm()) return;

  // 优先尝试 Vue SPA 路由往返软复位表单，保留数千首内存文件句柄与后台流式扫描。
  const abortSafeWait = async (ms: number) => {
    if (signal?.aborted) {
      if (!isOnUploadPage()) location.hash = UPLOAD_HASH;
      signal.throwIfAborted();
    }
    if (signal) await wait(ms, signal);
    else await new Promise<void>((resolve) => setTimeout(resolve, ms));
  };

  location.hash = LIST_HASH;
  let unmounted = false;
  try {
    const unmountDeadline = Date.now() + 400;
    while (Date.now() < unmountDeadline) {
      const curForm = getForm();
      if (!curForm || curForm !== oldForm) {
        unmounted = true;
        break;
      }
      await abortSafeWait(40);
    }
  } catch (error) {
    if (!isOnUploadPage()) location.hash = UPLOAD_HASH;
    throw error;
  }

  location.hash = UPLOAD_HASH;
  if (unmounted) {
    const readyDeadline = Date.now() + 2_500;
    while (Date.now() < readyDeadline) {
      signal?.throwIfAborted();
      if (isOnUploadPage() && getForm() && isBlankUploadForm()) {
        recordDiag("info", "page", "FORM_SOFT_RESET", "SPA 路由软复位上传表单成功");
        return;
      }
      await abortSafeWait(60);
    }
  }

  recordDiag("info", "page", "FORM_HARD_RELOAD", "SPA 软复位未清空，回退刷新页面重置上传表单");
  location.reload();
}

export async function waitForFreshUploadPage(signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + 30_000;
  let sawOccupied = false;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (isOnUploadPage() && getForm()) {
      if (isBlankUploadForm()) return;
      sawOccupied = true;
    }
    await wait(200, signal);
  }
  throw new KsPubError(
    sawOccupied ? "ERR_UPLOAD_FORM_OCCUPIED" : "ERR_FORM_NOT_FOUND",
    sawOccupied
      ? "当前上传页仍有未清空内容，已停止，避免覆盖"
      : "未找到空白词曲上传表单，请检查登录状态或刷新页面后重试",
    { sawOccupied },
  );
}

interface SubmissionErrorPayload {
  type?: string;
  startedAt?: number;
  musicName?: string;
  errorMsg?: string;
}

interface SubmissionSuccessPayload {
  type?: string;
  startedAt?: number;
  musicName?: string;
}

export interface SubmitWaitOpts {
  automatic: boolean;
  useSaveToList: boolean;
  signal: AbortSignal;
  musicName: string;
  onHumanAction?: (message: string) => void;
}

function findVisibleErrorModals(): Array<{ box: HTMLElement; text: string }> {
  const out: Array<{ box: HTMLElement; text: string }> = [];
  for (const box of document.querySelectorAll<HTMLElement>(SEL_MODAL_BOX)) {
    if (!visible(box)) continue;
    const wrapper = box.closest(SEL_MODAL_WRAPPER);
    if (wrapper && !visible(wrapper)) continue;
    const text = (box.querySelector(SEL_MODAL_MESSAGE)?.textContent ?? box.textContent ?? "").trim();
    if (text) out.push({ box, text });
  }
  return out;
}

async function dismissDuplicateModal(musicName: string, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + 1_500;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const modal = findVisibleErrorModals().find((m) => RE_DUPLICATE_COMPOSITION.test(m.text));
    if (modal) {
      const buttons = [...modal.box.querySelectorAll<HTMLButtonElement>(SEL_MODAL_CONFIRM_BTN)].filter(
        (btn) => visible(btn) && !btn.disabled && !btn.classList.contains("is-disabled"),
      );
      const confirmBtn = buttons.find((btn) => btn.textContent?.trim() === TXT_MODAL_CONFIRM) ?? buttons[0];
      if (confirmBtn) {
        recordDiag("info", "submit", "SUBMIT_DUP_MODAL_DISMISS", "已自动点击重复作品弹窗「确定」", {
          musicName,
          modalText: modal.text,
        });
        confirmBtn.click();
        const closeDeadline = Date.now() + 1_000;
        while (Date.now() < closeDeadline) {
          if (!findVisibleErrorModals().some((m) => m.box === modal.box)) break;
          await wait(80, signal);
        }
        return true;
      }
    }
    await wait(80, signal);
  }
  return false;
}

/**
 * 触发（或等待人工点击）快手「继续上传」/「保存至作品列表」，
 * 仅在收到本次点击后的真实平台成功响应或「操作成功」提示时推进队列。
 */
export async function submitAndWait(opts: SubmitWaitOpts): Promise<void> {
  const { automatic, useSaveToList, signal, musicName, onHumanAction } = opts;
  if (!isOnUploadPage() || !getForm() || isBlankUploadForm()) {
    const err = new KsPubError("ERR_SUBMIT_NOT_READY", "当前网页不在待提交状态，请核对平台页面；若尚未提交，请点「确认未提交，重填当前首」");
    recordError("submit", err, { dom: captureDomDiagnostics() });
    throw err;
  }

  const baselineSuccess = new Map<Element, string>();
  for (const el of document.querySelectorAll(SEL_TOAST_SUCCESS)) {
    if (visible(el)) baselineSuccess.set(el, el.textContent?.trim() ?? "");
  }
  const baselineError = new Map<Element, string>();
  for (const el of document.querySelectorAll(SEL_TOAST_ERROR)) {
    if (visible(el)) baselineError.set(el, el.textContent?.trim() ?? "");
  }
  const baselineFormErr = new Map<Element, string>();
  for (const el of document.querySelectorAll(SEL_FORM_ERROR)) {
    if (visible(el)) baselineFormErr.set(el, el.textContent?.trim() ?? "");
  }
  const baselineModals = new Map<Element, string>();
  for (const modal of findVisibleErrorModals()) {
    baselineModals.set(modal.box, modal.text);
  }

  let clicked = false;
  let usedButtonText = "";
  let success = false;
  let failure = "";
  let duplicate = "";
  const waitingSince = Date.now();

  const onAccepted = (event: MessageEvent) => {
    const data = event.data as SubmissionSuccessPayload | undefined;
    if (
      !clicked ||
      event.source !== window ||
      event.origin !== location.origin ||
      data?.type !== SUBMISSION_EVENT ||
      !Number.isFinite(data.startedAt) ||
      (data.startedAt ?? 0) < waitingSince
    ) {
      return;
    }
    if (data.musicName && musicName && data.musicName !== musicName) return;
    success = true;
  };

  const onRejected = (event: MessageEvent) => {
    const data = event.data as SubmissionErrorPayload | undefined;
    if (
      !clicked ||
      event.source !== window ||
      event.origin !== location.origin ||
      data?.type !== SUBMISSION_ERROR_EVENT ||
      !Number.isFinite(data.startedAt) ||
      (data.startedAt ?? 0) < waitingSince
    ) {
      return;
    }
    const msg = data.errorMsg?.trim() || "平台提交返回失败";
    if (RE_DUPLICATE_COMPOSITION.test(msg)) duplicate = msg;
    else failure = msg;
  };

  const inspectDom = () => {
    if (clicked) {
      for (const el of document.querySelectorAll(SEL_TOAST_SUCCESS)) {
        const text = el.textContent?.trim() ?? "";
        if (visible(el) && text && baselineSuccess.get(el) !== text && RE_SUBMIT_SUCCESS.test(text)) {
          success = true;
        }
      }
    }
    for (const el of document.querySelectorAll(SEL_TOAST_ERROR)) {
      const text = el.textContent?.trim() ?? "";
      if (visible(el) && text && baselineError.get(el) !== text) {
        if (RE_DUPLICATE_COMPOSITION.test(text)) duplicate = text;
        else failure = text;
      }
    }
    for (const el of document.querySelectorAll(SEL_FORM_ERROR)) {
      const text = el.textContent?.trim() ?? "";
      if (visible(el) && text && baselineFormErr.get(el) !== text) {
        failure = text;
      }
    }
    for (const modal of findVisibleErrorModals()) {
      if (baselineModals.get(modal.box) !== modal.text) {
        if (RE_DUPLICATE_COMPOSITION.test(modal.text)) duplicate = modal.text;
        else failure = modal.text;
      }
    }
  };

  const observer = new MutationObserver(inspectDom);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });

  const onClick = (event: MouseEvent) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>(SEL_FOOTER_BUTTON);
    if (!button || !visible(button)) return;
    const text = button.textContent?.trim() ?? "";
    if (text === TXT_CONTINUE_UPLOAD || text === TXT_SAVE_TO_LIST) {
      clicked = true;
      usedButtonText = text;
    }
  };

  window.addEventListener("message", onAccepted);
  window.addEventListener("message", onRejected);
  document.addEventListener("click", onClick, true);

  let deadline = automatic ? Date.now() + 60_000 : Infinity;
  try {
    signal.throwIfAborted();
    if (automatic) {
      const targetText = useSaveToList ? TXT_SAVE_TO_LIST : TXT_CONTINUE_UPLOAD;
      const buttons = [...document.querySelectorAll<HTMLButtonElement>(SEL_FOOTER_BUTTON)].filter(
        (btn) => visible(btn) && btn.textContent?.trim() === targetText && !btn.disabled && !btn.classList.contains("is-disabled"),
      );
      if (buttons.length !== 1) {
        throw new KsPubError("ERR_SUBMIT_BTN_UNAVAILABLE", `未找到唯一可用的「${targetText}」提交按钮，已停止`, {
          targetText,
          foundCount: buttons.length,
        });
      }
      recordDiag("info", "submit", "SUBMIT_CLICK", `自动点击提交按钮：${targetText}`, { musicName });
      buttons[0]!.click(); // 仅点击一次；超时或异常绝不自动重试。
    } else {
      recordDiag("info", "submit", "SUBMIT_WAIT_HUMAN", "已开启人工提交模式，等待操作者点击", { musicName });
      onHumanAction?.("填写与上传已完成，请核对页面后手动点击「继续上传」或「保存至作品列表」，成功后自动继续。");
    }

    while (!success) {
      inspectDom();
      if (success) break;
      if (duplicate) {
        recordDiag("warn", "submit", "SUBMIT_DUPLICATE", `平台提示重复作品：${duplicate}`, { musicName });
        await dismissDuplicateModal(musicName, signal);
        throw new DuplicateCompositionError(duplicate);
      }
      if (failure) {
        throw new KsPubError("ERR_SUBMIT_XHR", `平台提交失败：${failure}`, { musicName, failure });
      }
      if (clicked && deadline === Infinity) deadline = Date.now() + 60_000;
      if (Date.now() > deadline) {
        throw new KsPubError("ERR_SUBMIT_TIMEOUT", "提交结果超时未确认，请先到作品列表核实；不会自动重复提交", { musicName });
      }
      await wait(150, signal);
    }

    recordDiag("info", "submit", "SUBMIT_OK", `提交成功：${musicName}`, { usedButtonText });

    if (usedButtonText !== TXT_SAVE_TO_LIST) {
      const resetDeadline = Date.now() + 10_000;
      while (Date.now() < resetDeadline && isOnUploadPage() && !isBlankUploadForm()) {
        await wait(100, signal);
      }
    } else {
      await wait(200, signal);
    }
  } catch (error) {
    if (!signal.aborted && !(error instanceof DuplicateCompositionError)) {
      recordError("submit", error, { dom: captureDomDiagnostics() });
    }
    throw error;
  } finally {
    onHumanAction?.("");
    observer.disconnect();
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("message", onAccepted);
    window.removeEventListener("message", onRejected);
  }
}
