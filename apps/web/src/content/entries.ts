import type { Course, ReadingSelection } from "@solvemate/contracts";
import type { ContentFile, CourseInfo } from "./contracts";

interface ContentEntry {
  id: string;
  title: string;
  description: string;
  kind: ReadingSelection["kind"];
  selection?: ReadingSelection;
}

export function officialEntryId(
  selection: Pick<ReadingSelection, "courseId" | "kind" | "itemId">,
) {
  return `${selection.courseId}:textbooks:${selection.itemId}`;
}

/** 同一课程包中的学习资料展示，阅读目标取当前本地版本。 */
export function contentEntries(
  info: CourseInfo,
  local?: Course,
  files: ContentFile[] = [],
): ContentEntry[] {
  const entries: ContentEntry[] = [];
  for (const book of local?.textbooks ?? []) {
    entries.push({
      id: officialEntryId({
        courseId: info.id,
        kind: "textbooks",
        itemId: book.id,
      }),
      title: book.title,
      description: book.description || info.description,
      kind: "textbooks",
      selection: {
        courseId: info.id,
        version: local!.version,
        kind: "textbooks",
        itemId: book.id,
        ...(book.pdf ? { pageNumber: 1 } : {}),
      },
    });
  }
  if (!local) {
    for (const file of files.filter((file) => file.kind === "textbook"))
      entries.push({
        id: officialEntryId({
          courseId: info.id,
          kind: "textbooks",
          itemId: file.id,
        }),
        title: file.path.split("/").at(-1)!,
        description: info.description,
        kind: "textbooks",
      });
  }
  return entries;
}
