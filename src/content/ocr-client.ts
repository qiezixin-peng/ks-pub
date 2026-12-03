// ocr-client.ts — content script 向后台 Offscreen 文档发送截图进行离线 OCR 识别，并合并缺失字段。
import { mergeJobWithOcr, type ParsedScreenshotInfo } from "../lib/ocr-parse";
import type { CompositionJob } from "../lib/types";
import { recordDiag } from "./diagnostics";

interface OcrResponse {
  ok?: boolean;
  result?: ParsedScreenshotInfo;
  error?: string;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("读取截图文件失败"));
    reader.readAsDataURL(file);
  });
}

function canCallExtensionOcr(): boolean {
  try {
    return typeof chrome !== "undefined" && Boolean(chrome.runtime?.id) && typeof chrome.runtime.sendMessage === "function";
  } catch {
    return false;
  }
}

/** 对播放器截图执行本地离线 OCR，并将结果按方案 A 合并到作业元数据。 */
export async function enrichJobWithScreenshotOcr(
  job: CompositionJob,
  screenshotFile: File | undefined,
  timeoutMs = 15_000,
): Promise<CompositionJob> {
  if (job.ocrDone || !screenshotFile || !canCallExtensionOcr()) {
    return job;
  }

  try {
    const dataUrl = await fileToDataUrl(screenshotFile);
    const response = await Promise.race([
      chrome.runtime.sendMessage({
        target: "background",
        type: "ks-pub-ocr",
        dataUrl,
      }) as Promise<OcrResponse | undefined>,
      new Promise<undefined>((_, reject) =>
        setTimeout(() => reject(new Error("截图本地 OCR 识别超时")), timeoutMs),
      ),
    ]);

    if (response?.ok && response.result) {
      const merged = mergeJobWithOcr(job, response.result);
      recordDiag("info", "publish", "OCR_OK", `截图识别完成：${screenshotFile.name}`, {
        ocr: response.result,
        merged: {
          musicName: merged.musicName,
          actor: merged.actor,
          lyricist: merged.lyricist,
          composer: merged.composer,
        },
      });
      return merged;
    }

    recordDiag("warn", "publish", "OCR_FAIL", `截图 OCR 未返回结果：${response?.error ?? "未知错误"}`, {
      fileName: screenshotFile.name,
    });
    return { ...job, ocrDone: true };
  } catch (error) {
    recordDiag(
      "warn",
      "publish",
      "OCR_ERROR",
      `截图 OCR 异常：${error instanceof Error ? error.message : String(error)}`,
      { fileName: screenshotFile.name },
    );
    return { ...job, ocrDone: true };
  }
}
