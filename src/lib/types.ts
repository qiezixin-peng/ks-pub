// 公共类型：页面探针结果 / 面板状态 / 快手词曲上传作业。

export type UploadType = "词曲作品" | "词作品" | "曲作品";

/** 页面体检：当前页是不是认识的快手音乐开放平台页，以及命中的页面类型。 */
export interface ProbeResult {
  page:
    | "composition-upload"
    | "composition-list"
    | "composition-edit"
    | "composition-detail"
    | "composition-complement"
    | "home"
    | "unknown";
  title: string;
  matchedBy: string;
}

/** 侧栏面板显隐状态（持久化，跨标签一致）。 */
export const PANEL_VISIBLE_KEY = "ks-pub-panel-visible";

/** 一次词曲上传作业（对应快手 `#/work/composition/upload` 表单）。 */
export interface CompositionJob {
  /** 上传类型：词曲作品 / 词作品 / 曲作品（默认 词曲作品）。 */
  uploadType: UploadType;
  /** 歌曲名称（<=30 字，通常取音频文件名去扩展名）。 */
  musicName: string;
  /** 歌手名（<=30 字）。 */
  actor: string;
  /** 词作者（<=30 字，非「曲作品」时必填）。 */
  lyricist: string;
  /** 曲作者（<=30 字，非「词作品」时必填）。 */
  composer: string;
  /** 录音录像创作者（<=30 字，来自表格；空白/缺失则跳过不填）。 */
  audiovisualOwner: string;
  /** 播放器截图文件名（正方形 >=640×640，<=10MB，不选封面图）。 */
  screenshotFile: string;
  /** 在队列项 files 中的下标。 */
  screenshotFileIndex: number;
  /** 音频文件名（mp3/wav，<=100MB）。 */
  audioFile: string;
  /** 在队列项 files 中的下标。 */
  audioFileIndex: number;
  /** 歌词文件名（txt/lrc/krc，<=500KB）。 */
  lyricFile: string;
  /** 在队列项 files 中的下标。 */
  lyricFileIndex: number;
  /** 歌词文本字符数（用于队列预览）。 */
  lyricCharCount: number;
  /** 从歌词文本解析出的原始词作者（供补导/替换表格时无损回退）。 */
  txtLyricist?: string;
  /** 从歌词文本解析出的原始曲作者（供补导/替换表格时无损回退）。 */
  txtComposer?: string;
  /** 词曲作者来源摘要（表格 / 歌词 / 默认/）。 */
  creditSource?: string;
  /** 本次导表后是否成功匹配到表格记录（未导表为 undefined）。 */
  tableMatched?: boolean;
}

export type PublishQueueStatus = "pending" | "running" | "review" | "failed" | "submitted" | "skipped";

/** 一个队列项对应一首待上传的词曲作品。 */
export interface PublishQueueItem {
  id: string;
  dirName: string;
  files: File[];
  job: CompositionJob;
  status: PublishQueueStatus;
}

/** 单首填写的阶段，用于 UI 进度回显与卡点定位。 */
export type PublishStep = "idle" | "fields" | "screenshot" | "audio" | "lyric" | "review" | "done";

/** 一次驱动的执行日志行。 */
export interface LogLine {
  step: string;
  ok: boolean;
  msg: string;
  ts: number;
}
