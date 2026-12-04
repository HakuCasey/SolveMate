import type { NoteLibrary } from "@solvemate/contracts";
import content from "./svm-note.md?raw";

/** 仅供首次安装；旧笔记库补结构时不重新添加示例。 */
export function createInitialNotes(): NoteLibrary {
  return {
    notebooks: [{ id: "notebook-unclassified", title: "未分类", revision: 1 }],
    notes: [
      {
        id: "builtin-note-svm",
        notebookId: "notebook-unclassified",
        title: "支持向量机：从间隔到分类",
        content,
        tagIds: [],
        revision: 1,
        createdAt: null,
        updatedAt: null,
        origins: [],
      },
    ],
    customTags: [],
  };
}
