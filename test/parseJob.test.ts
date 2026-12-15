import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  applyCreditTableToJob,
  applyRelativePaths,
  decodeTextBytes,
  extractSingerFromDir,
  findICloudMaterialStubs,
  parseBatchJobs,
  parseCredits,
  partitionBatchProjects,
  pickLyricFile,
  pickPlayerScreenshot,
  resolveSongAndActor,
  stemName,
} from "../src/lib/parseJob.ts";
import { normalizeMatchKey, type CreditTableIndex } from "../src/lib/credit-table.ts";
import { findManualInterventionIssues, validateBatch } from "../src/lib/batch.ts";

function f(name: string, content = "x"): File {
  return new File([content], name, { type: "application/octet-stream" });
}

function fp(path: string, content = "x"): File {
  const file = f(path.split("/").at(-1) ?? path, content) as File & { webkitRelativePath: string };
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
}

const sampleLyrics = `词 Lyrics：搞什么音乐\\山踏嵽
曲 Composed：搞什么音乐\\Leicha
OP：丁登音乐
出品人 Publisher：苏彬
编曲 Arranger：搞什么音乐\\Leicha
【未经著作权人许可不得翻唱翻录或使用】

推窗轻嗅晨风凉 檐下新燕啄泥忙
一抹春妆赴春光`;

test("parseCredits 保留完整署名并忽略编曲与时间戳", () => {
  const withBomAndLrc = `\uFEFF[00:00.00]词 Lyrics：搞什么音乐\\山踏嵽\n[00:01.00]曲 Composed：搞什么音乐\\Leicha\n[00:02.00]编曲 Arranger：不该匹配`;
  const credits = parseCredits(withBomAndLrc);
  assert.equal(credits.lyricist, "搞什么音乐\\山踏嵽");
  assert.equal(credits.composer, "搞什么音乐\\Leicha");

  const alt = parseCredits("作词：张三\n作曲：李四\n编曲：王五");
  assert.equal(alt.lyricist, "张三");
  assert.equal(alt.composer, "李四");
});

test("stemName 正确剥离倍速和版本后缀", () => {
  assert.equal(stemName("一抹春妆赴春光（0.8x）.wav"), "一抹春妆赴春光");
  assert.equal(stemName("一抹春妆赴春光（1.2x）.png"), "一抹春妆赴春光");
  assert.equal(stemName("一抹春妆赴春光.wav"), "一抹春妆赴春光");
  assert.equal(stemName("夜曲（加速版）.mp3"), "夜曲");
  assert.equal(stemName("Song (Remix).wav"), "Song (Remix)");
});

test("extractSingerFromDir 支持 歌手-歌名、连字符歌名 与 歌名-歌手", () => {
  assert.equal(extractSingerFromDir("姜南溪-一抹春妆赴春光", "一抹春妆赴春光"), "姜南溪");
  assert.equal(extractSingerFromDir("姜南溪-一抹春妆赴春光（0.8x）", "一抹春妆赴春光（0.8x）"), "姜南溪");
  assert.equal(extractSingerFromDir("姜南溪-夜-未央", "夜-未央"), "姜南溪");
  assert.equal(extractSingerFromDir("夜曲-周杰伦", "夜曲"), "周杰伦");
});

test("pickPlayerScreenshot 严格忽略封面图并精准匹配歌名截图", () => {
  const cover = f("封面.jpg", "cover");
  const coverUpper = f("Cover (1).png", "cover2");
  const shot = f("一抹春妆赴春光（0.8x）.png", "png");
  assert.equal(pickPlayerScreenshot([cover, coverUpper, shot], "一抹春妆赴春光（0.8x）", true)?.name, "一抹春妆赴春光（0.8x）.png");
  assert.equal(pickPlayerScreenshot([cover, coverUpper], "一抹春妆赴春光", true), undefined);
});

test("parseBatchJobs 解析快手三版本目录：排序、忽略封面、留空录音录像创作者", () => {
  const dirs = [
    "【快手】物料/姜南溪-一抹春妆赴春光（1.2x）",
    "【快手】物料/姜南溪-一抹春妆赴春光",
    "【快手】物料/姜南溪-一抹春妆赴春光（0.8x）",
  ];
  const files: File[] = [
    fp("【快手】物料/__MACOSX/._temp.wav", "junk"),
    fp("【快手】物料/姜南溪-一抹春妆赴春光/.DS_Store", "junk"),
  ];
  const textByRelPath: Record<string, string> = {};

  for (const dir of dirs) {
    const folder = dir.split("/").at(-1)!;
    const song = folder.replace(/^姜南溪-/, "");
    const wav = fp(`${dir}/${song}.wav`, "wav-bytes");
    const png = fp(`${dir}/${song}.png`, "png-bytes");
    const txt = fp(`${dir}/${song}.txt`, sampleLyrics);
    const cover = fp(`${dir}/封面.jpg`, "cover-bytes");
    files.push(wav, png, txt, cover);
    textByRelPath[`${dir}/${song}.txt`] = sampleLyrics;
  }

  const projects = partitionBatchProjects(files);
  assert.equal(projects.length, 3);

  const items = parseBatchJobs({ files, textByRelPath, uploadType: "词曲作品" });
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => item.job.musicName),
    ["一抹春妆赴春光", "一抹春妆赴春光（0.8x）", "一抹春妆赴春光（1.2x）"],
  );

  for (const item of items) {
    assert.equal(item.job.uploadType, "词曲作品");
    assert.equal(item.job.actor, "姜南溪");
    assert.equal(item.job.lyricist, "搞什么音乐\\山踏嵽");
    assert.equal(item.job.composer, "搞什么音乐\\Leicha");
    assert.equal(item.job.audiovisualOwner, "");
    assert.equal(item.job.screenshotFile, `${item.job.musicName}.png`);
    assert.equal(item.job.audioFile, `${item.job.musicName}.wav`);
    assert.equal(item.job.lyricFile, `${item.job.musicName}.txt`);
    assert.equal(item.files.length, 3);
    assert.ok(!item.files.some((file) => file.name === "封面.jpg"));
  }
  validateBatch(items);
});

test("decodeTextBytes 兼容 UTF-8 与 GB18030 歌词文件", () => {
  const utf8 = new TextEncoder().encode("词：测试\n曲：作曲人");
  assert.equal(decodeTextBytes(utf8.buffer), "词：测试\n曲：作曲人");

  // GB18030 编码的 "词：测试"
  const gbk = new Uint8Array([0xb4, 0xca, 0xa3, 0xba, 0xb2, 0xe2, 0xca, 0xd4]);
  assert.equal(decodeTextBytes(gbk.buffer), "词：测试");
});

test("缺少非封面截图、超过30字、不支持的音频格式会明确报错", () => {
  const onlyCover = [
    fp("目录/姜南溪-歌A/歌A.wav", "wav"),
    fp("目录/姜南溪-歌A/封面.jpg", "cover"),
    fp("目录/姜南溪-歌A/歌A.txt", sampleLyrics),
  ];
  const parsedNoShot = parseBatchJobs({
    files: onlyCover,
    textByRelPath: { "目录/姜南溪-歌A/歌A.txt": sampleLyrics },
  });
  assert.throws(() => validateBatch(parsedNoShot), /播放器截图（不可使用封面图）/);

  const longName = "一".repeat(31);
  const longFiles = [
    fp(`目录/姜南溪-${longName}/${longName}.wav`, "wav"),
    fp(`目录/姜南溪-${longName}/${longName}.png`, "png"),
    fp(`目录/姜南溪-${longName}/${longName}.txt`, sampleLyrics),
  ];
  const parsedLong = parseBatchJobs({
    files: longFiles,
    textByRelPath: { [`目录/姜南溪-${longName}/${longName}.txt`]: sampleLyrics },
  });
  assert.doesNotThrow(() => validateBatch(parsedLong));
  assert.deepEqual(
    findManualInterventionIssues(parsedLong[0]!.job, parsedLong[0]!.files[2]),
    ["歌曲名称超过30字（当前31字，需精简1字）"],
  );

  const missingCredits = parseBatchJobs({
    files: [
      fp("目录/歌手甲-无词曲/无词曲.wav", "wav"),
      fp("目录/歌手甲-无词曲/无词曲.png", "png"),
      fp("目录/歌手甲-无词曲/无词曲.txt", ""),
    ],
    textByRelPath: { "目录/歌手甲-无词曲/无词曲.txt": "" },
  });
  assert.doesNotThrow(() => validateBatch(missingCredits));
  assert.equal(missingCredits[0]!.job.lyricist, "/");
  assert.equal(missingCredits[0]!.job.composer, "/");
  assert.deepEqual(
    findManualInterventionIssues(missingCredits[0]!.job, missingCredits[0]!.files[2]),
    [],
  );

  assert.throws(
    () =>
      parseBatchJobs({
        files: [fp("目录/姜南溪-歌B/歌B.flac", "flac")],
        textByRelPath: {},
      }),
    /仅支持 mp3 \/ wav/,
  );
});

test("pickLyricFile 与 applyRelativePaths 行为正确", () => {
  const a = f("甲.txt", "1");
  const b = f("乙.lrc", "2");
  assert.equal(pickLyricFile([a, b], "乙", false)?.name, "乙.lrc");

  const plain = [f("a.wav"), f("b.png")];
  applyRelativePaths(plain, ["A\\a.wav", "A\\b.png"]);
  assert.equal((plain[0] as File & { webkitRelativePath?: string }).webkitRelativePath, "A/a.wav");
});

const realMaterialsRoot = "D:\\三喜\\【快手】物料";
test("真实物料目录 D:\\三喜\\【快手】物料 完整解析并通过校验", { skip: !existsSync(realMaterialsRoot) }, () => {
  const files: File[] = [];
  const textByRelPath: Record<string, string> = {};

  const walk = (absDir: string, relPrefix: string) => {
    for (const entry of readdirSync(absDir)) {
      const full = join(absDir, entry);
      const rel = `${relPrefix}/${entry}`;
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full, rel);
      } else {
        const bytes = readFileSync(full);
        const file = new File([bytes], entry, { type: "application/octet-stream" });
        Object.defineProperty(file, "webkitRelativePath", { value: rel, configurable: true });
        files.push(file);
        if (/\.txt$/i.test(entry)) {
          textByRelPath[rel] = decodeTextBytes(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        }
      }
    }
  };
  walk(realMaterialsRoot, "【快手】物料");

  const items = parseBatchJobs({ files, textByRelPath, uploadType: "词曲作品" });
  assert.equal(items.length, 3);
  validateBatch(items);
  assert.deepEqual(
    items.map((item) => [item.job.musicName, item.job.actor, item.job.screenshotFile, item.job.audioFile, item.job.lyricFile]),
    [
      ["一抹春妆赴春光", "姜南溪", "一抹春妆赴春光.png", "一抹春妆赴春光.wav", "一抹春妆赴春光.txt"],
      ["一抹春妆赴春光（0.8x）", "姜南溪", "一抹春妆赴春光（0.8x）.png", "一抹春妆赴春光（0.8x）.wav", "一抹春妆赴春光（0.8x）.txt"],
      ["一抹春妆赴春光（1.2x）", "姜南溪", "一抹春妆赴春光（1.2x）.png", "一抹春妆赴春光（1.2x）.wav", "一抹春妆赴春光（1.2x）.txt"],
    ],
  );
  for (const item of items) {
    assert.equal(item.job.lyricist, "搞什么音乐\\山踏嵽");
    assert.equal(item.job.composer, "搞什么音乐\\Leicha");
    assert.equal(item.job.audiovisualOwner, "");
  }
});

test("macOS NFD 文件名、AppleDouble ._ 文件、en-dash、UTF-16 BOM 与 CR 换行全兼容", () => {
  const nfdSong = "Cafe\u0301";
  const nfcSong = nfdSong.normalize("NFC");
  const files = [
    fp(`目录/姜南溪\u2013${nfcSong}/._${nfcSong}.wav`, "appledouble-garbage"),
    fp(`目录/姜南溪\u2013${nfcSong}/${nfdSong}.wav`, "wav"),
    fp(`目录/姜南溪\u2013${nfcSong}/${nfdSong}.png`, "png"),
    fp(`目录/姜南溪\u2013${nfcSong}/${nfdSong}.txt`, "txt"),
  ];
  const nfcLyricKey = `目录/姜南溪\u2013${nfcSong}/${nfcSong}.txt`;
  const items = parseBatchJobs({
    files,
    textByRelPath: { [nfcLyricKey]: "词：林夕\r曲：雷颂德\r\r正文歌词" },
  });
  assert.equal(items.length, 1);
  assert.equal(items[0]!.job.musicName, nfcSong);
  assert.equal(items[0]!.job.actor, "姜南溪");
  assert.equal(items[0]!.job.lyricist, "林夕");
  assert.equal(items[0]!.job.composer, "雷颂德");
  assert.equal(items[0]!.job.audioFile, `${nfcSong}.wav`);
  assert.equal(items[0]!.job.screenshotFile, `${nfcSong}.png`);
  assert.equal(items[0]!.job.lyricFile, `${nfcSong}.txt`);
  validateBatch(items);

  // UTF-16LE BOM 与 UTF-16BE BOM
  const utf16Content = "作词：张三\r作曲：李四";
  const le = new Uint8Array(2 + utf16Content.length * 2);
  le[0] = 0xff;
  le[1] = 0xfe;
  for (let i = 0; i < utf16Content.length; i++) {
    const code = utf16Content.charCodeAt(i);
    le[2 + i * 2] = code & 0xff;
    le[2 + i * 2 + 1] = code >> 8;
  }
  assert.equal(decodeTextBytes(le.buffer), utf16Content);

  const be = new Uint8Array(2 + utf16Content.length * 2);
  be[0] = 0xfe;
  be[1] = 0xff;
  for (let i = 0; i < utf16Content.length; i++) {
    const code = utf16Content.charCodeAt(i);
    be[2 + i * 2] = code >> 8;
    be[2 + i * 2 + 1] = code & 0xff;
  }
  assert.equal(decodeTextBytes(be.buffer), utf16Content);

  // iCloud 占位文件识别
  const stubs = findICloudMaterialStubs([
    fp("【快手】物料/姜南溪-夜曲/.夜曲.wav.icloud", ""),
    fp("【快手】物料/姜南溪-夜曲/笔记.txt", ""),
  ]);
  assert.deepEqual(stubs, ["【快手】物料/姜南溪-夜曲/.夜曲.wav.icloud"]);
});

test("resolveSongAndActor 与 parseBatchJobs 剥离音频歌手前缀并保留歌名连字符与点号歌手名", () => {
  assert.deepEqual(
    resolveSongAndActor("半块冰糖-回忆是一本乱码的书", "半块冰糖-回忆是一本乱码的书", ["回忆是一本乱码的书"]),
    { songName: "回忆是一本乱码的书", actor: "半块冰糖" },
  );
  assert.deepEqual(
    resolveSongAndActor("晚安.wav-Mist-Riding Sampan", "晚安.wav-Mist-Riding Sampan", ["Mist-Riding Sampan"]),
    { songName: "Mist-Riding Sampan", actor: "晚安.wav" },
  );
  assert.deepEqual(
    resolveSongAndActor("姜南溪-夜-未央", "夜-未央", ["夜-未央"]),
    { songName: "夜-未央", actor: "姜南溪" },
  );
  assert.deepEqual(
    resolveSongAndActor("待上传", "半块冰糖-回忆是一本乱码的书", ["回忆是一本乱码的书"]),
    { songName: "回忆是一本乱码的书", actor: "半块冰糖" },
  );

  const lrcText = "作曲：听见极光/L\n作词：听见极光/乐酉\n正文歌词";
  const items = parseBatchJobs({
    files: [
      fp("物料/半块冰糖-回忆是一本乱码的书/半块冰糖-回忆是一本乱码的书.mp3", "mp3"),
      fp("物料/半块冰糖-回忆是一本乱码的书/半块冰糖-回忆是一本乱码的书.txt", lrcText),
      fp("物料/半块冰糖-回忆是一本乱码的书/回忆是一本乱码的书.png", "png"),
      fp("物料/半块冰糖-回忆是一本乱码的书/封面.jpg", "cover"),
      fp("物料/晚安.wav-Mist-Riding Sampan/晚安.wav-Mist-Riding Sampan.mp3", "mp3-2"),
      fp("物料/晚安.wav-Mist-Riding Sampan/晚安.wav-Mist-Riding Sampan.txt", lrcText),
      fp("物料/晚安.wav-Mist-Riding Sampan/Mist-Riding Sampan.png", "png-2"),
      fp("物料/晚安.wav-Mist-Riding Sampan/封面.jpg", "cover-2"),
      fp("物料/姜南溪-多版本/姜南溪-夜-未央.mp3", "mp3-3"),
      fp("物料/姜南溪-多版本/姜南溪-夜-未央（0.8x）.mp3", "mp3-4"),
      fp("物料/姜南溪-多版本/姜南溪-夜-未央.txt", lrcText),
      fp("物料/姜南溪-多版本/姜南溪-夜-未央（0.8x）.txt", lrcText),
      fp("物料/姜南溪-多版本/夜-未央.png", "png-3"),
      fp("物料/姜南溪-多版本/夜-未央（0.8x）.png", "png-4"),
    ],
    textByRelPath: {
      "物料/半块冰糖-回忆是一本乱码的书/半块冰糖-回忆是一本乱码的书.txt": lrcText,
      "物料/晚安.wav-Mist-Riding Sampan/晚安.wav-Mist-Riding Sampan.txt": lrcText,
      "物料/姜南溪-多版本/姜南溪-夜-未央.txt": lrcText,
      "物料/姜南溪-多版本/姜南溪-夜-未央（0.8x）.txt": lrcText,
    },
  });
  assert.equal(items.length, 4);
  validateBatch(items);

  const byAudio = new Map(items.map((item) => [item.job.audioFile, item.job]));
  const bingtang = byAudio.get("半块冰糖-回忆是一本乱码的书.mp3")!;
  assert.equal(bingtang.musicName, "回忆是一本乱码的书");
  assert.equal(bingtang.actor, "半块冰糖");
  assert.equal(bingtang.screenshotFile, "回忆是一本乱码的书.png");

  const mist = byAudio.get("晚安.wav-Mist-Riding Sampan.mp3")!;
  assert.equal(mist.musicName, "Mist-Riding Sampan");
  assert.equal(mist.actor, "晚安.wav");
  assert.equal(mist.screenshotFile, "Mist-Riding Sampan.png");

  const orig = byAudio.get("姜南溪-夜-未央.mp3")!;
  assert.equal(orig.musicName, "夜-未央");
  assert.equal(orig.actor, "姜南溪");
  assert.equal(orig.lyricFile, "姜南溪-夜-未央.txt");

  const slow = byAudio.get("姜南溪-夜-未央（0.8x）.mp3")!;
  assert.equal(slow.musicName, "夜-未央（0.8x）");
  assert.equal(slow.actor, "姜南溪");
  assert.equal(slow.lyricFile, "姜南溪-夜-未央（0.8x）.txt");
});

test("applyCreditTableToJob 支持补导/替换/清空表格无损重算并遵循上传类型", () => {
  const relTxt = "目录/歌手X-晚风/晚风.txt";
  const items = parseBatchJobs({
    files: [
      fp("目录/歌手X-晚风/晚风.wav", "wav"),
      fp("目录/歌手X-晚风/晚风.png", "png"),
      fp(relTxt, "词：原词人\n歌词正文"),
    ],
    textByRelPath: { [relTxt]: "词：原词人\n歌词正文" },
    uploadType: "词曲作品",
  });
  const job = items[0]!.job;
  assert.equal(job.lyricist, "原词人");
  assert.equal(job.composer, "/");
  assert.equal(job.creditSource, "歌词+默认/");

  const table: CreditTableIndex = {
    fileNames: ["test.xlsx"],
    rowCount: 1,
    updatedAt: 1,
    byArtistFullTitle: {
      [`${normalizeMatchKey("歌手X")}||${normalizeMatchKey("晚风")}`]: {
        lyricist: "表词人",
        composer: "表曲人",
        audiovisualOwner: "表录音人",
      },
    },
    byArtistBaseTitle: {},
    byFullTitle: {},
    byBaseTitle: {},
  };

  assert.equal(applyCreditTableToJob(job, table), true);
  assert.equal(job.lyricist, "表词人");
  assert.equal(job.composer, "表曲人");
  assert.equal(job.audiovisualOwner, "表录音人");
  assert.equal(job.tableMatched, true);
  assert.equal(job.creditSource, "表格");
  assert.equal(applyCreditTableToJob(job, table), false);

  // 清空表格后无损恢复为歌词 txt + 默认 /，并清空录音录像创作者
  assert.equal(applyCreditTableToJob(job, null), true);
  assert.equal(job.lyricist, "原词人");
  assert.equal(job.composer, "/");
  assert.equal(job.audiovisualOwner, "");
  assert.equal(job.tableMatched, undefined);
  assert.equal(job.creditSource, "歌词+默认/");

  // 仅曲作品不应填充词作者
  job.uploadType = "曲作品";
  applyCreditTableToJob(job, table);
  assert.equal(job.lyricist, "");
  assert.equal(job.composer, "表曲人");
});

test("stemName 与 resolveSongAndActor 正确保护同名叫 Speed Up 的歌曲不反转歌手与歌名", () => {
  assert.equal(stemName("Speed Up.wav"), "Speed Up");
  assert.equal(stemName("Speed Up（加速版）.mp3"), "Speed Up");
  assert.equal(stemName("夜曲 Speed Up.wav"), "夜曲");

  assert.deepEqual(
    resolveSongAndActor("忘了我吧-Speed Up（加速版）", "忘了我吧-Speed Up（加速版）", ["Speed Up（加速版）"]),
    { songName: "Speed Up（加速版）", actor: "忘了我吧" },
  );
  assert.deepEqual(
    resolveSongAndActor("忘了我吧-Speed Up（降速版）", "忘了我吧-Speed Up（降速版）", ["Speed Up（降速版）"]),
    { songName: "Speed Up（降速版）", actor: "忘了我吧" },
  );
  assert.deepEqual(
    resolveSongAndActor("音融三喜-Speed Up", "音融三喜-Speed Up", ["Speed Up"]),
    { songName: "Speed Up", actor: "音融三喜" },
  );

  const table: CreditTableIndex = {
    fileNames: ["speed.xlsx"],
    rowCount: 1,
    updatedAt: 1,
    hasAudiovisualOwnerCol: true,
    audiovisualOwnerRowCount: 1,
    byArtistFullTitle: {
      [`${normalizeMatchKey("音融三喜")}||${normalizeMatchKey("Speed Up")}`]: {
        lyricist: "听见极光/克莱多",
        composer: "听见极光/克莱多",
        audiovisualOwner: "听见极光\\克莱多",
      },
    },
    byArtistBaseTitle: {},
    byFullTitle: {},
    byBaseTitle: {},
  };
  const items = parseBatchJobs({
    creditTable: table,
    files: [
      fp("批/音融三喜-Speed Up/音融三喜-Speed Up.mp3", "m1"),
      fp("批/音融三喜-Speed Up/Speed Up.png", "p1"),
      fp("批/音融三喜-Speed Up/音融三喜-Speed Up.txt", ""),
      fp("批/歌手Z-未命中曲/歌手Z-未命中曲.mp3", "m2"),
      fp("批/歌手Z-未命中曲/未命中曲.png", "p2"),
    ],
    textByRelPath: { "批/音融三喜-Speed Up/音融三喜-Speed Up.txt": "" },
  });
  assert.equal(items.length, 2);
  const hitItem = items.find((i) => i.job.actor === "音融三喜")!;
  assert.equal(hitItem.job.musicName, "Speed Up");
  assert.equal(hitItem.job.tableMatched, true);
  assert.equal(hitItem.job.audiovisualOwner, "听见极光\\克莱多");
  const missItem = items.find((i) => i.job.actor === "歌手Z")!;
  assert.equal(missItem.job.tableMatched, false);
});
