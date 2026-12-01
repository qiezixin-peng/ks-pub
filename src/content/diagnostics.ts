// diagnostics.ts — 结构化错误码、DOM 快照、XHR 轨迹与跨隔离世界诊断导出（用于人工排查与浏览器自动化定位）。
import { APP_VERSION } from "../lib/version.ts";
import {
  DIAG_STORAGE_KEY,
  DIAG_SYNC_EVENT,
  PANEL_ROOT_ID,
  SEL_AUDIO_ITEM,
  SEL_AUDIO_PLAYER,
  SEL_AUDIO_PROGRESS,
  SEL_FOOTER_BUTTON,
  SEL_FORM,
  SEL_FORM_ERROR,
  SEL_FORM_ITEM,
  SEL_FORM_ITEM_LABEL,
  SEL_IMG_PREVIEW,
  SEL_IMG_PROGRESS,
  SEL_LYRIC_NAME,
  SEL_LYRIC_PROGRESS,
  SEL_MODAL_BOX,
  SEL_MODAL_MESSAGE,
  SEL_TEXT_INPUT,
  SEL_TOAST,
  SEL_UPLOAD_INPUT,
} from "./sitemap.ts";

export type DiagLevel = "info" | "warn" | "error";
export type DiagScope = "panel" | "controller" | "publish" | "upload" | "submit" | "xhr" | "page";

export interface DiagEntry {
  seq: number;
  ts: number;
  level: DiagLevel;
  scope: DiagScope;
  code: string;
  msg: string;
  data?: Record<string, unknown>;
}

export interface XhrTraceEntry {
  ts: number;
  method: string;
  pathname: string;
  status: number;
  ok: boolean;
  durationMs: number;
  resultCode?: unknown;
  errorMsg?: string;
}

export interface DiagRuntimeState {
  phase: string;
  paused: boolean;
  busy: boolean;
  index: number;
  total: number;
  currentSong: string;
  lastStep: string;
  message: string;
  errorCode: string;
}

export interface DiagSnapshot {
  version: string;
  updatedAt: number;
  runtime: DiagRuntimeState;
  lastFailure: {
    ts: number;
    scope: DiagScope;
    code: string;
    msg: string;
    details?: Record<string, unknown>;
    dom?: Record<string, unknown>;
  } | null;
  recentEvents: DiagEntry[];
  xhrTrace: XhrTraceEntry[];
}

export class KsPubError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "KsPubError";
    this.code = code;
    this.details = details;
  }
}

const MAX_DIAG_ENTRIES = 200;
const MAX_XHR_TRACES = 60;
const MAX_STORAGE_BYTES = 48 * 1024;

let seq = 0;
const events: DiagEntry[] = [];
const xhrTraces: XhrTraceEntry[] = [];
let lastFailure: DiagSnapshot["lastFailure"] = null;
let runtimeState: DiagRuntimeState = {
  phase: "idle",
  paused: false,
  busy: false,
  index: 0,
  total: 0,
  currentSong: "",
  lastStep: "",
  message: "",
  errorCode: "",
};

function normalizeLabel(text: string | null | undefined): string {
  return (text ?? "").replace(/^\*\s*/, "").replace(/\s+/g, " ").trim();
}

function visible(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
}

/** 采集当前上传页的精简只读 DOM 快照，用于定位选择器失效、校验失败或卡点状态。 */
export function captureDomDiagnostics(): Record<string, unknown> {
  if (typeof document === "undefined") return {};
  const form = document.querySelector<HTMLElement>(SEL_FORM);
  const items = [...(form?.querySelectorAll<HTMLElement>(SEL_FORM_ITEM) ?? [])]
    .filter((item) => !item.closest(`#${PANEL_ROOT_ID}`))
    .map((item) => {
      const label = normalizeLabel(item.querySelector(SEL_FORM_ITEM_LABEL)?.textContent);
      const textInput = item.querySelector<HTMLInputElement>(SEL_TEXT_INPUT);
      const fileInput = item.querySelector<HTMLInputElement>(SEL_UPLOAD_INPUT);
      const audioEl = item.querySelector<HTMLAudioElement>(SEL_AUDIO_PLAYER);
      return {
        label,
        inputValue: textInput ? textInput.value : undefined,
        inputDisabled: textInput ? textInput.disabled : undefined,
        uploadAccept: fileInput ? fileInput.accept : undefined,
        uploadDisabled: fileInput ? fileInput.disabled : undefined,
        imgPreview: item.querySelectorAll(SEL_IMG_PREVIEW).length,
        audioItem: item.querySelectorAll(SEL_AUDIO_ITEM).length,
        audioSrcPresent: Boolean((audioEl?.getAttribute("src") ?? "").trim()),
        lyricPreview: item.querySelectorAll(SEL_LYRIC_NAME).length,
        progressCount:
          item.querySelectorAll(`${SEL_IMG_PROGRESS}, ${SEL_AUDIO_PROGRESS}, ${SEL_LYRIC_PROGRESS}`).length,
      };
    });

  const toasts = [...document.querySelectorAll(SEL_TOAST)]
    .filter((el) => visible(el) && !el.closest(`#${PANEL_ROOT_ID}`))
    .map((el) => ({ className: el.className, text: el.textContent?.trim() ?? "" }));

  const modals = [...document.querySelectorAll(SEL_MODAL_BOX)]
    .filter((el) => visible(el) && !el.closest(`#${PANEL_ROOT_ID}`))
    .map((el) => ({ text: (el.querySelector(SEL_MODAL_MESSAGE)?.textContent ?? el.textContent ?? "").trim() }))
    .filter((m) => m.text);

  const formErrors = [...document.querySelectorAll(SEL_FORM_ERROR)]
    .filter((el) => visible(el) && !el.closest(`#${PANEL_ROOT_ID}`))
    .map((el) => el.textContent?.trim() ?? "")
    .filter(Boolean);

  const footerButtons = [...document.querySelectorAll<HTMLButtonElement>(SEL_FOOTER_BUTTON)]
    .filter((btn) => !btn.closest(`#${PANEL_ROOT_ID}`))
    .map((btn) => ({
      text: btn.textContent?.trim() ?? "",
      visible: visible(btn),
      disabled: btn.disabled || btn.classList.contains("is-disabled"),
      className: btn.className,
    }));

  return {
    href: typeof location !== "undefined" ? location.href : "",
    hash: typeof location !== "undefined" ? location.hash : "",
    title: document.title,
    hasPrimaryForm: Boolean(form && visible(form)),
    fallbackElFormCount: document.querySelectorAll(".el-form").length,
    fallbackFormItemCount: document.querySelectorAll(SEL_FORM_ITEM).length,
    items,
    toasts,
    modals,
    formErrors,
    footerButtons,
  };
}

function buildSnapshot(eventLimit = events.length, traceLimit = xhrTraces.length): DiagSnapshot {
  return {
    version: APP_VERSION,
    updatedAt: Date.now(),
    runtime: { ...runtimeState },
    lastFailure,
    recentEvents: events.slice(-eventLimit),
    xhrTrace: xhrTraces.slice(-traceLimit),
  };
}

function syncDiagnostics(): void {
  let snapshot = buildSnapshot();
  let serialized = JSON.stringify(snapshot);
  if (serialized.length > MAX_STORAGE_BYTES) {
    snapshot = buildSnapshot(40, 20);
    serialized = JSON.stringify(snapshot);
  }
  if (serialized.length > MAX_STORAGE_BYTES) {
    snapshot = { ...snapshot, lastFailure: lastFailure ? { ...lastFailure, dom: undefined } : null };
    serialized = JSON.stringify(snapshot);
  }

  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(DIAG_STORAGE_KEY, serialized);
    }
  } catch {
    /* 忽略受限存储异常 */
  }

  try {
    if (typeof window !== "undefined" && typeof window.postMessage === "function" && location.origin !== "null") {
      window.postMessage({ type: DIAG_SYNC_EVENT, snapshot }, location.origin);
    }
  } catch {
    /* 忽略非浏览器或跨源沙箱环境 */
  }
}

export function recordDiag(
  level: DiagLevel,
  scope: DiagScope,
  code: string,
  msg: string,
  data?: Record<string, unknown>,
): void {
  const entry: DiagEntry = {
    seq: ++seq,
    ts: Date.now(),
    level,
    scope,
    code,
    msg,
    ...(data ? { data } : {}),
  };
  events.push(entry);
  if (events.length > MAX_DIAG_ENTRIES) events.shift();

  const prefix = `[ks-pub][${scope}][${code}] ${msg}`;
  if (level === "error") console.error(prefix, data ?? "");
  else if (level === "warn") console.warn(prefix, data ?? "");
  else console.info(prefix, data ?? "");

  syncDiagnostics();
}

export function recordXhrTrace(entry: XhrTraceEntry): void {
  xhrTraces.push(entry);
  if (xhrTraces.length > MAX_XHR_TRACES) xhrTraces.shift();
  if (!entry.ok) {
    recordDiag("warn", "xhr", "XHR_FAIL", `${entry.method} ${entry.pathname} 失败`, {
      status: entry.status,
      resultCode: entry.resultCode,
      errorMsg: entry.errorMsg,
      durationMs: entry.durationMs,
    });
    return;
  }
  syncDiagnostics();
}

export function recordError(
  scope: DiagScope,
  error: unknown,
  extra?: { dom?: Record<string, unknown>; code?: string },
): void {
  const code =
    extra?.code ?? (error instanceof KsPubError ? error.code : "ERR_UNEXPECTED");
  const msg = error instanceof Error ? error.message : String(error);
  const details = error instanceof KsPubError ? error.details : undefined;
  const dom = extra?.dom ?? captureDomDiagnostics();

  lastFailure = {
    ts: Date.now(),
    scope,
    code,
    msg,
    ...(details ? { details } : {}),
    dom,
  };
  runtimeState = { ...runtimeState, errorCode: code };
  recordDiag("error", scope, code, msg, details);
}

export function setDiagRuntimeState(partial: Partial<DiagRuntimeState>): void {
  runtimeState = { ...runtimeState, ...partial };
  syncDiagnostics();
}

export function getDiagSnapshot(): DiagSnapshot {
  return buildSnapshot();
}

export function clearDiagnostics(): void {
  events.length = 0;
  xhrTraces.length = 0;
  lastFailure = null;
  runtimeState = { ...runtimeState, errorCode: "" };
  syncDiagnostics();
}

export function syncPanelAttributes(panelEl: Element | null | undefined): void {
  if (!(panelEl instanceof HTMLElement)) return;
  panelEl.dataset.ksPubPhase = runtimeState.phase;
  panelEl.dataset.ksPubErrorCode = runtimeState.errorCode;
  panelEl.dataset.ksPubLastStep = runtimeState.lastStep;
}
