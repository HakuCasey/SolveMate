import { describe, expect, it } from "vitest";
import { assertUserData } from "@solvemate/contracts";
import { createInitialData } from "../data/catalog";
import {
  createSkillDraft,
  renameSkill,
  removeSkill,
  saveSkill,
  selectSkill,
  researchWorkspace,
  skillContext,
} from "./state";
import { skillFixture } from "./skills.test-support";
import { recordQuestion } from "../state/questions";
import { createConversation } from "../state/conversations";
import { questionRequest } from "../ai/question-request";
import { aiSettings } from "../ai/fixtures.test-support";
import { migrateAppRecords } from "../data/migrate-app-records";

describe("skill management", () => {
  it("names drafts uniquely, copies unsaved text, renames and removes by identity", () => {
    let data = createSkillDraft(
      createSkillDraft(createInitialData(), "one"),
      "two",
    );
    expect(data.skillDrafts?.one.title).toBe("技能 1");
    expect(data.skillDrafts?.two.title).toBe("技能 2");
    data.skillDrafts!.one.instructions = "尚未保存的指令";
    data = createSkillDraft(data, "copy", "one");
    expect(data.skillDrafts?.copy.instructions).toBe("尚未保存的指令");
    expect(data.skillDrafts?.copy.title).toBe("技能 1（副本）");
    data = renameSkill(data, "copy", "新的技能", "技能 1（副本）");
    data = removeSkill(data, "one");
    expect(data.skillDrafts?.one).toBeUndefined();
    expect(data.skillDrafts?.copy.title).toBe("新的技能");
    expect(() => createSkillDraft(data, "again", "one")).toThrow("已删除");
    assertUserData(data);
  });
  it("clears the current skill without rewriting sent or retried questions", () => {
    const skill = skillFixture();
    let data = saveSkill(createInitialData(), skill);
    const conversation = createConversation(data);
    const input = {
      conversation,
      robotId: data.defaultRobotId!,
      messageId: "one",
      turnId: "turn-one",
      text: "原问题",
      references: [],
      createdAt: 1,
      create: true,
      research: skillContext(skill),
    };
    data = recordQuestion(data, input, null);
    data = selectSkill(data, null);
    expect(researchWorkspace(data).context).toBeUndefined();
    const previous = data.conversations.find(
      (item) => item.id === conversation.id,
    )!;
    expect(previous.messages[0].research?.skillId).toBe(skill.id);
    data = recordQuestion(
      data,
      {
        ...input,
        conversation: previous,
        create: false,
        messageId: "two",
        turnId: "turn-two",
        research: undefined,
      },
      null,
    );
    const current = data.conversations.find(
      (item) => item.id === conversation.id,
    )!;
    expect(current.messages[1].research).toBeUndefined();
    // 对话保留原用途，用于返回技能；本轮选择由消息决定，不继承该归属快照。
    expect(current.research).toEqual(input.research);
    const robot = data.robots.find((item) => item.id === data.defaultRobotId)!;
    expect(
      questionRequest(
        current,
        robot,
        aiSettings(),
        current.messages[1],
        "request-two",
      ).research,
    ).toBeUndefined();
    expect(current.messages[0].research?.skillId).toBe(skill.id);
    expect(data.questionResearch).not.toHaveProperty("context");
    assertUserData(data);
  });
  it("upgrades v5 once, preserves saved work, and never resurrects the default", () => {
    const data = saveSkill(createInitialData(), skillFixture());
    const old = {
      ...data,
      schemaVersion: 5,
      questionResearch: {
        ...data.questionResearch,
        context: skillContext(skillFixture()),
      },
    };
    const upgraded = migrateAppRecords(old);
    expect(
      upgraded.questionResearch?.skills.map((skill) => skill.title),
    ).toContain("PPT 生成");
    expect(
      upgraded.questionResearch?.skills.find(
        (skill) => skill.id === "example-skill",
      ),
    ).toEqual(data.questionResearch?.skills[0]);
    expect(upgraded.questionResearch).not.toHaveProperty("context");
    const removed = removeSkill(upgraded, "builtin-custom-ppt-generation");
    expect(migrateAppRecords(removed)).toBe(removed);
    assertUserData(upgraded);
  });
});
