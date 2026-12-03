// offscreen.ts — MV3 离屏页：在扩展安全上下文（chrome-extension://）中离线运行 Tesseract WASM，识别播放器截图文本。
import { createWorker, OEM, type Worker } from "tesseract.js";
import { parseScreenshotOcrText, type ParsedScreenshotInfo } from "./lib/ocr-parse";

interface OcrRequest {
  target?: string;
  type?: string;
  dataUrl?: string;
}

let workerPromise: Promise<Worker> | null = null;
let recognizeTail: Promise<unknown> = Promise.resolve();

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker("chi_sim+eng", OEM.LSTM_ONLY, {
      workerPath: chrome.runtime.getURL("ocr/worker.min.js"),
      workerBlobURL: false,
      corePath: chrome.runtime.getURL("ocr/tesseract-core-lstm.wasm.js"),
      langPath: chrome.runtime.getURL("ocr"),
      cacheMethod: "none",
      gzip: true,
    }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function preprocessCrop(
  img: ImageBitmap,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): HTMLCanvasElement {
  const sx = Math.max(0, Math.round(img.width * rx));
  const sy = Math.max(0, Math.round(img.height * ry));
  const sw = Math.max(1, Math.min(img.width - sx, Math.round(img.width * rw)));
  const sh = Math.max(1, Math.min(img.height - sy, Math.round(img.height * rh)));
  const scale = 2;
  const pad = 20;

  const tmp = document.createElement("canvas");
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext("2d", { willReadFrequently: true });
  if (!tctx) throw new Error("无法创建 OCR 预处理画布");
  tctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

  const imageData = tctx.getImageData(0, 0, sw, sh);
  const d = imageData.data;
  let darkSamples = 0;
  let totalSamples = 0;
  for (let i = 0; i < d.length; i += 16) {
    totalSamples++;
    if ((d[i] ?? 255) < 60 && (d[i + 1] ?? 255) < 60 && (d[i + 2] ?? 255) < 60) {
      darkSamples++;
    }
  }
  const invert = totalSamples > 0 && darkSamples > totalSamples * 0.5;

  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0);
    const out = invert
      ? lum <= 48
        ? 255
        : lum >= 95
          ? 0
          : Math.round(255 - ((lum - 48) / 47) * 255)
      : lum >= 210
        ? 255
        : lum <= 140
          ? 0
          : Math.round(((lum - 140) / 70) * 255);
    d[i] = d[i + 1] = d[i + 2] = out;
    d[i + 3] = 255;
  }
  tctx.putImageData(imageData, 0, 0);

  const outCanvas = document.createElement("canvas");
  outCanvas.width = sw * scale + pad * 2;
  outCanvas.height = sh * scale + pad * 2;
  const octx = outCanvas.getContext("2d");
  if (!octx) throw new Error("无法创建 OCR 输出画布");
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  octx.imageSmoothingEnabled = true;
  octx.drawImage(tmp, 0, 0, sw, sh, pad, pad, sw * scale, sh * scale);
  return outCanvas;
}

async function recognizeScreenshotDataUrl(dataUrl: string): Promise<ParsedScreenshotInfo> {
  const blob = await fetch(dataUrl, { signal: AbortSignal.timeout(5000) }).then((r) => r.blob());
  const img = await createImageBitmap(blob);
  try {
    const worker = await getWorker();
    // 1) 优先识别标准深底卡片的「作曲/作词区」与「歌名/歌手区」
    const cCredits = preprocessCrop(img, 0.08, 0.535, 0.84, 0.105);
    const cTitle = preprocessCrop(img, 0.05, 0.675, 0.88, 0.095);
    const [r1, r2] = await Promise.all([
      worker.recognize(cCredits),
      worker.recognize(cTitle),
    ]);
    let parsed = parseScreenshotOcrText(r1.data.text, r2.data.text);

    // 2) 若遇到非标准版式截图（两区均未识别到任何字），退回扫下半张图兜底
    if (!parsed.composer && !parsed.lyricist && !parsed.musicName && !parsed.actor) {
      const cFallback = preprocessCrop(img, 0.03, 0.45, 0.94, 0.50);
      const rf = await worker.recognize(cFallback);
      parsed = parseScreenshotOcrText(rf.data.text, rf.data.text);
    }
    return parsed;
  } finally {
    img.close();
  }
}

chrome.runtime.onMessage.addListener((msg: OcrRequest, _sender, sendResponse) => {
  if (msg?.target !== "offscreen" || msg?.type !== "ks-pub-ocr" || !msg.dataUrl) {
    return false;
  }
  const dataUrl = msg.dataUrl;
  const run = recognizeTail.then(
    () => recognizeScreenshotDataUrl(dataUrl),
    () => recognizeScreenshotDataUrl(dataUrl),
  );
  recognizeTail = run.catch(() => undefined);
  run
    .then((result) => sendResponse({ ok: true, result }))
    .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true;
});
