// pack.mjs — 纯 Node 零依赖跨平台 ZIP 打包器，用于生成可在任意 Windows/macOS、Chrome/Edge 上直接加载的便携包。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist");
const releaseDir = join(root, "release");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;

const EXPECTED_FILES = [
  "background.js",
  "content.css",
  "content.js",
  "manifest.json",
  "ocr/chi_sim.traineddata.gz",
  "ocr/eng.traineddata.gz",
  "ocr/tesseract-core-lstm.wasm.js",
  "ocr/worker.min.js",
  "offscreen.html",
  "offscreen.js",
  "submission-observer.js",
];

function collectFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collectFiles(join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

const actualFiles = collectFiles(distDir).sort();
if (JSON.stringify(actualFiles) !== JSON.stringify(EXPECTED_FILES)) {
  throw new Error(`dist 文件列表异常，期望 ${EXPECTED_FILES.join(", ")}，实际 ${actualFiles.join(", ")}`);
}

const manifest = JSON.parse(readFileSync(join(distDir, "manifest.json"), "utf8"));
if (manifest.manifest_version !== 3 || manifest.minimum_chrome_version !== "111") {
  throw new Error(`manifest.json 兼容性字段异常: ${JSON.stringify({ mv: manifest.manifest_version, min: manifest.minimum_chrome_version })}`);
}

const FORBIDDEN_PATH_RE = /[CD]:\\|\/Users\/|\/home\/|三喜/;
for (const file of actualFiles) {
  if (file.startsWith("ocr/")) continue;
  const text = readFileSync(join(distDir, file), "utf8");
  const hit = text.match(FORBIDDEN_PATH_RE);
  if (hit) {
    throw new Error(`dist/${file} 包含本机硬编码路径特征: ${hit[0]}`);
  }
}

function buildZip(folderPrefix, files) {
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) |
    (((now.getMonth() + 1) & 15) << 5) |
    (now.getDate() & 31);

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const name of files) {
    const raw = readFileSync(join(distDir, name));
    const deflated = name.endsWith(".gz") ? raw : deflateRawSync(raw);
    const useDeflate = !name.endsWith(".gz") && deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const entryName = Buffer.from(`${folderPrefix}/${name}`, "utf8");
    const checksum = crc32(raw) >>> 0;
    const rawSize = raw.length >>> 0;
    const packSize = payload.length >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(packSize, 18);
    localHeader.writeUInt32LE(rawSize, 22);
    localHeader.writeUInt16LE(entryName.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, entryName, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(packSize, 20);
    centralHeader.writeUInt32LE(rawSize, 24);
    centralHeader.writeUInt16LE(entryName.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset >>> 0, 42);

    centralParts.push(centralHeader, entryName);
    offset += localHeader.length + entryName.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length >>> 0, 12);
  eocd.writeUInt32LE(offset >>> 0, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

mkdirSync(releaseDir, { recursive: true });
const folderPrefix = `ks-pub-v${version}`;
const zipPath = join(releaseDir, `${folderPrefix}.zip`);
const zipBuffer = buildZip(folderPrefix, actualFiles);
writeFileSync(zipPath, zipBuffer);
console.log(`便携包已生成: ${zipPath} (${(zipBuffer.length / 1024).toFixed(1)} KB, ${actualFiles.length} 个文件)`);
