// esbuild 单脚本打包：src → dist，dist 即 load unpacked 目录。
// --watch 用 esbuild context.watch 增量重建，不开任何 http 服务/端口；
// content.css 也是 esbuild 入口，改动即触发重新产出。
import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, watch as watchFile, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const watch = process.argv.includes("--watch");
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;

if (!watch) rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const OCR_ASSETS = [
  ["node_modules/tesseract.js/dist/worker.min.js", "worker.min.js"],
  ["node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm.js"],
  ["node_modules/@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz", "chi_sim.traineddata.gz"],
  ["node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
];

function syncManifest() {
  cpSync(join(root, "manifest.json"), join(dist, "manifest.json"));
}

function syncAssets() {
  syncManifest();
  writeFileSync(
    join(dist, "offscreen.html"),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><script src="offscreen.js"></script></body></html>\n',
    "utf8",
  );
  const ocrDir = join(dist, "ocr");
  mkdirSync(ocrDir, { recursive: true });
  for (const [srcRel, outName] of OCR_ASSETS) {
    cpSync(join(root, srcRel), join(ocrDir, outName));
  }
}

/** @type {import("esbuild").BuildOptions} */
const options = {
  entryPoints: [
    { in: join(root, "src/content/submission-observer.ts"), out: "submission-observer" },
    { in: join(root, "src/content/main.ts"), out: "content" },
    { in: join(root, "src/content/content.css"), out: "content" },
    { in: join(root, "src/background.ts"), out: "background" },
    { in: join(root, "src/offscreen.ts"), out: "offscreen" },
  ],
  outdir: dist,
  bundle: true,
  format: "iife",
  target: "chrome111",
  sourcemap: watch ? "inline" : false,
  logLevel: "info",
};

if (watch) {
  syncAssets();
  const ctx = await context(options);
  await ctx.watch();
  watchFile(join(root, "manifest.json"), { persistent: true }, syncManifest);
  console.log("watch 中：源码自动写入 dist；刷新快手音乐开放平台页面即可加载最新内容");
} else {
  await build(options);
  syncAssets();
  console.log(`dist/ 就绪，ks-pub v${version}，load unpacked 指向该目录`);
}
