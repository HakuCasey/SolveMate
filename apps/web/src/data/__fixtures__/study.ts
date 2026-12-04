import type { Note } from "@solvemate/contracts";
import { createInitialData } from "../catalog";
import { migrateAiMetadata } from "../migrate-ai-metadata";
import presets from "../seed-data.json";
import records from "./learning-records.json";

export function createStudyFixture() {
  const data = createInitialData();
  // 历史对话夹具明确包含这位已退出安装预置的机器人，不依赖安装默认数量。
  const robots = [
    ...presets.robots,
    { ...presets.robots[0], id: "c-language-teacher", name: "C 语言教师" },
  ];
  const history = migrateAiMetadata({
    ...data,
    schemaVersion: 1,
    robots,
    conversations: records.conversations,
  });
  for (const session of history.conversations) {
    if (session.selection) session.selection.version = data.selection.version;
  }
  data.robots = history.robots;
  data.conversations = history.conversations;
  data.noteLibrary!.notebooks.unshift(
    ...records.notebooks.map((item) => ({ ...item, revision: 1 })),
  );
  data.noteLibrary!.notes = structuredClone(records.notes) as Note[];
  return data;
}
