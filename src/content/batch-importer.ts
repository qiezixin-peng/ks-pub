// batch-importer.ts — 大批量物料流式导入管线：统一承接拖拽目录流与目录选择器，
// 实现自适应分块入队、后台扫码中止、夹带表格自动识别以及断点目录续传回填。
import type { RehydrateResult } from "../lib/batch.ts";
import { validateBatch } from "../lib/batch.ts";
import { LEGACY_XLS_EXT, TABLE_EXT, type CreditTableIndex } from "../lib/credit-table.ts";
import {
  AUDIO_EXT,
  IGNORED_PATH_RE,
  UNSUPPORTED_AUDIO_EXT,
  findICloudMaterialStubs,
  parseBatchJobs,
  partitionBatchProjects,
  relPath,
} from "../lib/parseJob.ts";
import type { PublishQueueItem, UploadType } from "../lib/types.ts";
import {
  readLyricTexts,
  streamCapturedDrop,
  yieldScanTurn,
  type CapturedDropSource,
} from "./drop-files.ts";

export type ImportSource =
  | { kind: "drop"; captured: CapturedDropSource }
  | { kind: "files"; files: File[] };

export interface MaterialImportDeps {
  getUploadType: () => UploadType;
  getAutoSubmit: () => boolean;
  getFinishToList: () => boolean;
  getCreditTable: () => CreditTableIndex | null;
  onTableFiles: (files: File[]) => Promise<CreditTableIndex>;
  onStage: (message: string) => void;
  assertValidContext: () => Promise<void>;
  isContextInvalidated: (error: unknown) => boolean;
  startBatch: (
    items: PublishQueueItem[],
    autoSubmit: boolean,
    finishToList: boolean,
    scanComplete: boolean,
    awaitingTableConfirm?: boolean,
  ) => Promise<void>;
  appendBatchItems: (items: PublishQueueItem[]) => Promise<void>;
  finishBatchScan: () => Promise<void>;
  rehydrateBatchItems: (items: PublishQueueItem[]) => Promise<RehydrateResult & { resumed: boolean }>;
}

export interface MaterialImportOptions {
  source: ImportSource;
  mode: "normal" | "rehydrate";
  signal?: AbortSignal;
}

export interface MaterialImportResult {
  aborted: boolean;
  importedTable: boolean;
  recognized: number;
  rehydrated: number;
  skippedCompleted: number;
  added: number;
  failures: string[];
}

export function adaptiveImportChunkSize(recognized: number, mode: "normal" | "rehydrate"): number {
  if (mode === "rehydrate") return recognized < 20 ? 5 : 25;
  if (recognized < 30) return 5;
  if (recognized < 200) return 20;
  return 100;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  return error instanceof Error && error.name === "AbortError";
}

function directoryLabel(dirPath: string, files: File[]): string {
  if (dirPath && dirPath !== "__root__") return dirPath.split("/").at(-1) || dirPath;
  const first = files[0];
  return first ? relPath(first).split("/").slice(-2, -1)[0] || first.name : "未知项目";
}

export async function runMaterialImport(
  deps: MaterialImportDeps,
  options: MaterialImportOptions,
): Promise<MaterialImportResult> {
  const { source, mode, signal } = options;
  let started = false;
  let importedTable = false;
  let recognized = 0;
  let rehydrated = 0;
  let skippedCompleted = 0;
  let added = 0;
  let lastStageAt = 0;
  let aborted = false;

  const pendingAdditions: PublishQueueItem[] = [];
  const failures: string[] = [];
  const icloudStubs: string[] = [];
  const legacyXlsNames: string[] = [];

  const reportStage = (message: string, force = false) => {
    const now = Date.now();
    if (!force && now - lastStageAt < 120) return;
    lastStageAt = now;
    deps.onStage(message);
  };

  const flushPending = async () => {
    if (!pendingAdditions.length) return;
    const chunk = pendingAdditions.splice(0, pendingAdditions.length);
    if (mode === "rehydrate") {
      const res = await deps.rehydrateBatchItems(chunk);
      rehydrated += res.rehydrated;
      skippedCompleted += res.skippedCompleted;
      added += res.added;
      return;
    }
    await deps.appendBatchItems(chunk);
  };

  const handleTable = async (xlsxFiles: File[]) => {
    if (!xlsxFiles.length) return;
    reportStage(`正在解析词曲表格（${xlsxFiles.length} 个）…`, true);
    await yieldScanTurn();
    await deps.onTableFiles(xlsxFiles);
    importedTable = true;
  };

  const processProjectFiles = async (dirPath: string, files: File[], totalHint?: number) => {
    signal?.throwIfAborted();
    await deps.assertValidContext();

    for (const stub of findICloudMaterialStubs(files)) icloudStubs.push(stub);
    for (const f of files) {
      if (LEGACY_XLS_EXT.test(f.name) && !TABLE_EXT.test(f.name)) legacyXlsNames.push(f.name);
    }

    const hasAudioCandidate = files.some(
      (file) => AUDIO_EXT.test(file.name) || UNSUPPORTED_AUDIO_EXT.test(file.name),
    );
    if (!hasAudioCandidate) return;

    reportStage(
      mode === "rehydrate"
        ? `正在匹配本地素材续传：已匹配 ${recognized} 首…`
        : `正在扫描项目：已识别 ${recognized}${totalHint ? ` / 约 ${totalHint} 组` : ""} 首…`,
      recognized === 0,
    );

    let items: PublishQueueItem[] = [];
    try {
      items = parseBatchJobs({
        files,
        textByRelPath: await readLyricTexts(files),
        uploadType: deps.getUploadType(),
        creditTable: deps.getCreditTable(),
      });
      if (items.length) validateBatch(items);
    } catch (error) {
      if (deps.isContextInvalidated(error) || isAbortError(error, signal)) throw error;
      failures.push(`${directoryLabel(dirPath, files)}：${(error as Error).message}`);
      return;
    }
    if (!items.length) return;

    if (mode === "normal" && !started) {
      await deps.startBatch(items, deps.getAutoSubmit(), deps.getFinishToList(), false, !deps.getCreditTable());
      started = true;
      recognized += items.length;
      return;
    }

    pendingAdditions.push(...items);
    recognized += items.length;
    if (pendingAdditions.length >= adaptiveImportChunkSize(recognized, mode)) {
      await flushPending();
    }
  };

  try {
    if (source.kind === "files") {
      const validFiles = source.files.filter((file) => !IGNORED_PATH_RE.test(relPath(file)));
      if (!validFiles.length) throw new Error("没有读取到文件，请拖入或选择快手物料文件夹");
      const xlsxFiles = validFiles.filter((file) => TABLE_EXT.test(file.name));
      if (xlsxFiles.length) await handleTable(xlsxFiles);
      for (const f of validFiles) {
        if (LEGACY_XLS_EXT.test(f.name) && !TABLE_EXT.test(f.name)) legacyXlsNames.push(f.name);
      }
      for (const stub of findICloudMaterialStubs(validFiles)) icloudStubs.push(stub);

      const projects = partitionBatchProjects(validFiles);
      for (const [index, projectFiles] of projects.entries()) {
        signal?.throwIfAborted();
        if (index > 0) await yieldScanTurn();
        await processProjectFiles("", projectFiles, projects.length);
      }
    } else {
      const { meta } = source.captured;
      if (!meta.entryCount && !meta.handleCount && !meta.fileCount) {
        throw new Error("没有读取到文件，请拖入或选择快手物料文件夹");
      }
      await streamCapturedDrop(
        source.captured,
        {
          onTableFiles: handleTable,
          onDirectoryFiles: (dirPath, files) => processProjectFiles(dirPath, files),
        },
        signal,
      );
    }
    await flushPending();
  } catch (error) {
    if (isAbortError(error, signal)) {
      aborted = true;
      await flushPending().catch(() => undefined);
    } else {
      throw error;
    }
  } finally {
    if (mode === "normal" && started) await deps.finishBatchScan();
  }

  if (!aborted && recognized === 0) {
    if (importedTable && !failures.length) {
      return { aborted: false, importedTable: true, recognized: 0, rehydrated: 0, skippedCompleted: 0, added: 0, failures };
    }
    if (icloudStubs.length && !failures.length) {
      throw new Error(`检测到 macOS iCloud 未下载占位文件（如 ${icloudStubs[0]}），请先在访达中右键「立即下载」到本地后再拖入`);
    }
    if (legacyXlsNames.length && !failures.length) {
      throw new Error(`「${legacyXlsNames[0]}」为旧版 .xls 格式，请用 Excel / WPS 另存为 .xlsx 后再导入`);
    }
    if (failures.length) {
      return { aborted: false, importedTable, recognized: 0, rehydrated: 0, skippedCompleted: 0, added: 0, failures };
    }
    throw new Error("没有找到音频文件（支持 mp3/wav）");
  }

  return { aborted, importedTable, recognized, rehydrated, skippedCompleted, added, failures };
}
