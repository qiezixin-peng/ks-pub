import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KsPubError,
  clearDiagnostics,
  getDiagSnapshot,
  recordDiag,
  recordError,
  recordXhrTrace,
  setDiagRuntimeState,
} from "../src/content/diagnostics.ts";
import { DIAG_STORAGE_KEY } from "../src/content/sitemap.ts";

test("diagnostics 环形缓冲上限、结构化错误码及 sessionStorage 同步正常", () => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
    },
  });

  clearDiagnostics();
  setDiagRuntimeState({ phase: "filling", currentSong: "测试歌曲", index: 0, total: 1 });

  for (let i = 0; i < 230; i++) {
    recordDiag("info", "publish", `CODE_${i}`, `事件 ${i}`);
  }
  for (let i = 0; i < 75; i++) {
    recordXhrTrace({
      ts: i,
      method: "POST",
      pathname: "/rest/kd/music/business/authorization/upload/partFile",
      status: 200,
      ok: true,
      durationMs: 12,
    });
  }

  recordError("upload", new KsPubError("ERR_UPLOAD_XHR", "音频检测失败", { stage: "audio-check" }), {
    dom: { hasPrimaryForm: true },
  });

  const snap = getDiagSnapshot();
  assert.equal(snap.recentEvents.length, 200);
  assert.equal(snap.xhrTrace.length, 60);
  assert.equal(snap.lastFailure?.code, "ERR_UPLOAD_XHR");
  assert.equal(snap.lastFailure?.msg, "音频检测失败");
  assert.deepEqual(snap.lastFailure?.details, { stage: "audio-check" });
  assert.equal(snap.runtime.errorCode, "ERR_UPLOAD_XHR");

  const stored = JSON.parse(storage.get(DIAG_STORAGE_KEY) ?? "null") as typeof snap;
  assert.ok(stored);
  assert.equal(stored.lastFailure?.code, "ERR_UPLOAD_XHR");

  clearDiagnostics();
  assert.equal(getDiagSnapshot().recentEvents.length, 0);
  assert.equal(getDiagSnapshot().xhrTrace.length, 0);
  assert.equal(getDiagSnapshot().lastFailure, null);
  assert.equal(getDiagSnapshot().runtime.errorCode, "");

  // 业务 warn/error 不触发 console.error / console.warn（防止扩展管理页误亮红色错误角标）
  const origError = console.error;
  const origWarn = console.warn;
  let badConsoleCalls = 0;
  console.error = () => { badConsoleCalls++; };
  console.warn = () => { badConsoleCalls++; };
  try {
    recordDiag("warn", "publish", "STALE_SHOT_ERROR_IGNORED", "忽略残留提示", { test: true });
    recordError("submit", new KsPubError("ERR_SUBMIT_XHR", "重复提交"));
    assert.equal(badConsoleCalls, 0);
  } finally {
    console.error = origError;
    console.warn = origWarn;
    clearDiagnostics();
  }
});
