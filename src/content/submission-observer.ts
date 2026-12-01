// Runs in the page MAIN world at document_start. Observe Kuaishou XHR responses and sync window.__ksPubDiag.
import {
  API_AUDIO_CHECK,
  API_AUDIO_FILE_KEY,
  API_AUDIO_FINISH,
  API_AUDIO_PART,
  API_AUTH_PREFIX,
  API_SUBMIT,
  API_UPLOAD_IMAGE,
  API_UPLOAD_LYRIC,
  DIAG_STORAGE_KEY,
  DIAG_SYNC_EVENT,
  SUBMISSION_ERROR_EVENT,
  SUBMISSION_EVENT,
  UPLOAD_EVENT,
  XHR_TRACE_EVENT,
} from "./sitemap";

declare global {
  interface Window {
    __ksPubDiag?: unknown;
  }
}

try {
  const cached = sessionStorage.getItem(DIAG_STORAGE_KEY);
  if (cached) window.__ksPubDiag = JSON.parse(cached);
} catch {
  /* 忽略初始化缓存读取失败 */
}

window.addEventListener("message", (event) => {
  if (
    event.source === window &&
    event.origin === location.origin &&
    event.data?.type === DIAG_SYNC_EVENT &&
    event.data?.snapshot
  ) {
    window.__ksPubDiag = event.data.snapshot;
  }
});

type TrackedKind = "submit" | "image" | "audio" | "lyric" | "trace";

interface TrackedRequest {
  kind: TrackedKind;
  stage: string;
  method: string;
  pathname: string;
}

function classifyPath(method: string, pathname: string): TrackedRequest | null {
  if (method === "POST") {
    if (pathname === API_SUBMIT) return { kind: "submit", stage: "submit", method, pathname };
    if (pathname === API_UPLOAD_IMAGE) return { kind: "image", stage: "image", method, pathname };
    if (pathname === API_UPLOAD_LYRIC) return { kind: "lyric", stage: "lyric", method, pathname };
    if (pathname === API_AUDIO_FILE_KEY) return { kind: "audio", stage: "fileKey", method, pathname };
    if (pathname === API_AUDIO_PART) return { kind: "audio", stage: "partFile", method, pathname };
    if (pathname === API_AUDIO_FINISH) return { kind: "audio", stage: "partUploadFinish", method, pathname };
    if (pathname === API_AUDIO_CHECK) return { kind: "audio", stage: "audio-check", method, pathname };
  }
  if (pathname.startsWith(API_AUTH_PREFIX)) {
    return { kind: "trace", stage: "api", method, pathname };
  }
  return null;
}

const origOpen = XMLHttpRequest.prototype.open;
const origSend = XMLHttpRequest.prototype.send;
const tracked = new WeakMap<XMLHttpRequest, TrackedRequest>();

XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: Parameters<typeof origOpen>) {
  try {
    const method = String(args[0] ?? "").toUpperCase();
    const url = new URL(String(args[1] ?? ""), location.href);
    const meta = url.origin === location.origin ? classifyPath(method, url.pathname) : null;
    if (meta) tracked.set(this, meta);
    else tracked.delete(this);
  } catch {
    tracked.delete(this);
  }
  return origOpen.apply(this, args);
} as typeof origOpen;

XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
  const meta = tracked.get(this);
  if (meta) {
    const startedAt = Date.now();
    let musicName = "";
    if (meta.kind === "submit" && typeof body === "string") {
      try {
        const parsed = JSON.parse(body) as { musicName?: unknown };
        if (typeof parsed?.musicName === "string") musicName = parsed.musicName;
      } catch {
        /* 忽略非 JSON 请求体 */
      }
    }

    const emitTrace = (status: number, ok: boolean, resultCode?: unknown, errorMsg?: string) => {
      window.postMessage(
        {
          type: XHR_TRACE_EVENT,
          trace: {
            ts: Date.now(),
            method: meta.method,
            pathname: meta.pathname,
            status,
            ok,
            durationMs: Math.max(0, Date.now() - startedAt),
            ...(resultCode !== undefined ? { resultCode } : {}),
            ...(errorMsg ? { errorMsg } : {}),
          },
        },
        location.origin,
      );
    };

    const emitFailure = (status: number, errorMsg: string, resultCode?: unknown) => {
      emitTrace(status, false, resultCode, errorMsg);
      if (meta.kind === "submit") {
        window.postMessage(
          { type: SUBMISSION_ERROR_EVENT, startedAt, musicName, errorMsg, resultCode },
          location.origin,
        );
      } else if (meta.kind !== "trace") {
        window.postMessage(
          { type: UPLOAD_EVENT, startedAt, kind: meta.kind, stage: meta.stage, ok: false, errorMsg },
          location.origin,
        );
      }
    };

    const onLoad = () => {
      try {
        const payload =
          this.responseType === "json"
            ? (this.response as { result?: unknown; error_msg?: unknown } | null)
            : (JSON.parse(this.responseText) as { result?: unknown; error_msg?: unknown } | null);
        const ok = this.status >= 200 && this.status < 300 && (payload?.result === 1 || payload?.result === "1");
        const errorMsg =
          typeof payload?.error_msg === "string" && payload.error_msg.trim()
            ? payload.error_msg.trim()
            : ok
              ? ""
              : `HTTP ${this.status} / result=${String(payload?.result ?? "unknown")}`;
        if (meta.kind === "submit") {
          if (ok) {
            emitTrace(this.status, true, payload?.result);
            window.postMessage({ type: SUBMISSION_EVENT, startedAt, musicName }, location.origin);
          } else {
            emitFailure(this.status, errorMsg, payload?.result);
          }
        } else if (meta.kind === "trace") {
          emitTrace(this.status, ok, payload?.result, errorMsg || undefined);
        } else {
          emitTrace(this.status, ok, payload?.result, errorMsg || undefined);
          window.postMessage(
            { type: UPLOAD_EVENT, startedAt, kind: meta.kind, stage: meta.stage, ok, errorMsg },
            location.origin,
          );
        }
      } catch {
        emitFailure(this.status || 0, `HTTP ${this.status || "响应解析失败"}`);
      }
    };

    this.addEventListener("load", onLoad, { once: true });
    this.addEventListener("error", () => emitFailure(this.status || 0, "网络请求失败"), { once: true });
    this.addEventListener("abort", () => emitFailure(this.status || 0, "请求已取消"), { once: true });
    this.addEventListener("timeout", () => emitFailure(this.status || 0, "请求超时"), { once: true });
  }
  return origSend.call(this, body);
};
