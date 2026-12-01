// probe.ts — 只读页面体检：当前页是否属于快手音乐开放平台以及具体路由类型。
import { URL_RULES } from "./sitemap";
import type { ProbeResult } from "../lib/types";

export function probePage(): ProbeResult {
  const url = location.href;
  const rule = URL_RULES.find((r) => url.includes(r.by));
  return {
    page: rule ? rule.page : "unknown",
    title: document.title,
    matchedBy: rule ? rule.by : "",
  };
}
