import { test } from "node:test";
import assert from "node:assert/strict";

import {
  API_AUDIO_CHECK,
  API_AUDIO_FILE_KEY,
  API_AUDIO_FINISH,
  API_AUDIO_PART,
  API_SUBMIT,
  API_UPLOAD_IMAGE,
  API_UPLOAD_LYRIC,
  RE_CAPTCHA_HINT,
  RE_DUPLICATE_COMPOSITION,
  RE_LOGIN_HINT,
  RE_LOGIN_URL,
  RE_NETWORK_ERROR,
  RE_RATE_LIMIT,
  URL_RULES,
} from "../src/content/sitemap.ts";

function classify(url: string): string {
  const r = URL_RULES.find((x) => url.includes(x.by));
  return r ? r.page : "unknown";
}

test("快手页面路由识别稳定", () => {
  assert.equal(classify("https://musicbiz.kuaishou.com/#/work/composition/upload"), "composition-upload");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/work/composition/list"), "composition-list");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/work/composition/edit/123"), "composition-edit");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/work/composition/detail/123"), "composition-detail");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/work/composition/complement/123"), "composition-complement");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/home"), "home");
  assert.equal(classify("https://musicbiz.kuaishou.com/#/login"), "unknown");
});

test("快手上传与提交 API 路径保持收敛", () => {
  assert.equal(API_SUBMIT, "/rest/kd/music/business/authorization/composition/uploadMusicComposition");
  assert.equal(API_UPLOAD_IMAGE, "/rest/kd/music/business/authorization/upload/image");
  assert.equal(API_UPLOAD_LYRIC, "/rest/kd/music/business/authorization/upload/lyric");
  assert.equal(API_AUDIO_FILE_KEY, "/rest/kd/music/business/authorization/upload/fileKey");
  assert.equal(API_AUDIO_PART, "/rest/kd/music/business/authorization/upload/partFile");
  assert.equal(API_AUDIO_FINISH, "/rest/kd/music/business/authorization/upload/partUploadFinish");
  assert.equal(API_AUDIO_CHECK, "/rest/kd/music/business/authorization/upload/audio/check");
});

test("重复作品正则精准匹配快手报错弹窗并排除普通错误", () => {
  assert.equal(RE_DUPLICATE_COMPOSITION.test("您已上传过此作品请于修改原作品信息后重新提交即可"), true);
  assert.equal(RE_DUPLICATE_COMPOSITION.test("该歌曲已存在，请勿重复上传"), true);
  assert.equal(RE_DUPLICATE_COMPOSITION.test("已上传过该词曲"), true);
  assert.equal(RE_DUPLICATE_COMPOSITION.test("网络异常，请稍后重试"), false);
  assert.equal(RE_DUPLICATE_COMPOSITION.test("音频检测不通过：码率过低"), false);
  assert.equal(RE_DUPLICATE_COMPOSITION.test("请前往认证"), false);
});

test("登录失效、验证码、平台限流与网络异常正则准确分类且不误报", () => {
  assert.equal(RE_LOGIN_URL.test("/login?next=upload"), true);
  assert.equal(RE_LOGIN_URL.test("/work/composition/upload"), false);
  assert.equal(RE_LOGIN_HINT.test("登录已过期，请先登录"), true);
  assert.equal(RE_LOGIN_HINT.test("安全退出"), false);

  assert.equal(RE_CAPTCHA_HINT.test("请完成滑块安全验证"), true);
  assert.equal(RE_CAPTCHA_HINT.test("常规上传成功"), false);

  assert.equal(RE_RATE_LIMIT.test("操作过于频繁，请稍后再试"), true);
  assert.equal(RE_RATE_LIMIT.test("音频检测不通过：码率过低"), false);

  assert.equal(RE_NETWORK_ERROR.test("网络异常，连接失败"), true);
  assert.equal(RE_NETWORK_ERROR.test("request timeout"), true);
});
