import { test } from "node:test";
import assert from "node:assert/strict";

import { QUEUE_PAGE_SIZE, computeQueuePageWindow } from "../src/content/queue-list.ts";
import { partitionBatchProjects, sortProjectPaths } from "../src/lib/parseJob.ts";

test("computeQueuePageWindow 支持 50 首以下不分窗与 9,030 首平滑分页跟随", () => {
  assert.deepEqual(computeQueuePageWindow(0, 0, null), {
    paged: false,
    page: 0,
    totalPages: 1,
    start: 0,
    end: 0,
  });
  assert.deepEqual(computeQueuePageWindow(QUEUE_PAGE_SIZE, 12, null), {
    paged: false,
    page: 0,
    totalPages: 1,
    start: 0,
    end: 50,
  });

  // 9,030 首自动跟随 currentIndex
  assert.deepEqual(computeQueuePageWindow(9030, 0, null), {
    paged: true,
    page: 0,
    totalPages: 181,
    start: 0,
    end: 50,
  });
  assert.deepEqual(computeQueuePageWindow(9030, 5025, null), {
    paged: true,
    page: 100,
    totalPages: 181,
    start: 5000,
    end: 5050,
  });
  // 尾页不满 50 首（9000..9030）与越界裁剪
  assert.deepEqual(computeQueuePageWindow(9030, 0, 999), {
    paged: true,
    page: 180,
    totalPages: 181,
    start: 9000,
    end: 9030,
  });
  assert.deepEqual(computeQueuePageWindow(9030, 120, -3), {
    paged: true,
    page: 0,
    totalPages: 181,
    start: 0,
    end: 50,
  });
});

test("9,030 个目录 36,120 个文件排序与分组可在短时间内完成且顺序正确", () => {
  const dirs: string[] = [
    "批量/歌手-测试曲目（1.2x）",
    "批量/歌手-测试曲目",
    "批量/歌手-测试曲目（0.8x）",
  ];
  for (let i = 0; i < 9027; i++) {
    dirs.push(`批量/歌手${i % 50}-作品${String(9026 - i).padStart(4, "0")}`);
  }

  const files: File[] = [];
  for (const dir of dirs) {
    const base = dir.split("/").at(-1)!;
    for (const ext of ["mp3", "png", "txt", "jpg"]) {
      const f = new File(["x"], ext === "jpg" ? "封面.jpg" : `${base}.${ext}`);
      Object.defineProperty(f, "webkitRelativePath", { value: `${dir}/${f.name}`, configurable: true });
      files.push(f);
    }
  }

  const startedAt = performance.now();
  const sortedDirs = sortProjectPaths(dirs);
  const groups = partitionBatchProjects(files);
  const elapsedMs = performance.now() - startedAt;

  assert.equal(sortedDirs.length, 9030);
  assert.equal(groups.length, 9030);
  const posBase = sortedDirs.indexOf("批量/歌手-测试曲目");
  const posSlow = sortedDirs.indexOf("批量/歌手-测试曲目（0.8x）");
  const posFast = sortedDirs.indexOf("批量/歌手-测试曲目（1.2x）");
  assert.ok(posBase >= 0 && posBase < posSlow && posSlow < posFast);
  assert.ok(elapsedMs < 3000, `9,030 目录排序分组耗时过长：${elapsedMs.toFixed(1)} ms`);
});
