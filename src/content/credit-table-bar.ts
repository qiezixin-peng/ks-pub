// credit-table-bar.ts — 侧栏词曲表格（.xlsx）状态栏与独立导入/清除控件（持久化于 IndexedDB）。
import { parseCreditTableFiles, type CreditTableIndex } from "../lib/credit-table";
import { clearCreditTable, loadCreditTable, saveCreditTable } from "./batch-store";

export interface CreditTableBar {
  root: HTMLElement;
  setTable: (table: CreditTableIndex | null) => void;
  setDisabled: (disabled: boolean) => void;
  loadSaved: () => Promise<CreditTableIndex | null>;
  importTableFiles: (files: File[]) => Promise<CreditTableIndex>;
}

export function createCreditTableBar(opts: {
  onChange: (table: CreditTableIndex | null) => void;
  onError: (msg: string) => void;
  isBusy: () => boolean;
}): CreditTableBar {
  const root = document.createElement("div");
  root.className = "ks-pub-table-bar";

  const info = document.createElement("div");
  info.className = "ks-pub-table-info";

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
  pickBtn.textContent = "导入表格 (.xlsx)";

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "ks-pub-next";
  clearBtn.textContent = "清除表格";
  clearBtn.hidden = true;

  actions.append(pickBtn, clearBtn, fileInput);
  root.append(info, actions);

  let current: CreditTableIndex | null = null;

  const paintTable = (table: CreditTableIndex | null) => {
    current = table;
    if (table) {
      const names = table.fileNames.join("、");
      info.textContent = `词曲表格：${names}（${table.rowCount} 条）`;
      info.title = `${names}（${table.rowCount} 条）；优先使用表格词曲，缺项回退 txt，再缺失填 /`;
      clearBtn.hidden = false;
    } else {
      info.textContent = "词曲表格：未导入（回退歌词 txt，缺项填 /）";
      info.title = "可点击右侧导入 .xlsx 表格，或将表格与物料文件夹一同拖入";
      clearBtn.hidden = true;
    }
  };

  const setTable = (table: CreditTableIndex | null) => {
    paintTable(table);
    opts.onChange(table);
  };

  const setDisabled = (disabled: boolean) => {
    pickBtn.disabled = disabled;
    clearBtn.disabled = disabled || !current;
    fileInput.disabled = disabled;
  };

  const importTableFiles = async (files: File[]): Promise<CreditTableIndex> => {
    info.textContent = "正在解析词曲表格…";
    const parsed = await parseCreditTableFiles(files);
    await saveCreditTable(parsed);
    setTable(parsed);
    return parsed;
  };

  const loadSaved = async (): Promise<CreditTableIndex | null> => {
    try {
      const saved = await loadCreditTable();
      setTable(saved);
      return saved;
    } catch {
      setTable(null);
      return null;
    }
  };

  pickBtn.onclick = () => {
    if (opts.isBusy()) return;
    fileInput.click();
  };

  fileInput.addEventListener("change", () => {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = "";
    if (!files.length) return;
    void importTableFiles(files).catch((error) => {
      setTable(current);
      opts.onError(error instanceof Error ? error.message : String(error));
    });
  });

  clearBtn.onclick = () => {
    if (opts.isBusy()) return;
    void clearCreditTable()
      .then(() => setTable(null))
      .catch((error) => opts.onError(error instanceof Error ? error.message : String(error)));
  };

  paintTable(null);
  return { root, setTable, setDisabled, loadSaved, importTableFiles };
}
