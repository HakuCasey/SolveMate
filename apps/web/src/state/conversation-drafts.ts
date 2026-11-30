import type { AppData, ConversationDraft } from "@solvemate/contracts";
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
  return !!draft.text.trim() || draft.references.length > 0;
}

export function storeConversationDraft(
  data: AppData,
  key: string,
  draft: ConversationDraft,
): AppData {
  if (!hasConversationDraft(draft) && data.drafts?.[key] === undefined)
    return data;
  const drafts = { ...data.drafts };
  if (hasConversationDraft(draft)) drafts[key] = draft;
  else delete drafts[key];
  return { ...data, drafts };
}

export function consumeConversationDraft(
  draft: ConversationDraft,
  text: string,
  ids: ReadonlySet<string>,
): ConversationDraft {
  const remainingText = draft.text.trim() === text.trim() ? "" : draft.text;
  const references = draft.references.filter(({ id }) => !ids.has(id));
  return remainingText === draft.text &&
    references.length === draft.references.length
    ? draft
    : { text: remainingText, references };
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
  const ids = new Set<string>();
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
