import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXTENSION_CONTEXT_INVALIDATED_MESSAGE,
  assertExtensionContext,
  clearMemory,
  isExtensionContextInvalidated,
  readMemory,
  writeMemory,
} from "../src/content/memory.ts";

test("长期记忆按 ks-pub 前缀读写，清除时不影响其他扩展或页面数据", async () => {
  const data: Record<string, unknown> = { unrelated: "keep" };
  Object.assign(globalThis, {
    chrome: {
      runtime: { id: "ks-pub-test" },
      storage: {
        local: {
          get: async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] }),
          set: async (values: Record<string, unknown>) => {
            Object.assign(data, values);
          },
          remove: async (keys: string[]) => {
            for (const key of keys) delete data[key];
          },
        },
      },
    },
  });

  await writeMemory("setting:uploadType", "词曲作品");
  assert.equal(await readMemory("setting:uploadType"), "词曲作品");
  await clearMemory();
  assert.equal(await readMemory("setting:uploadType"), undefined);
  assert.deepEqual(data, { unrelated: "keep" });
});

test("扩展热重载导致上下文失效时立即报错提示刷新", async () => {
  Object.assign(globalThis, {
    chrome: {
      runtime: {},
      storage: {
        local: {
          get: async () => {
            throw new Error("Extension context invalidated.");
          },
        },
      },
    },
  });

  await assert.rejects(assertExtensionContext(), new RegExp(EXTENSION_CONTEXT_INVALIDATED_MESSAGE));
  await assert.rejects(readMemory("setting:autoSubmit"), new RegExp(EXTENSION_CONTEXT_INVALIDATED_MESSAGE));
  assert.equal(isExtensionContextInvalidated(EXTENSION_CONTEXT_INVALIDATED_MESSAGE), true);
});
