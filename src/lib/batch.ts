import type { CreditTableIndex } from "./credit-table.ts";
import {
  AUDIO_EXT, IMG_EXT, LYRIC_EXT,
  MAX_AUDIO_BYTES, MAX_FIELD_LEN, MAX_IMAGE_BYTES, MAX_LYRIC_BYTES,
  applyCreditTableToJob,
} from "./parseJob.ts";
import type { CompositionJob, PublishQueueItem } from "./types.ts";

export class DuplicateCompositionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DuplicateCompositionError";
  }
}

export class MissingLocalFilesError extends Error {
  constructor(message = "刷新后仅缓存最近待传作品，请重新拖入原物料文件夹从当前进度继续（已提交的会自动跳过）") {
    super(message);
    this.name = "MissingLocalFilesError";
  }
}

export type BatchPhase = "ready" | "navigating" | "filling" | "review" | "submitting" | "waiting" | "done";

export interface Batch {
  /** 1 = 快手词曲流式批量导入。 */
  formatVersion?: number;
  items: PublishQueueItem[];
  index: number;
  phase: BatchPhase;
  paused: boolean;
  autoSubmit: boolean;
  finishToList: boolean;
  message: string;
  scanComplete?: boolean;
  /** 未导表拖入物料时的门控状态：须补导表格或用户点击确认后才开传。 */
  awaitingTableConfirm?: boolean;
}

export const CURRENT_BATCH_FORMAT_VERSION = 1;

export function batchCompletionMessage(batch: Batch): string {
  const submitted = batch.items.filter(item => item.status === "submitted").length;
  const skipped = batch.items.filter(item => item.status === "skipped").length;
  return `队列完成：已提交 ${submitted} 首，重复跳过 ${skipped} 首`;
}

/** 运行中且未暂停的队列允许继续流式追加下一批文件夹。 */
export function canAppendImport(batch: Batch | null | undefined): boolean {
  return !!batch && batch.phase !== "done" && !batch.paused;
}

/** 后续项目持久化后释放处于等待扫描状态的执行器。 */
export function releaseWaitingBatch(batch: Batch): boolean {
  if (batch.phase !== "waiting" || batch.index >= batch.items.length) return false;
  batch.phase = "navigating";
  batch.message = `已发现后续作品，准备第 ${batch.index + 1}/${batch.items.length} 首`;
  return !batch.paused;
}

export function requireCurrentFormat(batch: Batch): void {
  if (batch.formatVersion !== CURRENT_BATCH_FORMAT_VERSION) {
    throw new Error("此队列版本不受支持，请先「清除本地队列」后重新拖入物料文件夹");
  }
}

export interface SubmitOpts {
  automatic: boolean;
  useSaveToList: boolean;
  musicName: string;
}

export interface BatchDriver {
  save: (batch: Batch) => Promise<void>;
  freshPage: () => Promise<void>;
  navigate: () => void | Promise<void>;
  fill: (item: PublishQueueItem) => Promise<{ needsManual?: string } | void>;
  submit: (opts: SubmitOpts) => Promise<void>;
}

/** 当前项缺少本地文件缓存且队列未结束时，允许用户直接重拖原目录原地续传。 */
export function canRehydrateBatch(
  batch: Batch | null | undefined,
  currentNeedsFiles: boolean,
): boolean {
  return Boolean(batch && batch.phase !== "done" && currentNeedsFiles);
}

export interface RehydrateResult {
  rehydrated: number;
  skippedCompleted: number;
  added: number;
}

/** 按稳定条目 ID 原地回填待上传文件句柄，已提交或已跳过的作品保持完成态跳过。 */
export function rehydrateItemsIntoBatch(
  batch: Batch,
  incomingItems: PublishQueueItem[],
): RehydrateResult {
  const byId = new Map<string, PublishQueueItem>();
  for (const item of batch.items) byId.set(item.id, item);

  let rehydrated = 0;
  let skippedCompleted = 0;
  let added = 0;
  for (const incoming of incomingItems) {
    const existing = byId.get(incoming.id);
    if (!existing) {
      batch.items.push(incoming);
      byId.set(incoming.id, incoming);
      added++;
      continue;
    }
    if (existing.status === "submitted" || existing.status === "skipped") {
      skippedCompleted++;
      continue;
    }
    if (existing.files.length === 0 && incoming.files.length > 0) {
      existing.files = incoming.files;
      existing.job = incoming.job;
      if (existing.status === "failed") existing.status = "pending";
      rehydrated++;
    }
  }
  if (batch.index < batch.items.length) {
    const current = batch.items[batch.index];
    if (current && current.files.length > 0 && current.status !== "submitted" && current.status !== "skipped") {
      if (batch.phase === "waiting" || (batch.paused && batch.phase === "ready")) {
        batch.phase = "ready";
      }
    }
  }
  return { rehydrated, skippedCompleted, added };
}

/** 仅允许操作者显式核实未提交后重填当前首，避免不确定结果被自动重试。 */
export function prepareCurrentRetry(batch: Batch): void {
  if (!batch.paused || !["filling", "review", "submitting"].includes(batch.phase)) {
    throw new Error("请先暂停当前任务再重新填写");
  }
  const item = batch.items[batch.index];
  if (!item || item.status === "submitted") throw new Error("已提交的作品不能重新填写");
  item.status = "pending";
  batch.phase = "ready";
  batch.message = "已确认当前首尚未提交，准备重新填写";
}

/** 用新表格（或清空表格）重算队列中全部未提交/未跳过曲目的词曲署名，返回发生变化的条目数。 */
export function applyCreditTableToBatch(
  batch: Batch,
  creditTable: CreditTableIndex | null | undefined,
): number {
  let updated = 0;
  for (const item of batch.items) {
    if (item.status === "submitted" || item.status === "skipped") continue;
    if (applyCreditTableToJob(item.job, creditTable)) updated++;
  }
  return updated;
}

/** 人工决定放弃并跳过当前待处理作品，继续处理队列下一首。 */
export function prepareCurrentSkip(batch: Batch): void {
  if (!batch.paused || !["filling", "review", "submitting"].includes(batch.phase)) {
    throw new Error("请先暂停当前任务再跳过");
  }
  const item = batch.items[batch.index];
  if (!item || item.status === "submitted") throw new Error("已提交的作品不能跳过");
  item.status = "skipped";
  batch.index++;
  batch.paused = false;
  batch.phase =
    batch.index === batch.items.length
      ? batch.scanComplete === false
        ? "waiting"
        : "done"
      : "ready";
  batch.message =
    batch.phase === "done"
      ? batchCompletionMessage(batch)
      : batch.phase === "waiting"
        ? "已跳过当前作品，等待后续项目扫描…"
        : `已跳过当前作品，准备第 ${batch.index + 1}/${batch.items.length} 首`;
}

/** 单页拥有单一执行器；离开页面或点击提交前必须先持久化状态。 */
export async function runBatch(batch: Batch, driver: BatchDriver, signal: AbortSignal): Promise<void> {
  const save = () => driver.save(batch);
  const check = () => signal.throwIfAborted();
  try {
    check();
    if (batch.paused || batch.phase === "done" || batch.phase === "waiting") return;
    const item = batch.items[batch.index];
    if (!item) throw new Error("队列当前位置无效");

    if (batch.phase === "ready") {
      batch.phase = "navigating";
      batch.message = `准备第 ${batch.index + 1}/${batch.items.length} 首`;
      await save();
      check();
      await driver.navigate();
      return;
    }

    if (batch.phase === "navigating") {
      await driver.freshPage();
      check();
      batch.phase = "filling";
      item.status = "running";
      batch.message = `填写第 ${batch.index + 1}/${batch.items.length} 首：${item.job.musicName}`;
      await save();
      check();
      const fillRes = await driver.fill(item);
      check();
      batch.phase = "review";
      item.status = "review";
      if (fillRes && fillRes.needsManual) {
        batch.paused = true;
        batch.message = `需人工处理「${item.job.musicName}」（${fillRes.needsManual}）：请在左侧网页修改补全后手动提交，再点「已在平台核实提交成功，继续」或「跳过当前首」`;
        await save();
        return;
      }
      batch.message = batch.autoSubmit
        ? "填写与上传完成，准备提交"
        : "填写与上传完成，等待你在网页点击提交，成功后自动继续";
      await save();
    } else if (batch.phase === "filling" || batch.phase === "submitting") {
      throw new Error("上次操作被刷新或关闭中断，请先核对平台结果；不会自动重复上传或提交");
    }

    check();
    if (batch.phase === "review") {
      if (batch.autoSubmit) {
        batch.phase = "submitting";
        await save();
      }
      check();
      const useSaveToList =
        batch.finishToList && batch.scanComplete !== false && batch.index === batch.items.length - 1;
      await driver.submit({
        automatic: batch.autoSubmit,
        useSaveToList,
        musicName: item.job.musicName,
      });
      item.status = "submitted";
      batch.index++;
      const atEnd = batch.index === batch.items.length;
      const pausedNow = signal.aborted || batch.paused;
      batch.phase = atEnd
        ? (batch.scanComplete === false ? "waiting" : "done")
        : (pausedNow ? "ready" : "navigating");
      if (signal.aborted) batch.paused = true;
      batch.message = batch.phase === "done"
        ? batchCompletionMessage(batch)
        : batch.phase === "waiting"
          ? "已完成当前已识别作品，等待后续项目扫描…"
          : `已提交 ${batch.index}/${batch.items.length} 首`;
      await save();
      if (batch.phase === "navigating" && !pausedNow) {
        check();
        await driver.navigate();
      }
    }
  } catch (error) {
    if (error instanceof DuplicateCompositionError &&
      ["filling", "review", "submitting"].includes(batch.phase) && !signal.aborted) {
      batch.items[batch.index]!.status = "skipped";
      batch.index++;
      const atEnd = batch.index === batch.items.length;
      batch.phase = atEnd
        ? (batch.scanComplete === false ? "waiting" : "done")
        : "navigating";
      batch.message = batch.phase === "done"
        ? batchCompletionMessage(batch)
        : batch.phase === "waiting"
          ? "已处理当前已识别作品，等待后续项目扫描…"
          : `作品已存在，已跳过，准备第 ${batch.index + 1}/${batch.items.length} 首`;
      await save();
      if (batch.phase === "navigating" && !signal.aborted && !batch.paused) await driver.navigate();
      return;
    }

    batch.paused = true;
    batch.message = signal.aborted
      ? signal.reason instanceof Error ? signal.reason.message : "已暂停；当前页面及进度保留"
      : (error as Error).message;
    if (error instanceof MissingLocalFilesError && batch.phase === "filling") {
      batch.phase = "ready";
      const item = batch.items[batch.index];
      if (item && item.status === "running") item.status = "pending";
    } else if (batch.phase === "filling") {
      const item = batch.items[batch.index];
      if (item) item.status = "failed";
    }
    await save();
  }
}

/** 检查「表格 → 歌词 → /」解析后，是否仍存在空白或超 30 字的平台拦截项。 */
export function findManualInterventionIssues(job: CompositionJob, _lyricFile?: File): string[] {
  const issues: string[] = [];
  const checkText = (label: string, val: string) => {
    const t = val.trim();
    if (!t) issues.push(`缺少${label}`);
    else if (t.length > MAX_FIELD_LEN) {
      issues.push(`${label}超过${MAX_FIELD_LEN}字（当前${t.length}字，需精简${t.length - MAX_FIELD_LEN}字）`);
    }
  };

  checkText("歌曲名称", job.musicName);
  checkText("歌手名", job.actor);
  if (job.uploadType !== "曲作品") checkText("词作者", job.lyricist);
  if (job.uploadType !== "词作品") checkText("曲作者", job.composer);
  const ao = job.audiovisualOwner.trim();
  if (ao.length > MAX_FIELD_LEN) {
    issues.push(`录音录像创作者超过${MAX_FIELD_LEN}字（当前${ao.length}字，需精简${ao.length - MAX_FIELD_LEN}字）`);
  }
  return issues;
}

export function validateBatch(items: PublishQueueItem[]): void {
  if (!items.length) throw new Error("没有找到可上传的音频文件（仅支持 mp3/wav）");
  for (const item of items) {
    const job = item.job;
    const problems: string[] = [];

    const screenshot = job.screenshotFileIndex >= 0 ? item.files[job.screenshotFileIndex] : undefined;
    if (!screenshot || !job.screenshotFile) {
      problems.push("播放器截图（不可使用封面图）");
    } else if (!IMG_EXT.test(screenshot.name)) {
      problems.push("播放器截图格式需为 jpg/jpeg/png");
    } else if (screenshot.size <= 0) {
      problems.push("播放器截图文件为空");
    } else if (screenshot.size > MAX_IMAGE_BYTES) {
      problems.push("播放器截图超过10MB");
    }

    const audio = job.audioFileIndex >= 0 ? item.files[job.audioFileIndex] : undefined;
    if (!audio || !job.audioFile) {
      problems.push("音频文件");
    } else if (!AUDIO_EXT.test(audio.name)) {
      problems.push("音频格式需为 mp3/wav");
    } else if (audio.size <= 0) {
      problems.push("音频文件为空");
    } else if (audio.size > MAX_AUDIO_BYTES) {
      problems.push("音频超过100MB");
    }

    const lyric = job.lyricFileIndex >= 0 ? item.files[job.lyricFileIndex] : undefined;
    if (lyric && job.lyricFile) {
      if (!LYRIC_EXT.test(lyric.name)) problems.push("歌词格式需为 txt/lrc/krc");
      else if (lyric.size > MAX_LYRIC_BYTES) problems.push("歌词文件超过500KB");
    }

    if (problems.length) {
      throw new Error(`${job.musicName || item.dirName} 校验未通过：${problems.join("、")}`);
    }
  }
}
