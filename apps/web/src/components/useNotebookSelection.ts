import { useState } from "react";

const storageKey = "solvemate:notebook-selection";

/** 当前窗口只记住选中的笔记本编号，刷新时用最新的笔记本列表解析。 */
export function useNotebookSelection() {
  const [id, setId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(storageKey);
    } catch {
      return null;
    }
  });

  function select(notebookId: string) {
    setId(notebookId);
    try {
      sessionStorage.setItem(storageKey, notebookId);
    } catch {
      // 会话存储不可用时，当前窗口仍可切换笔记本。
    }
  }

  return [id, select] as const;
}
