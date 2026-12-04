import { expect, it } from "vitest";
import {
  consumeConversationDraft,
  isConversationDraft,
  restoreSavedDraft,
  storeConversationDraft,
} from "./conversation-drafts";
import { createInitialData } from "../data/catalog";

it("发送后保留暂存草稿与技能选择，恢复时不覆盖后来输入", () => {
  const saved = {
    text: "原草稿",
    references: [],
    files: [{ id: "a".repeat(32), name: "原附件.txt", size: 1 }],
  };
  const draft = {
    text: "取回的消息",
    references: [],
    research: null,
    readingContext: null,
    savedDrafts: [saved],
  };
  const sent = consumeConversationDraft(draft, draft.text, new Set());
  expect(sent).toEqual({
    text: "",
    references: [],
    research: null,
    savedDrafts: [saved],
  });
  expect(
    storeConversationDraft(createInitialData(), "c", sent).drafts?.c,
  ).toEqual(sent);
  const typing = { ...sent, text: "新的输入" };
  const restored = restoreSavedDraft(typing);
  expect(restored.text).toBe("原草稿");
  expect(restored.files).toEqual(saved.files);
  expect(restoreSavedDraft(restored).text).toBe("新的输入");
  expect(isConversationDraft(restored)).toBe(true);
  expect(
    isConversationDraft({
      ...restored,
      savedDrafts: [{ text: "", references: [], savedDrafts: [] }],
    }),
  ).toBe(false);
});

it("连续取回多条后，每份暂存草稿都能恢复", () => {
  const first = { text: "第一份", references: [] };
  const second = { text: "第二份", references: [] };
  const latest = {
    text: "第三份",
    references: [],
    savedDrafts: [first, second],
  };
  const restored = restoreSavedDraft(latest);
  expect(restored.text).toBe("第二份");
  expect(restoreSavedDraft(restored).text).toBe("第一份");
  expect(restoreSavedDraft(restoreSavedDraft(restored)).text).toBe("第三份");
});
