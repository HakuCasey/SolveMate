import type {
  AppData,
  Course,
  CourseId,
  CurrentContent,
  ReadingSelection,
} from "@solvemate/contracts";
import calculusMarkdown from "../../../../data/calculus/textbooks/primer.md?raw";
import calculusLearning from "../../../../data/calculus/memory/learning-points.json";
import calculusDiscussion from "../../../../data/calculus/memory/discussion-points.json";
import cMarkdown from "../../../../data/c-language/textbooks/primer.md?raw";
import cLearning from "../../../../data/c-language/memory/learning-points.json";
import cDiscussion from "../../../../data/c-language/memory/discussion-points.json";
import seedData from "./seed-data.json";
import { bundledTextbookPdf } from "./textbook-pdfs";
import { parseTextbook } from "./textbooks";
import { requireReadingLocation } from "../reading/reference";
import { migrateAiMetadata } from "./migrate-ai-metadata";
import { initializeNotes } from "../state/notes";
import { createInitialNotes } from "./initial-notes";

// 通用机器人的指令同时用于新建机器人，保持通用要求一致。
export const defaultTeacherPrompt = seedData.robots.find(
  (robot) => robot.id === "scholar",
)!.prompt;

// 数据随首版应用一起构建，应用缓存完成后不再依赖内容服务器读取这些示例。
export const courses: Course[] = [
  {
    id: "calculus",
    title: "高等数学",
    version: "example-1",
    textbooks: [
      {
        ...parseTextbook("B001", calculusMarkdown),
        pdf: bundledTextbookPdf("B001")!.metadata,
      },
    ],
    memory: {
      learningPoints: calculusLearning.points,
      discussionPoints: calculusDiscussion.points,
    },
  },
  {
    id: "c-language",
    title: "C 语言",
    version: "example-1",
    textbooks: [
      {
        ...parseTextbook("CB001", cMarkdown),
        pdf: bundledTextbookPdf("CB001")!.metadata,
      },
    ],
    memory: {
      learningPoints: cLearning.points,
      discussionPoints: cDiscussion.points,
    },
  },
];

export function getCourse(
  id: CourseId,
  version?: string,
  available = courses,
): Course {
  const course = available.find(
    (item) => item.id === id && (!version || item.version === version),
  );
  if (!course) throw new Error(`Course was not found: ${id}`);
  return course;
}

/** 读取失败时的空白工作区；不包含仅供首次安装的用户内容。 */
export function createEmptyData(): AppData {
  const data: unknown = {
    schemaVersion: 1,
    robotCatalogVersion: 1,
    robots: seedData.robots,
    defaultRobotId: "scholar",
    conversations: [],
    settings: {
      fontSize: 12,
      appearance:
        typeof matchMedia === "function" &&
        matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light",
      globalModel: "",
    },
    selection: {
      courseId: "calculus",
      kind: "textbooks",
      itemId: "B001",
      pageNumber: 1,
      chapterIndex: 0,
    },
  };
  const initial = migrateAiMetadata(data);
  initial.selection.version = "example-1";
  return initializeNotes(initial);
}

/** 只有确认本机尚未初始化时，才写入安装示例。 */
export function createInitialData(): AppData {
  return { ...createEmptyData(), noteLibrary: createInitialNotes() };
}

export function getCurrentContent(
  selection: ReadingSelection,
  available = courses,
): CurrentContent {
  requireReadingLocation(selection);
  const course = getCourse(selection.courseId, selection.version, available);
  const book = course.textbooks.find((item) => item.id === selection.itemId);
  if (!book?.pdf)
    throw new Error(`Textbook PDF was not found: ${selection.itemId}`);
  const pageNumber = selection.pageNumber!;
  const page = book.pdf.pages[pageNumber - 1];
  if (page === undefined)
    throw new Error(`Textbook page was not found: ${pageNumber}`);
  return {
    id: `${book.id}:page:${pageNumber}`,
    courseId: course.id,
    kind: "textbooks",
    title: `第 ${pageNumber} 页`,
    topic: book.title,
    content: page,
  };
}

/** 恢复前检查内容引用，失效记录交由读取失败界面处理，避免进入页面后抛错。 */
export function validateContentReferences(
  data: AppData,
  available = courses,
): void {
  getCurrentContent(data.selection, available);
  for (const conversation of data.conversations) {
    if (conversation.selection)
      getCurrentContent(conversation.selection, available);
  }
}
