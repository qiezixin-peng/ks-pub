// Browser integration harness for ks-pub: runs real sidebar/panel/controller/IndexedDB/publish/batch-page/observer
// against a local mock of https://musicbiz.kuaishou.com/#/work/composition/upload served by scripts/test-browser.mjs.
import { currentBatch, humanAction, logs, notice, subscribe } from "../src/content/batch-controller";
import { batchKey, clearBatch, clearCreditTable } from "../src/content/batch-store";
import { buildPublishPanel } from "../src/content/publish-panel";
import { PANEL_ROOT_ID } from "../src/content/sitemap";

declare global {
  interface Window {
    testResult?: unknown;
  }
}

const scenario = new URLSearchParams(location.search).get("scenario") ?? "auto-batch";

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function makePngFile(name: string, width: number, height: number): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#3c6e47";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.font = "28px sans-serif";
  ctx.fillText(name, 20, 60);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("canvas toBlob failed"))), "image/png"),
  );
  return new File([blob], name, { type: "image/png" });
}

function makeFakeEntry(name: string, fileObj: File) {
  return {
    name,
    isDirectory: false,
    isFile: true,
    file: (callback: (value: File) => void) => callback(fileObj),
  };
}

function makeFakeDir(name: string, children: unknown[]) {
  return {
    name,
    isDirectory: true,
    isFile: false,
    createReader: () => {
      let read = false;
      return {
        readEntries: (callback: (entries: unknown[]) => void) => {
          callback(read ? [] : children);
          read = true;
        },
      };
    },
  };
}

const LYRICS = `词 Lyrics：搞什么音乐\\山踏嵽
曲 Composed：搞什么音乐\\Leicha
OP：丁登音乐

推窗轻嗅晨风凉 檐下新燕啄泥忙
一抹春妆赴春光`;

function buildMinimalXlsx(rows: string[][]): File {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const colName = (c: number) => String.fromCharCode(65 + c);
  const sheetRows = rows
    .map(
      (cols, r) =>
        `<row r="${r + 1}">${cols
          .map((v, c) => `<c r="${colName(c)}${r + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)
          .join("")}</row>`,
    )
    .join("");
  const files: Array<{ name: string; content: string }> = [
    {
      name: "[Content_Types].xml",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    },
    {
      name: "_rels/.rels",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: "xl/workbook.xml",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ];
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = enc.encode(f.content);
    const lh = new Uint8Array(30 + nameBytes.length);
    const ldv = new DataView(lh.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint32(18, data.length, true);
    ldv.setUint32(22, data.length, true);
    ldv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    localParts.push(lh, data);
    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = centralParts.reduce((s, a) => s + a.length, 0);
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return new File([out], "credits.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

async function countIdbCachedFiles(tabKey: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const req = indexedDB.open("ks-pub-batches", 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const range = IDBKeyRange.bound([tabKey, 0], [tabKey, Number.MAX_SAFE_INTEGER]);
      const countReq = db.transaction("files").objectStore("files").count(range);
      countReq.onerror = () => reject(countReq.error);
      countReq.onsuccess = () => {
        db.close();
        resolve(countReq.result);
      };
    };
  });
}

async function main(): Promise<void> {
  const initKey = `ks-e2e-started:${scenario}`;
  const isFirstLoad = sessionStorage.getItem(initKey) !== "1";
  if (isFirstLoad) {
    sessionStorage.setItem(initKey, "1");
    await clearBatch();
    await clearCreditTable();
    localStorage.clear();
  }
  if (!location.hash.includes("/work/composition/upload")) {
    location.hash = "#/work/composition/upload";
    await new Promise((r) => setTimeout(r, 80));
  }

  const panel = document.createElement("div");
  panel.id = PANEL_ROOT_ID;
  const body = document.createElement("div");
  body.className = "ks-pub-body";
  panel.append(body);
  document.body.append(panel);
  buildPublishPanel(body);

  // 等待 settings restore 完成
  await new Promise((r) => setTimeout(r, 100));

  if (isFirstLoad && scenario === "manual-mode") {
    const checkboxes = [...panel.querySelectorAll<HTMLInputElement>("input[type='checkbox']")];
    // 第 1 个复选框是「填完自动提交」
    const autoChk = checkboxes[0];
    assert(autoChk, "缺少填完自动提交复选框");
    autoChk.checked = false;
    autoChk.dispatchEvent(new Event("change", { bubbles: true }));
  }

  let finished = false;
  let lastManualIndex = -1;
  let maxWindowFiles = 0;
  let sampledAtIdx = -1;
  const promptKey = `ks-e2e-prompts:${scenario}`;
  if (isFirstLoad) sessionStorage.removeItem(promptKey);
  let handlingPrompt = false;
  let confirmingNoTable = false;
  let lateTableInjected = false;
  const gateCheckKey = `ks-e2e-gate:${scenario}`;
  if (isFirstLoad) sessionStorage.removeItem(gateCheckKey);
  const clickPromptBtn = (label: string, onReady: () => void, tries = 0): void => {
    const btn = [...panel.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent?.includes(label));
    if (btn && !btn.disabled) {
      onReady();
      handlingPrompt = false;
      btn.click();
      return;
    }
    if (tries < 60) {
      setTimeout(() => clickPromptBtn(label, onReady, tries + 1), 25);
      return;
    }
    handlingPrompt = false;
  };
  subscribe(() => {
    if (finished) return;
    const b = currentBatch;
    if (!b) return;
    if ((scenario === "dual-zone-and-window" || scenario === "stress-500") && b.phase === "filling" && b.index !== sampledAtIdx) {
      sampledAtIdx = b.index;
      void countIdbCachedFiles(batchKey()).then((n) => {
        if (n > maxWindowFiles) maxWindowFiles = n;
      });
    }

    if (scenario === "stress-500") {
      if (b.phase === "done") {
        finished = true;
        void (async () => {
          const resp = await fetch("/__e2e/state").then((r) => r.json());
          const idbFileCount = await countIdbCachedFiles(batchKey());
          const submitted = b.items.filter((i) => i.status === "submitted").length;
          const skipped = b.items.filter((i) => i.status === "skipped").length;
          const domCards = panel.querySelectorAll(".ks-pub-song").length;
          window.testResult = {
            ok: b.items.length === 500 && idbFileCount === 0 && maxWindowFiles <= 75 && domCards <= 50 && b.items.every((i) => i.files.length === 0),
            scenario,
            itemCount: b.items.length,
            submitted,
            skipped,
            maxWindowFiles,
            idbFileCount,
            domCards,
            submissionsCount: resp.submissions.length,
          };
        })();
      }
      return;
    }

    if (scenario === "table-gate-and-late-xlsx") {
      if (b.paused && b.awaitingTableConfirm) {
        if (!lateTableInjected) {
          lateTableInjected = true;
          setTimeout(() => {
            void (async () => {
              const runBtn = panel.querySelector<HTMLButtonElement>(".ks-pub-run");
              const tableInput = panel.querySelector<HTMLInputElement>(".ks-pub-table-input");
              const pickBtn = panel.querySelector<HTMLButtonElement>(".ks-pub-table-bar button");
              const humanText = panel.querySelector(".ks-pub-human")?.textContent ?? "";
              const preState = await fetch("/__e2e/state").then((r) => r.json());
              const firstSummary = panel.querySelector<HTMLElement>(".ks-pub-song summary");
              firstSummary?.click();
              await new Promise((r) => setTimeout(r, 30));
              const preCardText = panel.querySelector(".ks-pub-song")?.textContent ?? "";
              const preGateChecks = {
                humanHasNotice: /尚未导入词曲表格/.test(humanText),
                confirmBtnReady: Boolean(runBtn && !runBtn.disabled && runBtn.textContent?.includes("确认无表格，直接开传")),
                tableBarUnlocked: Boolean(tableInput && !tableInput.disabled && pickBtn && !pickBtn.disabled),
                zeroSubBeforeTable: Array.isArray(preState.submissions) && preState.submissions.length === 0,
                preCardHasSlash:
                  preCardText.includes("词作者：/") &&
                  preCardText.includes("曲作者：/") &&
                  preCardText.includes("录音录像创作者：（空白跳过）"),
              };
              sessionStorage.setItem(gateCheckKey, JSON.stringify(preGateChecks));

              const rows: string[][] = [["歌曲名称", "歌手名", "词作者", "曲作者", "录音录像创作者"]];
              for (let i = 1; i <= 10; i++) {
                const ao = i % 2 === 1 ? "听见极光\\创作者A" : "";
                rows.push([`延迟曲${String(i).padStart(3, "0")}`, "测试歌手", "迟来词作者", "迟来曲作者", ao]);
              }
              const xlsxFile = buildMinimalXlsx(rows);
              const xlsxDrop = new Event("drop", { bubbles: true, cancelable: true });
              Object.defineProperty(xlsxDrop, "dataTransfer", {
                value: {
                  items: [{ kind: "file", type: "", webkitGetAsEntry: () => makeFakeEntry(xlsxFile.name, xlsxFile) }],
                  files: [],
                },
              });
              panel.querySelector(".ks-pub-table-bar")!.dispatchEvent(xlsxDrop);
            })();
          }, 120);
        }
        return;
      }
      if (b.phase !== "done") return;
    }

    if (scenario !== "table-gate-and-late-xlsx" && b.paused && b.awaitingTableConfirm) {
      if (!confirmingNoTable) {
        confirmingNoTable = true;
        setTimeout(() => clickPromptBtn("确认无表格，直接开传", () => { confirmingNoTable = false; }), 25);
      }
      return;
    }

    if (scenario === "manual-prompts") {
      const logRec = JSON.parse(sessionStorage.getItem(promptKey) || "{}");
      if (b.paused && b.phase === "review" && !logRec.handled0 && !handlingPrompt) {
        handlingPrompt = true;
        setTimeout(
          () =>
            clickPromptBtn("跳过当前首", () => {
              logRec.human0 = panel.querySelector(".ks-pub-human")?.textContent ?? "";
              logRec.meta0 = panel.querySelector(".ks-pub-batch-meta")?.textContent ?? "";
              logRec.handled0 = true;
              sessionStorage.setItem(promptKey, JSON.stringify(logRec));
            }),
          30,
        );
      } else if (
        b.paused &&
        (b.phase === "filling" || b.phase === "submitting") &&
        !logRec.handled1 &&
        !handlingPrompt
      ) {
        handlingPrompt = true;
        setTimeout(
          () =>
            clickPromptBtn("确认未提交，重填当前首", () => {
              logRec.human1 = panel.querySelector(".ks-pub-human")?.textContent ?? "";
              logRec.handled1 = true;
              sessionStorage.setItem(promptKey, JSON.stringify(logRec));
            }),
          30,
        );
      }
      if (b.phase !== "done") return;
    }

    if (scenario === "audio-fail" || scenario === "non-square-screenshot") {
      if (b.paused && b.phase === "filling") {
        finished = true;
        void (async () => {
          const resp = await fetch("/__e2e/state").then((r) => r.json());
          window.testResult = {
            ok:
              resp.submissions.length === 0 &&
              b.items[0]?.status === "failed" &&
              (scenario === "audio-fail"
                ? /音频/.test(b.message)
                : /640×640|正方形/.test(b.message)),
            scenario,
            message: b.message,
            submissions: resp.submissions,
            touched: resp.touched,
          };
        })();
      }
      return;
    }

    if (scenario === "manual-mode" && b.phase === "review" && !b.paused && humanAction && lastManualIndex !== b.index) {
      lastManualIndex = b.index;
      setTimeout(() => {
        if (currentBatch?.phase !== "review") return;
        const btns = [...document.querySelectorAll<HTMLButtonElement>(".form-footer button")];
        const cont = btns.find((btn) => btn.textContent?.trim() === "继续上传");
        assert(cont && !cont.disabled, "手动模式下继续上传按钮不可用");
        cont.click();
      }, 80);
      return;
    }

    if (b.paused && b.phase !== "done") {
      finished = true;
      window.testResult = {
        ok: false,
        scenario,
        notice,
        message: b.message,
        logs,
      };
      return;
    }

    if (b.phase === "done") {
      finished = true;
      void (async () => {
        const resp = await fetch("/__e2e/state").then((r) => r.json());
        if (scenario === "auto-batch") {
          const traces = (window as Window & { __ksPubDiag?: { xhrTrace?: Array<{ pathname: string; ts: number }> } })
            .__ksPubDiag?.xhrTrace ?? [];
          const firstLyricTrace = traces.find((t) => t.pathname.endsWith("/upload/lyric"));
          const firstAudioCheckTrace = traces.find((t) => t.pathname.endsWith("/upload/audio/check"));
          const parallelOk = Boolean(firstLyricTrace && firstAudioCheckTrace && firstLyricTrace.ts < firstAudioCheckTrace.ts);
          const ok =
            parallelOk &&
            b.items.length === 3 &&
            b.items.every((item) => item.status === "submitted") &&
            resp.submissions.length === 3 &&
            resp.submissions.every(
              (sub: Record<string, unknown>) =>
                sub.uploadType === 3 &&
                sub.actor === "姜南溪" &&
                sub.lyricist === "搞什么音乐\\山踏嵽" &&
                sub.composer === "搞什么音乐\\Leicha" &&
                sub.audiovisualOwner === "" &&
                typeof sub.thirdPartyPlayerScreenshotsKey === "string" &&
                sub.thirdPartyPlayerScreenshotsKey.length > 0 &&
                typeof sub.musicKey === "string" &&
                sub.musicKey.length > 0 &&
                typeof sub.lyricKey === "string" &&
                sub.lyricKey.length > 0 &&
                sub.sheetMusicKey === "" &&
                Array.isArray(sub.rightFileKeys) &&
                sub.rightFileKeys.length === 0,
            ) &&
            resp.submissions.map((s: Record<string, unknown>) => s.musicName).join("|") ===
              "一抹春妆赴春光|一抹春妆赴春光（0.8x）|一抹春妆赴春光（1.2x）" &&
            !resp.touched.sheetMusic &&
            !resp.touched.rights;
          window.testResult = {
            ok,
            parallelOk,
            scenario,
            submissions: resp.submissions,
            touched: resp.touched,
            message: b.message,
          };
          return;
        }
        if (scenario === "manual-mode") {
          window.testResult = {
            ok: b.items.length === 2 && b.items.every((i) => i.status === "submitted") && resp.submissions.length === 2,
            scenario,
            submissions: resp.submissions,
          };
          return;
        }
        if (scenario === "duplicate-skip") {
          window.testResult = {
            ok:
              b.items.length === 2 &&
              b.items[0]?.status === "skipped" &&
              b.items[1]?.status === "submitted" &&
              resp.touched.dupModalConfirm === true &&
              resp.submissions.length === 1 &&
              resp.submissions[0]?.musicName === "一抹春妆赴春光（0.8x）",
            scenario,
            dupModalConfirm: resp.touched.dupModalConfirm,
            statuses: b.items.map((i) => i.status),
            submissions: resp.submissions,
          };
          return;
        }
        if (scenario === "dual-zone-and-window") {
          const domCards = panel.querySelectorAll(".ks-pub-song").length;
          const pagerVisible = Boolean(panel.querySelector(".ks-pub-queue-pager"));
          const idbFileCount = await countIdbCachedFiles(batchKey());
          const allReleased = b.items.every((i) => i.status === "submitted" && i.files.length === 0);
          const creditsFromTable = resp.submissions.every(
            (s: Record<string, unknown>) => s.lyricist === "表词作者" && s.composer === "表曲作者",
          );
          window.testResult = {
            ok:
              b.items.length === 60 &&
              allReleased &&
              domCards <= 50 &&
              pagerVisible &&
              idbFileCount === 0 &&
              maxWindowFiles <= 75 &&
              resp.submissions.length === 60 &&
              creditsFromTable,
            scenario,
            itemCount: b.items.length,
            domCards,
            pagerVisible,
            idbFileCount,
            maxWindowFiles,
            submissionsCount: resp.submissions.length,
            creditsFromTable,
          };
          return;
        }
        if (scenario === "table-gate-and-late-xlsx") {
          const preGateChecks = JSON.parse(sessionStorage.getItem(gateCheckKey) || "{}");
          const firstCard = panel.querySelector(".ks-pub-song");
          if (firstCard && !(firstCard as HTMLDetailsElement).open) {
            firstCard.querySelector<HTMLElement>("summary")?.click();
            await new Promise((r) => setTimeout(r, 20));
          }
          const postCardText = firstCard?.textContent ?? "";
          const metaText = panel.querySelector(".ks-pub-batch-meta")?.textContent ?? "";
          const tableInfoText = panel.querySelector(".ks-pub-table-info")?.textContent ?? "";
          const subs = resp.submissions as Array<Record<string, unknown>>;
          const allUpdated =
            subs.length === 10 &&
            subs.every(
              (s, idx) =>
                s.lyricist === "迟来词作者" &&
                s.composer === "迟来曲作者" &&
                s.audiovisualOwner === (idx % 2 === 0 ? "听见极光\\创作者A" : ""),
            );
          const ok =
            b.items.length === 10 &&
            b.items.every((i) => i.status === "submitted") &&
            Boolean(preGateChecks.humanHasNotice) &&
            Boolean(preGateChecks.confirmBtnReady) &&
            Boolean(preGateChecks.tableBarUnlocked) &&
            Boolean(preGateChecks.zeroSubBeforeTable) &&
            Boolean(preGateChecks.preCardHasSlash) &&
            allUpdated &&
            postCardText.includes("迟来词作者") &&
            postCardText.includes("迟来曲作者") &&
            postCardText.includes("听见极光\\创作者A") &&
            tableInfoText.includes("含录音录像创作者 5 条") &&
            metaText.includes("含录音录像创作者 5 首") &&
            !metaText.includes("默认「/」") &&
            !metaText.includes("未命中表格");
          window.testResult = {
            ok,
            scenario,
            preGateChecks,
            submissionsCount: subs.length,
            sampleSub: subs[0],
            postCardText,
            tableInfoText,
            metaText,
          };
          return;
        }
        if (scenario === "manual-prompts") {
          const logRec = JSON.parse(sessionStorage.getItem(promptKey) || "{}");
          const normalItem = b.items.find((i) => i.job.musicName === "正常歌曲");
          const longItem = b.items.find((i) => i.job.musicName !== "正常歌曲");
          const ok =
            b.items.length === 2 &&
            normalItem?.status === "submitted" &&
            longItem?.status === "skipped" &&
            /超过30字/.test(logRec.human0 || "") &&
            /需精简/.test(logRec.human0 || "") &&
            /需人工/.test(logRec.meta0 || "") &&
            /限流|操作频繁/.test(logRec.human1 || "") &&
            resp.submissions.length === 1 &&
            resp.submissions[0]?.musicName === "正常歌曲";
          window.testResult = { ok, scenario, logRec, submissions: resp.submissions };
        }
      })();
    }
  });

  if (!isFirstLoad || scenario === "stress-500") return;

  if (scenario === "table-gate-and-late-xlsx") {
    const sharedShot = await makePngFile("base.png", 800, 800);
    const songDirs10 = Array.from({ length: 10 }, (_, idx) => {
      const song = `延迟曲${String(idx + 1).padStart(3, "0")}`;
      return makeFakeDir(`测试歌手-${song}`, [
        makeFakeEntry(`${song}.png`, new File([sharedShot], `${song}.png`, { type: "image/png" })),
        makeFakeEntry(`${song}.wav`, new File(["RIFF-fake-wav-audio-1234"], `${song}.wav`, { type: "audio/wav" })),
        makeFakeEntry(`${song}.txt`, new File(["纯粹歌词正文\n没有词曲头部\n"], `${song}.txt`, { type: "text/plain" })),
      ]);
    });
    const root10 = makeFakeDir("【快手】延迟表格10首", songDirs10);
    const matDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(matDrop, "dataTransfer", {
      value: { items: [{ kind: "file", type: "", webkitGetAsEntry: () => root10 }], files: [] },
    });
    panel.querySelector(".ks-pub-drop")!.dispatchEvent(matDrop);
    return;
  }

  if (scenario === "manual-prompts") {
    const longSong = "Very Long English Song Name Exceeding Thirty Characters";
    const sDirs: unknown[] = [];
    for (const song of [longSong, "正常歌曲"]) {
      const shot = await makePngFile(`${song}.png`, 800, 800);
      const wav = new File(["RIFF-fake-wav-audio-123456"], `${song}.wav`, { type: "audio/wav" });
      const txt = new File([LYRICS], `${song}.txt`, { type: "text/plain" });
      sDirs.push(makeFakeDir(`姜南溪-${song}`, [makeFakeEntry(shot.name, shot), makeFakeEntry(wav.name, wav), makeFakeEntry(txt.name, txt)]));
    }
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { items: [{ kind: "file", type: "", webkitGetAsEntry: () => makeFakeDir("【快手】物料", sDirs) }], files: [] },
    });
    panel.querySelector(".ks-pub-drop")!.dispatchEvent(drop);
    return;
  }

  if (scenario === "dual-zone-and-window") {
    const tableZone = panel.querySelector(".ks-pub-table-bar")!;
    // 1) 误拖文件夹到表格区：绝不递归目录，立即提示错误
    let dirRecursed = false;
    const guardDir = {
      name: "误拖物料目录",
      isDirectory: true,
      isFile: false,
      createReader: () => {
        dirRecursed = true;
        return { readEntries: (cb: (entries: unknown[]) => void) => cb([]) };
      },
    };
    const badDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(badDrop, "dataTransfer", {
      value: { items: [{ kind: "file", type: "", webkitGetAsEntry: () => guardDir }], files: [] },
    });
    tableZone.dispatchEvent(badDrop);
    await new Promise((r) => setTimeout(r, 50));
    assert(!dirRecursed, "表格区误拖目录时不应递归遍历");
    assert(
      /请仅拖入 \.xlsx 文件/.test(panel.querySelector(".ks-pub-logline.err")?.textContent ?? ""),
      "表格区误拖目录未提示正确引导",
    );

    // 2) 向表格区独立拖入 60 首 .xlsx
    const rows: string[][] = [["歌曲名称", "歌手名", "词作者", "曲作者"]];
    const sharedShot = await makePngFile("base.png", 800, 800);
    const songs60: string[] = [];
    for (let i = 1; i <= 60; i++) {
      const song = `批量曲${String(i).padStart(3, "0")}`;
      songs60.push(song);
      rows.push([song, "测试歌手", "表词作者", "表曲作者"]);
    }
    const xlsxFile = buildMinimalXlsx(rows);
    const xlsxDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(xlsxDrop, "dataTransfer", {
      value: { items: [{ kind: "file", type: "", webkitGetAsEntry: () => makeFakeEntry(xlsxFile.name, xlsxFile) }], files: [] },
    });
    tableZone.dispatchEvent(xlsxDrop);
    for (let t = 0; t < 40; t++) {
      if ((panel.querySelector(".ks-pub-table-info")?.textContent ?? "").includes("60 条")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert(
      (panel.querySelector(".ks-pub-table-info")?.textContent ?? "").includes("60 条"),
      "表格区未能独立解析 60 条 .xlsx",
    );

    // 3) 向物料区拖入 60 首无歌词署名的目录，检验分页与即传即释
    const songDirs60 = songs60.map((song) =>
      makeFakeDir(`测试歌手-${song}`, [
        makeFakeEntry(`${song}.png`, new File([sharedShot], `${song}.png`, { type: "image/png" })),
        makeFakeEntry(`${song}.wav`, new File(["RIFF-fake-wav-audio-1234"], `${song}.wav`, { type: "audio/wav" })),
        makeFakeEntry(`${song}.txt`, new File(["纯粹歌词正文\n没有词曲头部\n"], `${song}.txt`, { type: "text/plain" })),
      ]),
    );
    const root60 = makeFakeDir("【快手】60首批", songDirs60);
    const matDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(matDrop, "dataTransfer", {
      value: { items: [{ kind: "file", type: "", webkitGetAsEntry: () => root60 }], files: [] },
    });
    panel.querySelector(".ks-pub-drop")!.dispatchEvent(matDrop);
    return;
  }

  // 构造虚拟文件夹并触发 drop 导入
  const songs =
    scenario === "auto-batch"
      ? ["一抹春妆赴春光", "一抹春妆赴春光（0.8x）", "一抹春妆赴春光（1.2x）"]
      : scenario === "audio-fail" || scenario === "non-square-screenshot"
        ? ["一抹春妆赴春光"]
        : ["一抹春妆赴春光", "一抹春妆赴春光（0.8x）"];

  const songDirs = [];
  for (const song of songs) {
    const shotDims = scenario === "non-square-screenshot" ? [800, 600] : [800, 800];
    const shot = await makePngFile(`${song}.png`, shotDims[0]!, shotDims[1]!);
    const cover = await makePngFile("封面.jpg", 1440, 1440);
    const wav = new File(["RIFF-fake-wav-audio-content-123456"], `${song}.wav`, { type: "audio/wav" });
    const txt = new File([LYRICS], `${song}.txt`, { type: "text/plain" });
    songDirs.push(
      makeFakeDir(`姜南溪-${song}`, [
        makeFakeEntry(shot.name, shot),
        makeFakeEntry(cover.name, cover),
        makeFakeEntry(wav.name, wav),
        makeFakeEntry(txt.name, txt),
      ]),
    );
  }
  const root = makeFakeDir("【快手】物料", songDirs);
  const dropItems = [{ kind: "file", type: "", webkitGetAsEntry: () => root }];
  const drop = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drop, "dataTransfer", {
    value: { items: dropItems, files: [] },
  });
  panel.querySelector(".ks-pub-drop")!.dispatchEvent(drop);
  dropItems.length = 0;
}

void main().catch((error) => {
  window.testResult = { ok: false, scenario, error: String(error) };
});
