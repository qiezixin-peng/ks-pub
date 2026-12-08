// sitemap.ts — 快手音乐开放平台一切选择器、路由、接口路径与文案锚点的唯一收敛点。
// 平台改版时优先只改这里；其余模块不硬编码平台选择器。

import type { ProbeResult } from "../lib/types";

/** 平台页 URL 特征 → 页面类型（按序匹配，先命中先返回）。 */
export const URL_RULES: ReadonlyArray<{
  page: ProbeResult["page"];
  by: string;
}> = [
  { page: "composition-upload", by: "/work/composition/upload" },
  { page: "composition-list", by: "/work/composition/list" },
  { page: "composition-edit", by: "/work/composition/edit" },
  { page: "composition-detail", by: "/work/composition/detail" },
  { page: "composition-complement", by: "/work/composition/complement" },
  { page: "home", by: "/home" },
];

export const UPLOAD_HASH = "#/work/composition/upload";
export const LIST_HASH = "#/work/composition/list";

/** 插件自身的 DOM 挂载标识（与平台 DOM 隔离）。 */
export const PANEL_ROOT_ID = "ks-pub-panel";
export const HANDLE_ID = "ks-pub-handle";

/* ───────── 词曲上传页 DOM 选择器（来自 composition.1c402613.js 实探） ───────── */

export const SEL_FORM = ".composition-item-wrap .el-form";
export const SEL_FORM_ITEM = ".el-form-item";
export const SEL_FORM_ITEM_LABEL = ".el-form-item__label";
export const SEL_RADIO = "label.el-radio";
export const SEL_TEXT_INPUT = "input.el-input__inner";
export const SEL_UPLOAD_INPUT = 'input.el-upload__input[type="file"]';
export const SEL_FOOTER_BUTTON = ".form-footer .submit-btn button, .form-footer button";

/** 播放器截图组件（ImageUploader / ks-el-upload）状态锚点。 */
export const SEL_IMG_ROOT = ".file-upload";
export const CLASS_IMG_IDLE = "show-add-icon";
export const SEL_IMG_PREVIEW = ".file-upload-preview img";
export const SEL_IMG_PROGRESS = ".file-upload-preview .progress";

/** 音频分片上传组件（AudioUploader / ks-el-upload）状态锚点。 */
export const SEL_AUDIO_ITEM = ".audio-uploaditem";
export const SEL_AUDIO_PLAYER = ".audio-uploaditem audio";
export const SEL_AUDIO_PROGRESS = ".audio-uploaditem .progress";
export const CLASS_UPLOAD_FULL = "no-more";

/** 歌词文件上传组件（FileUploader / ks-el-upload）状态锚点。 */
export const SEL_LYRIC_PREVIEW = ".file-upload-preview";
export const SEL_LYRIC_NAME = ".file-upload-preview-name";
export const CLASS_LYRIC_ERROR = "error";
export const SEL_LYRIC_PROGRESS = ".file-upload-preview-name-progress";
export const SEL_LYRIC_OK_ICON = ".el-icon-document";
export const SEL_LYRIC_ERR_ICON = ".el-icon-error";

/* ───────── 表单字段标签与提交按钮文案 ───────── */

export const LBL_UPLOAD_TYPE = "选择上传类型";
export const LBL_MUSIC_NAME = "歌曲名称";
export const LBL_ACTOR = "歌手名";
export const LBL_LYRICIST = "词作者";
export const LBL_COMPOSER = "曲作者";
export const LBL_AUDIOVISUAL_OWNER = "录音录像创作者";
export const LBL_SCREENSHOT = "播放器截图";
export const LBL_AUDIO = "音频";
export const LBL_SHEET_MUSIC = "曲谱";
export const LBL_LYRIC = "歌词文件";
export const LBL_RIGHTS = "权利证明";

export const TXT_CONTINUE_UPLOAD = "继续上传";
export const TXT_SAVE_TO_LIST = "保存至作品列表";

/* ───────── 平台接口路径（来自模块 60fe 实探） ───────── */

export const API_AUTH_PREFIX = "/rest/kd/music/business/authorization/";
export const API_SUBMIT = "/rest/kd/music/business/authorization/composition/uploadMusicComposition";
export const API_UPLOAD_IMAGE = "/rest/kd/music/business/authorization/upload/image";
export const API_UPLOAD_LYRIC = "/rest/kd/music/business/authorization/upload/lyric";
export const API_AUDIO_FILE_KEY = "/rest/kd/music/business/authorization/upload/fileKey";
export const API_AUDIO_PART = "/rest/kd/music/business/authorization/upload/partFile";
export const API_AUDIO_FINISH = "/rest/kd/music/business/authorization/upload/partUploadFinish";
export const API_AUDIO_CHECK = "/rest/kd/music/business/authorization/upload/audio/check";

/* ───────── 页面世界与插件世界通信事件 & 诊断键 ───────── */

export const SUBMISSION_EVENT = "ks-pub-submission-ok";
export const SUBMISSION_ERROR_EVENT = "ks-pub-submission-error";
export const UPLOAD_EVENT = "ks-pub-upload-event";
export const XHR_TRACE_EVENT = "ks-pub-xhr-trace";
export const DIAG_SYNC_EVENT = "ks-pub-diag-sync";
export const DIAG_STORAGE_KEY = "ks-pub-diag-v1";

/* ───────── 提示/报错/查重选择器与正则 ───────── */

export const SEL_TOAST = ".el-message";
export const SEL_TOAST_SUCCESS = ".el-message--success";
export const SEL_TOAST_ERROR = ".el-message--error, .el-message--warning";
export const SEL_FORM_ERROR = ".el-form-item__error";
export const SEL_MODAL_WRAPPER = ".el-message-box__wrapper";
export const SEL_MODAL_BOX = ".el-message-box";
export const SEL_MODAL_MESSAGE = ".el-message-box__message";
export const SEL_MODAL_CONFIRM_BTN = ".el-message-box__btns button.el-button--primary, .el-message-box__btns button";
export const TXT_MODAL_CONFIRM = "确定";

export const RE_SUBMIT_SUCCESS = /^操作成功$/;
export const RE_DUPLICATE_COMPOSITION =
  /(?:您)?已上传过(?:该|此)?(?:词曲|歌曲|作品)|修改原作品信息后重新提交|(?:该|此)?(?:词曲|歌曲|作品)已存在|请勿重复(?:上传|提交)|重复上传/;

export const RE_LOGIN_URL = /(?:^|\/)(?:login|passport)(?:\/|$|\?)/i;
export const RE_LOGIN_HINT = /请先登录|登录已?过期|未登录|需要重新登录|会话(?:已)?失效|session\s*expired/i;
export const RE_CAPTCHA_HINT = /安全验证|滑块|请完成验证|图形验证|验证码|人机验证|行为验证|异常访问|captcha/i;
export const RE_RATE_LIMIT =
  /操作(?:过于)?频繁|请求(?:过于)?频繁|触发限流|请稍后再试|系统繁忙|今日(?:上传|提交)?已达上限|次数上限|too\s*many\s*requests|rate\s*limit/i;
export const RE_NETWORK_ERROR =
  /网络(?:错误|异常|超时|断开)|network\s*error|failed\s*to\s*fetch|timeout|timed?\s*out|请求超时|连接失败/i;

/** 播放器截图最小尺寸要求（正方形 >= 640×640）。 */
export const MIN_SCREENSHOT_SIZE = 640;
