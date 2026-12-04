import type {
  AppData,
  ConversationDraft,
  ChatFile,
} from "@solvemate/contracts";
import { assertMetadata } from "@solvemate/contracts";
import { MAX_READING_REFERENCES } from "../reading/reference";

export const emptyConversationDraft: ConversationDraft = {
  text: "",
  references: [],
};

export const conversationDraftKey = (id: string) => `conversation:${id}`;

export function conversationDraft(
  value: ConversationDraft | string | undefined,
): ConversationDraft {
  return typeof value === "string"
    ? { text: value, references: [] }
    : (value ?? emptyConversationDraft);
}

export function hasConversationDraft(draft: ConversationDraft) {
  return (
    !!draft.text.trim() ||
    draft.references.length > 0 ||
    !!draft.imageIds?.length ||
    !!draft.files?.length
  );
}

/** 废弃的编辑范围、无返回入口的测试范围，其输入迁回机器人共用对话。 */
export function recoverSkillChatDrafts(data: AppData): AppData {
  const skills = new Set([
    ...(data.questionResearch?.skills.map(({ id }) => id) ?? []),
    ...Object.keys(data.skillDrafts ?? {}),
  ]);
  const returnable = new Set(
    data.conversations
      .filter(
        (item) =>
          item.status !== "deleted" && item.research?.kind === "skill-trial",
      )
      .map((item) => item.research!.skillId),
  );
  const retired = Object.keys(data.drafts ?? {}).filter((key) => {
    const match = /^skill:(.+):(skill-authoring|skill-trial)$/.exec(key);
    return (
      match &&
      (match[2] === "skill-authoring" ||
        !skills.has(match[1]) ||
        !returnable.has(match[1]))
    );
  });
  if (!retired.length) return data;
  const drafts = { ...data.drafts };
  const target = conversationDraft(drafts["robot:workspace"]);
  const savedDrafts = [...(target.savedDrafts ?? [])];
  for (const key of retired.sort()) {
    const { savedDrafts: previous = [], ...input } = conversationDraft(
      drafts[key],
    );
    savedDrafts.push(...previous, input);
    delete drafts[key];
  }
  // 不覆盖正在输入的文字；每一份原草稿单独恢复，保留相同文字但附件不同的输入。
  drafts["robot:workspace"] = { ...target, savedDrafts };
  return { ...data, drafts };
}

export function storeConversationDraft(
  data: AppData,
  key: string,
  draft: ConversationDraft,
): AppData {
  const retained =
    hasConversationDraft(draft) ||
    draft.research !== undefined ||
    !!draft.savedDrafts?.length;
  if (!retained && data.drafts?.[key] === undefined) return data;
  const drafts = { ...data.drafts };
  if (retained) drafts[key] = draft;
  else delete drafts[key];
  return { ...data, drafts };
}

export function consumeConversationDraft(
  draft: ConversationDraft,
  text: string,
  ids: ReadonlySet<string>,
  sentImages: readonly string[] = [],
  sentFiles: readonly ChatFile[] = [],
): ConversationDraft {
  const files =
    draft.files?.filter(
      (file) => !sentFiles.some((sent) => sent.id === file.id),
    ) ?? [];
  const remainingText = draft.text.trim() === text.trim() ? "" : draft.text;
  const references = draft.references.filter(({ id }) => !ids.has(id));
  const imageIds =
    draft.imageIds?.filter((id) => !sentImages.includes(id)) ?? [];
  return remainingText === draft.text &&
    references.length === draft.references.length &&
    files.length === (draft.files?.length ?? 0) &&
    imageIds.length === (draft.imageIds?.length ?? 0)
    ? draft
    : {
        ...(draft.research !== undefined ? { research: draft.research } : {}),
        ...(draft.savedDrafts?.length
          ? { savedDrafts: draft.savedDrafts }
          : {}),
        text: remainingText,
        references,
        ...(files.length ? { files } : {}),
        ...(imageIds.length ? { imageIds } : {}),
      };
}

export function isConversationDraft(
  value: unknown,
): value is ConversationDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as ConversationDraft;
  if (
    typeof draft.text !== "string" ||
    draft.text.length > 10000 ||
    !Array.isArray(draft.references) ||
    draft.references.length > MAX_READING_REFERENCES
  )
    return false;
  if (draft.files !== undefined) {
    try {
      assertMetadata("ChatFiles", draft.files);
    } catch {
      return false;
    }
    if (new Set(draft.files.map((f) => f.id)).size !== draft.files.length)
      return false;
  }
  try {
    if (draft.research)
      assertMetadata("QuestionResearchContext", draft.research);
    if (draft.readingContext)
      assertMetadata("ReadingReference", draft.readingContext);
    if (
      draft.savedDrafts &&
      (!Array.isArray(draft.savedDrafts) ||
        draft.savedDrafts.some(
          (item) => "savedDrafts" in item || !isConversationDraft(item),
        ))
    )
      return false;
  } catch {
    return false;
  }
  const ids = new Set<string>();
  if (draft.imageIds !== undefined) {
    try {
      assertMetadata("ChatImageIds", draft.imageIds);
    } catch {
      return false;
    }
  }
  let length = 0;
  for (const entry of draft.references) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !entry.id ||
      ids.has(entry.id)
    )
      return false;
    ids.add(entry.id);
    try {
      assertMetadata("ReadingReference", entry.reference);
    } catch {
      return false;
    }
    length += entry.reference.content.length;
  }
  return length <= 100000;
}

/** 恢复暂存草稿时交换当前内容，任何一份尚未发送的内容都不会被覆盖。 */
export function restoreSavedDraft(draft: ConversationDraft): ConversationDraft {
  const { savedDrafts = [], ...current } = draft;
  const restored = savedDrafts.at(-1);
  if (!restored) return draft;
  const remaining = savedDrafts.slice(0, -1);
  if (hasConversationDraft(current)) remaining.unshift(current);
  return {
    ...restored,
    ...(remaining.length ? { savedDrafts: remaining } : {}),
  };
}
