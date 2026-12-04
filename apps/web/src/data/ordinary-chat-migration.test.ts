import { describe, expect, it } from "vitest";
import { appRecordFormat, assertUserData } from "@solvemate/contracts";
import { createInitialData } from "./catalog";
import { createConversation } from "../state/conversations";
import { migrateAppRecords } from "./migrate-app-records";
import { restoreSavedDraft } from "../state/conversation-drafts";
import { removeSkill } from "../research/state";
import { skillFixture } from "../research/skills.test-support";

describe("retired authoring conversations", () => {
  it("recovers unreachable drafts without overwriting current text or separating attachments", () => {
    const data = createInitialData();
    const skill = skillFixture("kept");
    const context = {
      kind: "skill-trial" as const,
      skillId: skill.id,
      skillTitle: skill.title,
      instructions: skill.instructions,
      template: skill.template,
    };
    data.questionResearch = {
      source: null,
      conversationId: null,
      selectedSkillId: null,
      skills: [skill],
    };
    data.conversations = [{ ...createConversation(data), research: context }];
    const current = { text: "正在写的新内容", references: [] };
    const older = { text: "之前暂存", references: [] };
    const recovered = {
      text: "旧编辑输入",
      references: [],
      imageIds: ["a".repeat(64) + ".png"],
    };
    const orphan = { text: "已删除技能的输入", references: [] };
    const noHistory = { text: "没有返回入口", references: [] };
    const accessible = { text: "仍可返回的测试", references: [] };
    data.drafts = {
      "robot:workspace": { ...current, savedDrafts: [older] },
      "skill:kept:skill-authoring": recovered,
      "skill:gone:skill-trial": { ...orphan, savedDrafts: [noHistory] },
      "skill:kept:skill-trial": accessible,
    };
    const before = structuredClone(data);
    const next = migrateAppRecords(data);
    expect(data).toEqual(before);
    expect(next.drafts).toEqual({
      "robot:workspace": {
        ...current,
        savedDrafts: [older, noHistory, orphan, recovered],
      },
      "skill:kept:skill-trial": accessible,
    });
    expect(next.conversations).toEqual(data.conversations);
    expect(next.questionResearch).toEqual(data.questionResearch);
    expect(migrateAppRecords(next)).toBe(next);
    assertUserData(next);
    const restored = restoreSavedDraft(next.drafts!["robot:workspace"]);
    expect(restored.text).toBe(recovered.text);
    expect(restored.imageIds).toEqual(recovered.imageIds);
    expect(restored.savedDrafts?.[0]).toEqual(current);
    const removed = removeSkill(next, skill.id);
    expect(removed.drafts!["skill:kept:skill-trial"]).toBeUndefined();
    expect(removed.drafts!["robot:workspace"].savedDrafts?.at(-1)).toEqual(
      accessible,
    );
    expect(removed.conversations).toEqual(data.conversations);
  });

  it("retires lecture configuration and drafts before recovery without deleting sent messages", () => {
    const data = createInitialData();
    const skill = skillFixture("lecture-development");
    const context = {
      kind: "skill-trial" as const,
      skillId: skill.id,
      skillTitle: skill.title,
      instructions: skill.instructions,
      template: skill.template,
    };
    const input = { text: "其他未发送文字", references: [] };
    data.questionResearch = {
      source: null,
      conversationId: null,
      selectedSkillId: skill.id,
      skills: [skill],
    };
    data.skillDrafts = {
      [skill.id]: {
        title: skill.title,
        instructions: "旧指令",
        template: "旧模板",
      },
    };
    data.drafts = {
      "robot:workspace": { ...input, research: context },
      "skill:lecture-development:skill-trial": {
        text: "不要恢复",
        references: [],
      },
      "skill:lecture-development:skill-authoring": {
        text: "也不要恢复",
        references: [],
      },
    };
    const conversation = createConversation(data);
    data.conversations = [
      {
        ...conversation,
        research: context,
        messages: [
          { id: "sent", role: "user", content: "历史问题", research: context },
        ],
      },
    ];
    const original = structuredClone(data);
    const next = migrateAppRecords(data);
    expect(next.questionResearch?.skills).toEqual([]);
    expect(next.questionResearch?.selectedSkillId).toBeNull();
    expect(next.skillDrafts).toEqual({});
    expect(next.drafts).toEqual({ "robot:workspace": input });
    expect(next.conversations[0].research).toBeUndefined();
    expect(next.conversations[0].messages).toEqual(
      original.conversations[0].messages,
    );
    expect(migrateAppRecords(next)).toBe(next);
    expect(data).toEqual(original);
    assertUserData(next);
  });

  it("migrates v6 without changing messages, drafts, or identifiers and can repeat", () => {
    const data = createInitialData();
    const context = {
      kind: "skill-authoring",
      skillId: "s",
      skillTitle: "草稿",
      instructions: { id: "i", title: "指令", content: "" },
      template: { id: "t", title: "模板", content: "" },
    };
    const conversation = {
      ...createConversation(data),
      research: context,
      messages: [
        { id: "m", role: "user", content: "原问题", research: context },
      ],
    };
    const old = {
      ...data,
      schemaVersion: 6,
      conversations: [conversation],
      drafts: { [conversation.id]: { text: "未发送的文字", references: [] } },
    };
    const next = migrateAppRecords(old);
    expect(next.schemaVersion).toBe(appRecordFormat);
    expect(next.conversations[0].id).toBe(conversation.id);
    expect(next.conversations[0].research).toBeUndefined();
    expect(next.conversations[0].messages).toEqual([
      { id: "m", role: "user", content: "原问题" },
    ]);
    expect(next.drafts).toEqual(old.drafts);
    assertUserData(next);
    expect(migrateAppRecords(next)).toEqual(next);
    expect(old.conversations[0].research).toBe(context);
  });
});
