import { describe, expect, it } from "vitest";
import { assertMetadata, assertUserData } from "@solvemate/contracts";
import { createInitialData } from "../data/catalog";
import {
  createConversation,
  conversationsForSource,
} from "../state/conversations";
import { applyRecords, recordChanges } from "../storage/application-records";
import {
  customSkill,
  researchWorkspace,
  saveSkill,
  saveSkillDraft,
  skillDraft,
  renameSkill,
  writeSkillDraft,
  saveSkillDraftAsNew,
  discardSkillDraft,
  skillDraftConflicts,
} from "./state";
import {
  resolveSendSkill,
  restoreRobotWorkspaceChat,
  skillDialogueContext,
} from "./skill-dialogue";

describe("skill editor", () => {
  function conflictingDraft() {
    const skill = {
      ...customSkill(undefined, "editable"),
      title: "演示技能",
      instructions: { id: "i", title: "指令", content: "已保存指令" },
      template: { id: "t", title: "模板", content: "已保存模板" },
      updatedAt: 20,
    };
    const draft = {
      ...skillDraft(skill),
      baseUpdatedAt: 10,
      template: "用户的草稿",
    };
    const data = writeSkillDraft(
      {
        ...createInitialData(),
        questionResearch: {
          source: null,
          selectedSkillId: skill.id,
          conversationId: null,
          skills: [skill],
        },
      },
      skill.id,
      draft,
    );
    return { data, skill, draft };
  }

  it("发送优先读取当前编辑器，切换技能后使用对应草稿，删除后不沿用旧快照", () => {
    const { data, skill, draft } = conflictingDraft();
    const attached = skillDialogueContext(
      skill.id,
      skillDraft(skill),
      "skill-trial",
      skill,
    );
    const editing = { id: skill.id, draft: { ...draft, template: "刚刚输入" } };
    expect(resolveSendSkill(data, attached, editing)?.template.content).toBe(
      "刚刚输入",
    );
    expect(
      resolveSendSkill(data, attached, { ...editing, id: "other" })?.template
        .content,
    ).toBe(draft.template);
    expect(() =>
      resolveSendSkill(createInitialData(), attached, { id: null }),
    ).toThrow("已不存在");
    expect(attached.template.content).toBe("已保存模板");
  });

  it("requires explicit confirmation to replace a conflicting saved skill", () => {
    const { data, skill, draft } = conflictingDraft();
    expect(skillDraftConflicts(skill, draft)).toBe(true);
    expect(() => saveSkillDraft(data, skill.id, draft)).toThrow("发生变化");
    const next = saveSkillDraft(data, skill.id, draft, structuredClone(skill));
    expect(next.questionResearch!.skills[0].template.content).toBe(
      draft.template,
    );
    expect(next.questionResearch!.skills[0].id).toBe(skill.id);
    expect(next.skillDrafts?.[skill.id]).toBeUndefined();
    expect(data.questionResearch!.skills[0]).toEqual(skill);
    assertUserData(next);
  });

  it("refuses overwrite if either the saved skill or draft changes after confirmation", () => {
    const { data, skill, draft } = conflictingDraft();
    const changed = structuredClone(data);
    changed.questionResearch!.skills[0].instructions.content = "再次更新";
    expect(() => saveSkillDraft(changed, skill.id, draft, skill)).toThrow(
      "发生变化",
    );
    changed.questionResearch!.skills = [];
    expect(() => saveSkillDraft(changed, skill.id, draft, skill)).toThrow(
      "发生变化",
    );
    const edited = writeSkillDraft(data, skill.id, {
      ...draft,
      template: "另一份修改",
    });
    expect(() => saveSkillDraft(edited, skill.id, draft, skill)).toThrow(
      "草稿已变化",
    );
    expect(() => discardSkillDraft(edited, skill.id, draft)).toThrow(
      "草稿已变化",
    );
  });

  it("saves a conflict as a new skill atomically and keeps the original unchanged", () => {
    const { data, skill, draft } = conflictingDraft();
    const next = saveSkillDraftAsNew(data, skill.id, draft, "saved-copy");
    expect(next.questionResearch!.skills[0]).toEqual(skill);
    expect(next.questionResearch!.skills[1]).toMatchObject({
      id: "saved-copy",
      title: "演示技能（副本）",
      template: { content: draft.template },
    });
    expect(next.skillDrafts?.[skill.id]).toBeUndefined();
    expect(next.skillDrafts?.["saved-copy"]).toBeUndefined();
    expect(() => saveSkillDraftAsNew(data, skill.id, draft, skill.id)).toThrow(
      "编号已存在",
    );
    const invalid = { ...draft, instructions: "" };
    expect(() =>
      saveSkillDraftAsNew(
        writeSkillDraft(data, skill.id, invalid),
        skill.id,
        invalid,
        "invalid-copy",
      ),
    ).toThrow("请填写");
    expect(data.skillDrafts?.[skill.id]).toEqual(draft);
    assertUserData(next);
  });

  it("stores draft changes per skill and commits only the selected definition", () => {
    const data = createInitialData();
    const published = saveSkill(data, {
      ...customSkill(),
      title: "原技能",
      instructions: { id: "instructions", title: "指令", content: "原指令" },
      template: { id: "template", title: "模板", content: "原模板" },
    });
    const skill = researchWorkspace(published).skills[0];
    const edited = { ...skillDraft(skill), instructions: "编辑后的指令" };
    const another = { title: "", instructions: "", template: "" };
    let withDraft = writeSkillDraft(published, "another", another);
    withDraft = writeSkillDraft(withDraft, skill.id, edited);
    const changes = recordChanges(published, withDraft);
    expect(
      changes
        .filter(({ kind }) => kind !== "root")
        .map(({ kind, id }) => [kind, id]),
    ).toEqual([
      ["skillDrafts", "another"],
      ["skillDrafts", skill.id],
    ]);
    expect(applyRecords(published, changes)).toEqual(withDraft);
    expect(() =>
      saveSkillDraft(
        renameSkill(withDraft, skill.id, "新名称", "原技能"),
        skill.id,
        edited,
      ),
    ).toThrow("已变化");
    const saved = saveSkillDraft(withDraft, skill.id, edited);
    expect(saved.skillDrafts).toEqual({ another });
    expect(researchWorkspace(saved).context!.instructions.content).toBe(
      "编辑后的指令",
    );
    expect(researchWorkspace(saved).selectedSkillId).toBe(skill.id);
    expect(researchWorkspace(saved).skills[0].instructions.id).toBe(
      "instructions",
    );
    assertUserData(saved);
  });

  it("restores only ordinary chat without selecting a skill trial", () => {
    const data = createInitialData();
    const ordinary = createConversation(data);
    const trial = {
      ...createConversation(data),
      id: "trial",
      research: skillDialogueContext(
        "target",
        { title: "技能", instructions: "正文", template: "# 结果" },
        "skill-trial",
      ),
    };
    assertMetadata("QuestionResearchContext", trial.research);
    expect(conversationsForSource([trial], null, true)).toEqual([]);
    expect(restoreRobotWorkspaceChat([ordinary, trial])).toBe(ordinary);
    expect(restoreRobotWorkspaceChat([trial])).toBeUndefined();
  });
});
