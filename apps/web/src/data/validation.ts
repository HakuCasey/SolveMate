import {
  aiMetadataSchema,
  appRecordFormat,
  assertMetadata,
  conversationMetadata,
  type AppData,
  assertUserData,
} from "@solvemate/contracts";
import { isMessage } from "./legacy-validation";
import { assertNoteLibrary } from "../state/notes";

/** 新格式只校验一套共享对象；旧字段由迁移入口处理，不参与运行时解析。 */
export function assertAppData(value: unknown): asserts value is AppData {
  if (
    !value ||
    typeof value !== "object" ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== appRecordFormat
  )
    throw new Error("Local data has an unsupported schema version.");
  const data = value as AppData;
  const skillIds = data.questionResearch?.skills?.map((tool) => tool.id) ?? [];
  if (new Set(skillIds).size !== skillIds.length)
    throw new Error("Teaching skills contain duplicate IDs.");
  if (data.noteLibrary !== undefined) assertNoteLibrary(data.noteLibrary);
  if (data.subjects !== undefined) {
    if (
      !Array.isArray(data.subjects) ||
      data.subjects.some(
        (item) =>
          !item ||
          typeof item.id !== "string" ||
          !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.id) ||
          typeof item.title !== "string" ||
          !item.title.trim() ||
          [...item.title].length > 40 ||
          typeof item.deleted !== "boolean" ||
          (item.materialsDeleted !== undefined &&
            typeof item.materialsDeleted !== "boolean") ||
          (item.materialsDeleted === true && !item.deleted),
      ) ||
      new Set(data.subjects.map((item) => item.id)).size !==
        data.subjects.length
    )
      throw new Error("Local subject metadata is invalid.");
  }
  if (!Array.isArray(data.robots) || !Array.isArray(data.conversations))
    throw new Error("Local data is incomplete.");
  // 保存和读取使用共享结构校验；引用能否定位由使用处按当前格式判断。
  assertMetadata("ReadingSelection", data.selection);
  if (data.materialSelection)
    assertMetadata("MaterialLocation", data.materialSelection);
  for (const robot of data.robots) assertMetadata("Robot", robot);
  for (const conversation of data.conversations) {
    conversationMetadata(conversation);
    const allowed = new Set([
      ...Object.keys(aiMetadataSchema.$defs.ConversationMetadata.properties),
      "binding",
      "bindings",
      "turns",
      "messages",
      "example",
    ]);
    if (Object.keys(conversation).some((key) => !allowed.has(key)))
      throw new Error("Conversation contains unsupported metadata fields.");
    if (
      !Array.isArray(conversation.messages) ||
      !conversation.messages.every(isMessage) ||
      !Array.isArray(conversation.turns)
    )
      throw new Error("Conversation records are invalid.");
    for (const turn of conversation.turns) assertMetadata("SessionTurn", turn);
  }
  const robotIds = data.robots.map((item) => item.id),
    ids = data.conversations.map((item) => item.id);
  const settings = data.settings;
  if (
    new Set(robotIds).size !== robotIds.length ||
    new Set(ids).size !== ids.length ||
    (data.defaultRobotId !== null && !robotIds.includes(data.defaultRobotId)) ||
    !settings ||
    !Number.isInteger(settings.fontSize) ||
    settings.fontSize < 12 ||
    settings.fontSize > 21 ||
    !["light", "dark"].includes(settings.appearance) ||
    (settings.notePaper !== undefined &&
      !["default", "grass"].includes(settings.notePaper)) ||
    typeof settings.globalModel !== "string" ||
    (settings.readingPaneRatio !== undefined &&
      (!Number.isFinite(settings.readingPaneRatio) ||
        settings.readingPaneRatio <= 0 ||
        settings.readingPaneRatio >= 1))
  )
    throw new Error("Local data has invalid settings or duplicate IDs.");
  assertUserData(value);
}
