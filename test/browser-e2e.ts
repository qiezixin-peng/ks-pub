// Browser integration harness for ks-pub: runs real sidebar/panel/controller/IndexedDB/publish/batch-page/observer
// against a local mock of https://musicbiz.kuaishou.com/#/work/composition/upload served by scripts/test-browser.mjs.
import { currentBatch, humanAction, logs, notice, subscribe } from "../src/content/batch-controller";
import { clearBatch } from "../src/content/batch-store";
import { buildPublishPanel } from "../src/content/publish-panel";
import { PANEL_ROOT_ID } from "../src/content/sitemap";

declare global {
  interface Window {
    testResult?: unknown;
  }
}

const scenario = new URLSearchParams(location.search).get("scenario") ?? "auto-batch";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function makePngFile(name: string, width: number, height: number): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#3c6e47";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.font = "28px sans-serif";
  ctx.fillText(name, 20, 60);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas toBlob failed"))), "image/png"),
  );
  return new File([blob], name, { type: "image/png" });
}

function makeFakeEntry(name: string, fileObj: File) {
  return {
    name,
    isDirectory: false,
    isFile: true,
    file: (callback: (value: File) => void) => callback(fileObj),
  };
}

function makeFakeDir(name: string, children: unknown[]) {
  return {
    name,
    isDirectory: true,
    isFile: false,
    createReader: () => {
      let read = false;
      return {
        readEntries: (callback: (entries: unknown[]) => void) => {
          callback(read ? [] : children);
          read = true;
        },
      };
    },
  };
}

const LYRICS = `词 Lyrics：搞什么音乐\\山踏嵽
曲 Composed：搞什么音乐\\Leicha
OP：丁登音乐

推窗轻嗅晨风凉 檐下新燕啄泥忙
一抹春妆赴春光`;

async function main(): Promise<void> {
  const initKey = `ks-e2e-started:${scenario}`;
  const isFirstLoad = sessionStorage.getItem(initKey) !== "1";
  if (isFirstLoad) {
    sessionStorage.setItem(initKey, "1");
    await clearBatch();
    localStorage.clear();
  }
  if (!location.hash.includes("/work/composition/upload")) {
    location.hash = "#/work/composition/upload";
    await new Promise((r) => setTimeout(r, 80));
  }

  const panel = document.createElement("div");
  panel.id = PANEL_ROOT_ID;
  const body = document.createElement("div");
  body.className = "ks-pub-body";
  panel.append(body);
  document.body.append(panel);
  buildPublishPanel(body);

  // 等待 settings restore 完成
  await new Promise((r) => setTimeout(r, 100));

  if (isFirstLoad && scenario === "manual-mode") {
    const checkboxes = [...panel.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
    // 第 1 个复选框是「填完自动提交」
    const autoChk = checkboxes[0];
    assert(autoChk, "缺少填完自动提交复选框");
    autoChk.checked = false;
    autoChk.dispatchEvent(new Event("change", { bubbles: true }));
  }

  let finished = false;
  let lastManualIndex = -1;
  subscribe(() => {
    if (finished) return;
    const b = currentBatch;
    if (!b) return;

    if (scenario === "audio-fail" || scenario === "non-square-screenshot") {
      if (b.paused && b.phase === "filling") {
        finished = true;
        void (async () => {
          const resp = await fetch("/__e2e/state").then((r) => r.json());
          window.testResult = {
            ok:
              resp.submissions.length === 0 &&
              b.items[0]?.status === "failed" &&
              (scenario === "audio-fail"
                ? /音频/.test(b.message)
                : /640×640|正方形/.test(b.message)),
            scenario,
            message: b.message,
            submissions: resp.submissions,
            touched: resp.touched,
          };
        })();
      }
      return;
    }

    if (scenario === "manual-mode" && b.phase === "review" && !b.paused && humanAction && lastManualIndex !== b.index) {
      lastManualIndex = b.index;
      setTimeout(() => {
        if (currentBatch?.phase !== "review") return;
        const btns = [...document.querySelectorAll<HTMLButtonElement>(".form-footer button")];
        const cont = btns.find((btn) => btn.textContent?.trim() === "继续上传");
        assert(cont && !cont.disabled, "手动模式下继续上传按钮不可用");
        cont.click();
      }, 80);
      return;
    }

    if (b.paused && b.phase !== "done") {
      finished = true;
      window.testResult = {
        ok: false,
        scenario,
        notice,
        message: b.message,
        logs,
      };
      return;
    }

    if (b.phase === "done") {
      finished = true;
      void (async () => {
        const resp = await fetch("/__e2e/state").then((r) => r.json());
        if (scenario === "auto-batch") {
          const traces = (window as Window & { __ksPubDiag?: { xhrTrace?: Array<{ pathname: string; ts: number }> } })
            .__ksPubDiag?.xhrTrace ?? [];
          const firstLyricTrace = traces.find((t) => t.pathname.endsWith("/upload/lyric"));
          const firstAudioCheckTrace = traces.find((t) => t.pathname.endsWith("/upload/audio/check"));
          const parallelOk = Boolean(firstLyricTrace && firstAudioCheckTrace && firstLyricTrace.ts < firstAudioCheckTrace.ts);
          const ok =
            parallelOk &&
            b.items.length === 3 &&
            b.items.every((item) => item.status === "submitted") &&
            resp.submissions.length === 3 &&
            resp.submissions.every(
              (sub: Record<string, unknown>) =>
                sub.uploadType === 3 &&
                sub.actor === "姜南溪" &&
                sub.lyricist === "搞什么音乐\\山踏嵽" &&
                sub.composer === "搞什么音乐\\Leicha" &&
                sub.audiovisualOwner === "" &&
                typeof sub.thirdPartyPlayerScreenshotsKey === "string" &&
                sub.thirdPartyPlayerScreenshotsKey.length > 0 &&
                typeof sub.musicKey === "string" &&
                sub.musicKey.length > 0 &&
                typeof sub.lyricKey === "string" &&
                sub.lyricKey.length > 0 &&
                sub.sheetMusicKey === "" &&
                Array.isArray(sub.rightFileKeys) &&
                sub.rightFileKeys.length === 0,
            ) &&
            resp.submissions.map((s: Record<string, unknown>) => s.musicName).join("|") ===
              "一抹春妆赴春光|一抹春妆赴春光（0.8x）|一抹春妆赴春光（1.2x）" &&
            !resp.touched.sheetMusic &&
            !resp.touched.rights;
          window.testResult = {
            ok,
            parallelOk,
            scenario,
            submissions: resp.submissions,
            touched: resp.touched,
            message: b.message,
          };
          return;
        }
        if (scenario === "manual-mode") {
          window.testResult = {
            ok: b.items.length === 2 && b.items.every((i) => i.status === "submitted") && resp.submissions.length === 2,
            scenario,
            submissions: resp.submissions,
          };
          return;
        }
        if (scenario === "duplicate-skip") {
          window.testResult = {
            ok:
              b.items.length === 2 &&
              b.items[0]?.status === "skipped" &&
              b.items[1]?.status === "submitted" &&
              resp.touched.dupModalConfirm === true &&
              resp.submissions.length === 1 &&
              resp.submissions[0]?.musicName === "一抹春妆赴春光（0.8x）",
            scenario,
            dupModalConfirm: resp.touched.dupModalConfirm,
            statuses: b.items.map((i) => i.status),
            submissions: resp.submissions,
          };
        }
      })();
    }
  });

  if (!isFirstLoad) return;

  // 构造虚拟文件夹并触发 drop 导入
  const songs =
    scenario === "auto-batch"
      ? ["一抹春妆赴春光", "一抹春妆赴春光（0.8x）", "一抹春妆赴春光（1.2x）"]
      : scenario === "audio-fail" || scenario === "non-square-screenshot"
        ? ["一抹春妆赴春光"]
        : ["一抹春妆赴春光", "一抹春妆赴春光（0.8x）"];

  const songDirs = [];
  for (const song of songs) {
    const shotDims = scenario === "non-square-screenshot" ? [800, 600] : [800, 800];
    const shot = await makePngFile(`${song}.png`, shotDims[0]!, shotDims[1]!);
    const cover = await makePngFile("封面.jpg", 1440, 1440);
    const wav = new File(["RIFF-fake-wav-audio-content-123456"], `${song}.wav`, { type: "audio/wav" });
    const txt = new File([LYRICS], `${song}.txt`, { type: "text/plain" });
    songDirs.push(
      makeFakeDir(`姜南溪-${song}`, [
        makeFakeEntry(shot.name, shot),
        makeFakeEntry(cover.name, cover),
        makeFakeEntry(wav.name, wav),
        makeFakeEntry(txt.name, txt),
      ]),
    );
  }
  const root = makeFakeDir("【快手】物料", songDirs);
  const dropItems = [{ kind: "file", type: "", webkitGetAsEntry: () => root }];
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", {
    value: { items: dropItems, files: [] },
  });
  panel.querySelector(".ks-pub-drop")!.dispatchEvent(drop);
  dropItems.length = 0;
}

void main().catch((error) => {
  window.testResult = { ok: false, scenario, error: String(error) };
});
