import type { NoteLibrary } from "@solvemate/contracts";
import bundled from "../../../../packages/contracts/builtin-content.generated.json";

/** 首次安装使用共享内容目录；已有用户数据的发放和升级由本机服务处理。 */
export function createInitialNotes(): NoteLibrary {
  return {
    notebooks: [{ id: "notebook-unclassified", title: "未分类", revision: 1 }],
    notes: structuredClone(
      bundled.filter((item) => item.kind === "notes").map((item) => item.value),
    ) as unknown as NoteLibrary["notes"],
    customTags: [],
  };
}
