// credit-table-bar.ts — 接口①：独立词曲表格（.xlsx）拖放与选择区（持久化于 IndexedDB，换批可复用）。
import { LEGACY_XLS_EXT, TABLE_EXT, parseCreditTableFiles, type CreditTableIndex } from "../lib/credit-table";
import { clearCreditTable, loadCreditTable, saveCreditTable } from "./batch-store";
import { captureDropSource, readTopLevelDropFiles, yieldScanTurn } from "./drop-files";

export interface CreditTableBar {
  root: HTMLElement;
  setTable: (table: CreditTableIndex | null, source?: "restore" | "user") => void;
  setDisabled: (disabled: boolean) => void;
  loadSaved: () => Promise<CreditTableIndex | null>;
  importTableFiles: (files: File[]) => Promise<CreditTableIndex>;
}

export function createCreditTableBar(opts: {
  onChange: (table: CreditTableIndex | null, source: "restore" | "user") => void;
  onError: (msg: string) => void;
  isBusy: () => boolean;
}): CreditTableBar {
  const root = document.createElement("div");
  root.className = "ks-pub-table-bar";

  const mainCol = document.createElement("div");
  mainCol.className = "ks-pub-table-main";

  const title = document.createElement("div");
  title.className = "ks-pub-table-title";
  title.textContent = "① 词曲表格（.xlsx，支持与物料同时导入）";

  const info = document.createElement("div");
  info.className = "ks-pub-table-info";

  mainCol.append(title, info);

  const actions = document.createElement("div");
  actions.className = "ks-pub-table-actions";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".xlsx";
  fileInput.multiple = true;
  fileInput.className = "ks-pub-table-input";

  const pickBtn = document.createElement("button");
  pickBtn.type = "button";
  pickBtn.className = "ks-pub-next";
  pickBtn.textContent = "导入表格";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "ks-pub-next";
  clearBtn.textContent = "清除";
  clearBtn.hidden = true;

  actions.append(pickBtn, clearBtn, fileInput);
  root.append(mainCol, actions);

  let current: CreditTableIndex | null = null;
  let disabledState = false;
  let parsing = false;

  const paintTable = (table: CreditTableIndex | null) => {
    current = table;
    if (table) {
      const names = table.fileNames.join("、");
      const aoPart =
        table.hasAudiovisualOwnerCol === true
          ? `，含录音录像创作者 ${table.audiovisualOwnerRowCount ?? 0} 条`
          : table.hasAudiovisualOwnerCol === false
            ? "，不含录音录像创作者列"
            : "";
      info.textContent = `已载入：${names}（${table.rowCount} 条${aoPart}，可拖入替换）`;
      info.title = `${names}（${table.rowCount} 条${aoPart}）；优先使用表格词曲与录音录像创作者，缺项回退 txt/空白`;
      pickBtn.textContent = "替换表格";
      clearBtn.hidden = false;
      clearBtn.disabled = disabledState;
    } else {
      info.textContent = "未导表（将回退歌词 txt，缺项填 /）；拖拽 .xlsx 到此处";
      info.title = "仅接收 .xlsx 表格文件；物料文件夹请拖入下方「② 物料文件夹」区";
      pickBtn.textContent = "导入表格";
      clearBtn.hidden = true;
    }
  };

  const setTable = (table: CreditTableIndex | null, source: "restore" | "user" = "user") => {
    paintTable(table);
    opts.onChange(table, source);
  };

  const setDisabled = (disabled: boolean) => {
    disabledState = disabled;
    pickBtn.disabled = disabled || parsing;
    clearBtn.disabled = disabled || parsing || !current;
    fileInput.disabled = disabled || parsing;
    root.classList.toggle("is-disabled", disabled);
  };

  const importTableFiles = async (files: File[]): Promise<CreditTableIndex> => {
    if (parsing) throw new Error("正在解析词曲表格，请稍候…");
    parsing = true;
    setDisabled(disabledState);
    info.textContent = "正在解析词曲表格…";
    try {
      await yieldScanTurn();
      const parsed = await parseCreditTableFiles(files);
      await saveCreditTable(parsed);
      setTable(parsed, "user");
      return parsed;
    } finally {
      parsing = false;
      setDisabled(disabledState);
    }
  };

  const loadSaved = async (): Promise<CreditTableIndex | null> => {
    try {
      const saved = await loadCreditTable();
      setTable(saved, "restore");
      return saved;
    } catch {
      setTable(null, "restore");
      return null;
    }
  };

  const handleDropError = (error: unknown) => {
    paintTable(current);
    opts.onError(error instanceof Error ? error.message : String(error));
  };

  for (const name of ["dragenter", "dragover"]) {
    root.addEventListener(name, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (disabledState || opts.isBusy() || parsing) return;
      const dt = (e as DragEvent).dataTransfer;
      if (dt) dt.dropEffect = "copy";
      root.classList.add("is-dragover");
    });
  }

  root.addEventListener("dragleave", (e) => {
    e.stopPropagation();
    const related = (e as DragEvent).relatedTarget as Node | null;
    if (!related || !root.contains(related)) root.classList.remove("is-dragover");
  });

  root.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    root.classList.remove("is-dragover");
    if (disabledState || opts.isBusy()) {
      opts.onError("当前正在向平台上传/提交中，请先点击「暂停」后再导入或替换表格。");
      return;
    }
    if (parsing) {
      opts.onError("正在解析词曲表格，请稍候…");
      return;
    }
    const data = (e as DragEvent).dataTransfer;
    if (!data) return;
    const captured = captureDropSource(data);
    void readTopLevelDropFiles(captured)
      .then(async ({ files, hasDirectory }) => {
        const xlsx = files.filter((file) => TABLE_EXT.test(file.name));
        if (xlsx.length) {
          await importTableFiles(xlsx);
          return;
        }
        const legacy = files.filter((file) => LEGACY_XLS_EXT.test(file.name) && !TABLE_EXT.test(file.name));
        if (legacy.length) {
          throw new Error(`「${legacy[0]!.name}」为旧版 .xls 格式，请用 Excel / WPS 另存为 .xlsx 后再导入`);
        }
        if (hasDirectory) {
          throw new Error("这里是词曲表格区，请仅拖入 .xlsx 文件；物料文件夹请拖入下方「② 物料文件夹」区");
        }
        throw new Error("词曲表格区仅支持 .xlsx 表格文件");
      })
      .catch(handleDropError);
  });

  pickBtn.onclick = () => {
    if (disabledState || opts.isBusy() || parsing) return;
    fileInput.click();
  };

  fileInput.addEventListener("change", () => {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = "";
    if (!files.length) return;
    if (disabledState || opts.isBusy()) {
      opts.onError("当前正在向平台上传/提交中，请先点击「暂停」后再导入或替换表格。");
      return;
    }
    void importTableFiles(files).catch(handleDropError);
  });

  clearBtn.onclick = () => {
    if (disabledState || opts.isBusy() || parsing) return;
    void clearCreditTable()
      .then(() => setTable(null, "user"))
      .catch((error) => opts.onError(error instanceof Error ? error.message : String(error)));
  };

  paintTable(null);
  return { root, setTable, setDisabled, loadSaved, importTableFiles };
}
