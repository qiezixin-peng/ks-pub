import { test } from "node:test";
import assert from "node:assert/strict";
import { collapseCjkSpaces, mergeJobWithOcr, needsScreenshotOcr, parseScreenshotOcrText } from "../src/lib/ocr-parse.ts";
import type { CompositionJob } from "../src/lib/types.ts";

test("collapseCjkSpaces 消除汉字间 OCR 空格并保留英文空格与 .wav", () => {
  assert.equal(collapseCjkSpaces("作 曲 ： 周 杰 伦"), "作曲：周杰伦");
  assert.equal(collapseCjkSpaces("Tell Me Something About You"), "Tell Me Something About You");
  assert.equal(collapseCjkSpaces("晚 安 .wav"), "晚安.wav");
});

test("parseScreenshotOcrText 能从标准暗色播放器卡片提取歌名、歌手与词曲作者", () => {
  const parsed = parseScreenshotOcrText(
    "作 曲 : 小 阿 龙\n作 词 : 江 沉 / 小 阿 龙\n制作人 : 张三\n",
    "放 空 VIP\n灵 感 菇 已关注 >\n",
  );
  assert.deepEqual(parsed, {
    musicName: "放空",
    actor: "灵感菇",
    lyricist: "江沉/小阿龙",
    composer: "小阿龙",
  });
});

test("parseScreenshotOcrText 保留英文与带 .wav 标题并清洗多余角标", () => {
  const english = parseScreenshotOcrText(
    "作词: Jane Doe\n",
    "Tell Me Something About You SVIP\n齐 天 大 婶 关注 x\n",
  );
  assert.deepEqual(english, {
    musicName: "Tell Me Something About You",
    actor: "齐天大婶",
    lyricist: "Jane Doe",
    composer: "",
  });

  const blankCredits = parseScreenshotOcrText("", "晚安.wav VIP\nTsering Lasso 关注\n");
  assert.deepEqual(blankCredits, {
    musicName: "晚安.wav",
    actor: "Tsering Lasso",
    lyricist: "",
    composer: "",
  });
});

test("mergeJobWithOcr 方案 A 优先保留文件夹与歌词原文，仅补缺与替换占位歌名", () => {
  const baseJob: CompositionJob = {
    uploadType: "词曲作品",
    musicName: "1",
    actor: "",
    lyricist: "乐酉",
    composer: "",
    audiovisualOwner: "",
    screenshotFile: "1.png",
    screenshotFileIndex: 1,
    audioFile: "1.wav",
    audioFileIndex: 0,
    lyricFile: "1.txt",
    lyricFileIndex: 2,
    lyricCharCount: 100,
  };
  const merged = mergeJobWithOcr(baseJob, {
    musicName: "夜空",
    actor: "半块冰糖",
    lyricist: "乐本",
    composer: "听见极光/L",
  });
  assert.deepEqual(merged, {
    ...baseJob,
    musicName: "夜空",
    actor: "半块冰糖",
    lyricist: "乐酉",
    composer: "听见极光/L",
    ocrDone: true,
  });

  const nonPlaceholder = mergeJobWithOcr(
    { ...baseJob, musicName: "放空" },
    { musicName: "放 空 识别", actor: "灵感菇", lyricist: "A", composer: "B" },
  );
  assert.equal(nonPlaceholder.musicName, "放空");
});

test("needsScreenshotOcr 仅在歌名为占位符或歌手/必填词曲缺失时返回 true", () => {
  const full: CompositionJob = {
    uploadType: "词曲作品",
    musicName: "放空",
    actor: "灵感菇",
    lyricist: "江沉",
    composer: "小阿龙",
    audiovisualOwner: "",
    screenshotFile: "1.png",
    screenshotFileIndex: 1,
    audioFile: "1.wav",
    audioFileIndex: 0,
    lyricFile: "1.txt",
    lyricFileIndex: 2,
    lyricCharCount: 50,
  };
  assert.equal(needsScreenshotOcr(full), false);
  assert.equal(needsScreenshotOcr({ ...full, musicName: "1" }), true);
  assert.equal(needsScreenshotOcr({ ...full, actor: "" }), true);
  assert.equal(needsScreenshotOcr({ ...full, lyricist: " " }), true);
  assert.equal(needsScreenshotOcr({ ...full, composer: "" }), true);
  assert.equal(needsScreenshotOcr({ ...full, uploadType: "曲作品", lyricist: "" }), false);
  assert.equal(needsScreenshotOcr({ ...full, uploadType: "词作品", composer: "" }), false);
});
