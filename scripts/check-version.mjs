import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));

const packageJson = readJson("package.json");
const packageLock = readJson("package-lock.json");
const manifest = readJson("manifest.json");
const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
const versionTs = readFileSync(join(root, "src/lib/version.ts"), "utf8");
const appVersionMatch = versionTs.match(/export const APP_VERSION\s*=\s*"([^"]+)"/);

const versions = {
  package: packageJson.version,
  lock: packageLock.version,
  lockRoot: packageLock.packages?.[""]?.version,
  manifest: manifest.version,
  appVersion: appVersionMatch?.[1],
};
const unique = new Set(Object.values(versions));

if (unique.size !== 1 || !packageJson.version) {
  throw new Error(`版本不一致: ${JSON.stringify(versions)}`);
}
if (!changelog.includes(`## [${packageJson.version}]`)) {
  throw new Error(`CHANGELOG.md 缺少 ${packageJson.version} 版本记录`);
}
console.log(`版本一致: v${packageJson.version}`);
