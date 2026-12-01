// bump-version.mjs — 自动顺延版本号（默认 patch +1，例如 0.0.1 → 0.0.2），同步更新所有清单与变更日志。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const bumpKind = args.includes("--major") ? "major" : args.includes("--minor") ? "minor" : "patch";

let note = "优化功能与稳定性，版本顺延发布。";
const noteIdx = args.indexOf("--note");
if (noteIdx >= 0 && args[noteIdx + 1]) {
  note = args[noteIdx + 1].trim();
}

const pkgPath = join(root, "package.json");
const lockPath = join(root, "package-lock.json");
const manifestPath = join(root, "manifest.json");
const versionTsPath = join(root, "src/lib/version.ts");
const changelogPath = join(root, "CHANGELOG.md");

const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const match = String(pkg.version || "").match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!match) {
  throw new Error(`无法解析当前版本号: ${pkg.version}`);
}

let major = Number(match[1]);
let minor = Number(match[2]);
let patch = Number(match[3]);
if (bumpKind === "major") {
  major += 1;
  minor = 0;
  patch = 0;
} else if (bumpKind === "minor") {
  minor += 1;
  patch = 0;
} else {
  patch += 1;
}

const nextVersion = `${major}.${minor}.${patch}`;
if (dryRun) {
  console.log(`[dry-run] ${pkg.version} -> ${nextVersion} (${bumpKind})`);
  process.exit(0);
}

const updateJson = (filePath, mutate) => {
  const obj = JSON.parse(readFileSync(filePath, "utf8"));
  mutate(obj);
  writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
};

updateJson(pkgPath, (obj) => {
  obj.version = nextVersion;
});
updateJson(lockPath, (obj) => {
  obj.version = nextVersion;
  if (obj.packages?.[""]) obj.packages[""].version = nextVersion;
});
updateJson(manifestPath, (obj) => {
  obj.version = nextVersion;
});
writeFileSync(
  versionTsPath,
  `// 唯一版本常量（由 scripts/bump-version.mjs 自动同步维护）。\nexport const APP_VERSION = "${nextVersion}";\n`,
  "utf8",
);

const today = new Date().toISOString().slice(0, 10);
const existingChangelog = readFileSync(changelogPath, "utf8").replace(/^# Changelog\s*\r?\n+/, "");
const updatedChangelog = `# Changelog\n\n## [${nextVersion}] - ${today}\n\n- ${note}\n\n${existingChangelog}`;
writeFileSync(changelogPath, `${updatedChangelog.trimEnd()}\n`, "utf8");

console.log(`版本号已顺延: v${pkg.version} -> v${nextVersion}`);
