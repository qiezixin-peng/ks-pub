import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import {
  cleanCreditValue,
  lookupCreditTable,
  normalizeMatchKey,
  parseCreditTableBuffer,
  parseCreditTableFiles,
} from "../src/lib/credit-table.ts";
import { parseBatchJobs } from "../src/lib/parseJob.ts";

function buildZipBuffer(entries: Record<string, string>): ArrayBuffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const raw = Buffer.from(content, "utf8");
    const packed = deflateRawSync(raw);
    const nameBuf = Buffer.from(name, "utf8");
    const sum = crc32(raw) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(packed.length >>> 0, 18);
    lh.writeUInt32LE(raw.length >>> 0, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, packed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(sum, 16);
    ch.writeUInt32LE(packed.length >>> 0, 20);
    ch.writeUInt32LE(raw.length >>> 0, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset >>> 0, 42);
    centrals.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + packed.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralBuf.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);

  const full = Buffer.concat([...locals, centralBuf, eocd]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

function makeSampleXlsx(): ArrayBuffer {
  const strings = [
    "专辑名字", "版本", "主要艺人", "单曲名", "版本", "主要艺人", "曲作者", "词作者",
    "梦境里的我", "0.8x", "音融三喜", "任颖", "张三\n李四", "/", "月色真美", "测试歌手", "陈五",
  ];
  const sIdx = (s: string) => strings.indexOf(s);
  const ssXml = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings
    .map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`;
  const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1">${["A", "B", "D", "F", "G", "H", "I", "J"].map((col, i) =>
      `<c r="${col}1" t="s"><v>${i}</v></c>`).join("")}</row>
    <row r="2">
      <c r="A2" t="s"><v>${sIdx("梦境里的我")}</v></c>
      <c r="D2" t="s"><v>${sIdx("音融三喜")}</v></c>
      <c r="F2" t="s"><v>${sIdx("梦境里的我")}</v></c>
      <c r="G2" t="s"><v>${sIdx("0.8x")}</v></c>
      <c r="H2" t="s"><v>${sIdx("音融三喜")}</v></c>
      <c r="I2" t="s"><v>${sIdx("任颖")}</v></c>
      <c r="J2" t="s"><v>${sIdx("张三\n李四")}</v></c>
    </row>
    <row r="3">
      <c r="F3" t="s"><v>${sIdx("月色真美")}</v></c>
      <c r="H3" t="s"><v>${sIdx("测试歌手")}</v></c>
      <c r="I3" t="s"><v>${sIdx("陈五")}</v></c>
      <c r="J3" t="s"><v>${sIdx("/")}</v></c>
    </row>
    <row r="4">
      <c r="F4" t="inlineStr"><is><t>内联歌</t></is></c>
      <c r="H4" t="inlineStr"><is><t>内联歌手</t></is></c>
      <c r="I4" t="inlineStr"><is><t>内联曲</t></is></c>
      <c r="J4" t="inlineStr"><is><t>内联词</t></is></c>
    </row>
  </sheetData></worksheet>`;
  const wbXml = `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const relsXml = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;

  return buildZipBuffer({
    "xl/workbook.xml": wbXml,
    "xl/_rels/workbook.xml.rels": relsXml,
    "xl/sharedStrings.xml": ssXml,
    "xl/worksheets/sheet1.xml": sheetXml,
  });
}

function fp(path: string, content = "x"): File {
  const name = path.split("/").at(-1)!;
  const file = new File([content], name, { type: "application/octet-stream" });
  Object.defineProperty(file, "webkitRelativePath", { value: path, configurable: true });
  return file;
}

test("cleanCreditValue 与 normalizeMatchKey 正确清洗占位符并对齐全半角符号", () => {
  assert.equal(cleanCreditValue("/"), "");
  assert.equal(cleanCreditValue(" 无 "), "");
  assert.equal(cleanCreditValue("张三\n李四"), "张三/李四");
  assert.equal(
    normalizeMatchKey("你现在怎么样（降速版+AD1930:AI1930）"),
    normalizeMatchKey("你现在怎么样(降速版+AD1930：AI1930)"),
  );
});

test("parseCreditTableBuffer 正确处理双主要艺人/版本列、inlineStr 与三层优先级回退", async () => {
  const table = await parseCreditTableBuffer(makeSampleXlsx(), "test.xlsx");
  assert.equal(table.rowCount, 3);
  assert.deepEqual(lookupCreditTable(table, "梦境里的我（0.8x）", "音融三喜"), {
    lyricist: "张三/李四",
    composer: "任颖",
  });
  assert.deepEqual(lookupCreditTable(table, "月色真美", "测试歌手"), {
    lyricist: "",
    composer: "陈五",
  });
  assert.deepEqual(lookupCreditTable(table, "内联歌", "内联歌手"), {
    lyricist: "内联词",
    composer: "内联曲",
  });

  // 1) 表格优先覆盖 txt 2) 表格缺失（含 `/`）时回退 txt 3) 都缺失时填 `/`
  const items = parseBatchJobs({
    creditTable: table,
    uploadType: "词曲作品",
    files: [
      fp("批/音融三喜-梦境里的我（0.8x）/梦境里的我（0.8x）.mp3", "mp3"),
      fp("批/音融三喜-梦境里的我（0.8x）/梦境里的我（0.8x）.png", "png"),
      fp("批/音融三喜-梦境里的我（0.8x）/梦境里的我（0.8x）.txt", "作词：旧词\n作曲：旧曲\n歌词"),

      fp("批/测试歌手-月色真美/月色真美.mp3", "mp3"),
      fp("批/测试歌手-月色真美/月色真美.png", "png"),
      fp("批/测试歌手-月色真美/月色真美.txt", "作词：txt补全词\n歌词"),

      fp("批/未知歌手-无信息歌/无信息歌.mp3", "mp3"),
      fp("批/未知歌手-无信息歌/无信息歌.png", "png"),
      fp("批/未知歌手-无信息歌/无信息歌.txt", ""),
    ],
    textByRelPath: {
      "批/音融三喜-梦境里的我（0.8x）/梦境里的我（0.8x）.txt": "作词：旧词\n作曲：旧曲\n歌词",
      "批/测试歌手-月色真美/月色真美.txt": "作词：txt补全词\n歌词",
      "批/未知歌手-无信息歌/无信息歌.txt": "",
    },
  });

  assert.equal(items.length, 3);
  const bySong = (name: string) => items.find((i) => i.job.musicName === name)!.job;
  assert.equal(bySong("梦境里的我（0.8x）").lyricist, "张三/李四");
  assert.equal(bySong("梦境里的我（0.8x）").composer, "任颖");
  assert.equal(bySong("月色真美").lyricist, "txt补全词");
  assert.equal(bySong("月色真美").composer, "陈五");
  assert.equal(bySong("无信息歌").lyricist, "/");
  assert.equal(bySong("无信息歌").composer, "/");
});

test("parseCreditTableFiles 拒绝旧版 .xls 二进制文件", async () => {
  const oleHeader = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  await assert.rejects(
    () => parseCreditTableBuffer(oleHeader.buffer, "legacy.xls"),
    /另存为 \.xlsx/,
  );
  await assert.rejects(
    () => parseCreditTableFiles([new File([oleHeader], "legacy.xls")]),
    /另存为 \.xlsx/,
  );
});

const real9030Xlsx = "C:\\Users\\admin\\.t3\\userdata\\attachments\\14a12073-ce53-4658-a815-589438fc711d-428d15cd-e9ac-4453-b681-4d748c578b7e-xlsx.xlsx";
test("真实 9030 表格 快手9030首_(1).xlsx 解析与特殊字符匹配完整通过", { skip: !existsSync(real9030Xlsx) }, async () => {
  const buf = readFileSync(real9030Xlsx);
  const table = await parseCreditTableBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "快手9030首_(1).xlsx");
  assert.equal(table.rowCount, 9030);
  assert.equal(table.hasAudiovisualOwnerCol, false);
  assert.equal(table.audiovisualOwnerRowCount, 0);
  assert.deepEqual(lookupCreditTable(table, "梦境里的我（0.8x）", "音融三喜"), { lyricist: "任颖", composer: "任颖" });
  assert.deepEqual(lookupCreditTable(table, "烂尾剧本（0.8x）", "音融三喜"), { lyricist: "木卫", composer: "马凯" });
  assert.deepEqual(lookupCreditTable(table, "随便吧", "街头Mason"), { lyricist: "熠林文化/刘云", composer: "熠林文化/Yi Ming" });
  assert.deepEqual(lookupCreditTable(table, "bi bi la bu（0.7x）", "taptap"), { lyricist: "", composer: "Yi Ming" });
  assert.ok(lookupCreditTable(table, "你现在怎么样（降速版+AD1930：AI1930）", "Aurora极光"));
});

test("parseCreditTableBuffer 支持录音录像创作者列解析、占位符跳过、同名冲突降级及多表合并", async () => {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const mkXlsx = (rows: string[][]) => {
    const col = (c: number) => String.fromCharCode(65 + c);
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (cols, r) =>
          `<row r="${r + 1}">${cols
            .map((v, c) => `<c r="${col(c)}${r + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)
            .join("")}</row>`,
      )
      .join("")}</sheetData></worksheet>`;
    return buildZipBuffer({
      "xl/workbook.xml": `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": sheetXml,
    });
  };

  const buf1 = mkXlsx([
    ["单曲名", "主要艺人", "曲作者", "词作者", "录音录像创作者"],
    ["有创作者歌", "歌手甲", "曲A", "词A", "听见极光\\袁杰"],
    ["占位符歌", "歌手乙", "曲B", "词B", "/"],
    ["空白歌", "歌手丙", "曲C", "词C", ""],
    ["冲突歌", "歌手丁1", "同曲", "同词", "创作者1"],
    ["冲突歌", "歌手丁2", "同曲", "同词", "创作者2"],
  ]);
  const buf2 = mkXlsx([
    ["单曲名", "主要艺人", "曲作者", "词作者", "录音录像创作者"],
    ["表二新歌", "歌手戊", "曲E", "词E", "丁登音乐\\温温酱"],
  ]);

  const table = await parseCreditTableFiles([
    new File([buf1], "part1.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    new File([buf2], "part2.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
  ]);

  assert.deepEqual(lookupCreditTable(table, "有创作者歌", "歌手甲"), {
    lyricist: "词A",
    composer: "曲A",
    audiovisualOwner: "听见极光\\袁杰",
  });
  assert.deepEqual(lookupCreditTable(table, "占位符歌", "歌手乙"), { lyricist: "词B", composer: "曲B" });
  assert.deepEqual(lookupCreditTable(table, "空白歌", "歌手丙"), { lyricist: "词C", composer: "曲C" });
  // 同歌名不同艺人词曲一致但录音录像创作者冲突：仅歌手+歌名精确返回对应值，无歌手降级时不误填冲突的录音录像创作者
  assert.deepEqual(lookupCreditTable(table, "冲突歌", "歌手丁1"), {
    lyricist: "同词",
    composer: "同曲",
    audiovisualOwner: "创作者1",
  });
  assert.deepEqual(lookupCreditTable(table, "冲突歌", ""), { lyricist: "同词", composer: "同曲" });
  assert.equal(table.hasAudiovisualOwnerCol, true);
  assert.equal(table.audiovisualOwnerRowCount, 4);
  assert.deepEqual(lookupCreditTable(table, "表二新歌", "歌手戊"), {
    lyricist: "词E",
    composer: "曲E",
    audiovisualOwner: "丁登音乐\\温温酱",
  });
});

const realWithAoXlsx = "C:\\Users\\admin\\.t3\\userdata\\attachments\\14a12073-ce53-4658-a815-589438fc711d-b9f53117-083e-4a7e-b5a6-ff0a90a87e62-xlsx.xlsx";
test("真实 7339 表格 快手插件导入表格.xlsx 解析与录音录像创作者匹配", { skip: !existsSync(realWithAoXlsx) }, async () => {
  const buf = readFileSync(realWithAoXlsx);
  const table = await parseCreditTableBuffer(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    "快手插件导入表格.xlsx",
  );
  assert.equal(table.rowCount, 7339);
  assert.equal(table.hasAudiovisualOwnerCol, true);
  assert.equal(table.audiovisualOwnerRowCount, 5073);
  assert.deepEqual(lookupCreditTable(table, "梦境里的我（0.7x Reverb）", "音融三喜"), {
    lyricist: "任颖",
    composer: "任颖",
    audiovisualOwner: "听见极光\\袁杰",
  });
  assert.deepEqual(lookupCreditTable(table, "Just let me floating（加速版）", "Aurora极光"), {
    lyricist: "搞什么音乐",
    composer: "搞什么音乐",
  });
});
