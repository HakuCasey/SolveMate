import { describe, expect, it } from "vitest";
import { createInitialData } from "../data/catalog";
import { createConversation } from "../state/conversations";
import { skillDialogueContext, skillTrialChanged } from "./skill-dialogue";

const draft = { title: "测试技能", instructions: "旧指令", template: "旧模板" };
function trial() {
  const context = skillDialogueContext("skill", draft, "skill-trial");
  return {
    ...createConversation(createInitialData()),
    research: context,
    messages: [
      {
        id: "question",
        role: "user" as const,
        content: "测试问题",
        research: context,
      },
    ],
  };
}

describe("技能测试上下文比较", () => {
  it("没有历史或尚未发送的空对话不需要确认", () => {
    expect(skillTrialChanged("skill", draft)).toBe(false);
    expect(
      skillTrialChanged(
        "skill",
        { ...draft, instructions: "新指令" },
        { ...trial(), messages: [] },
      ),
    ).toBe(false);
  });
  it("相同内容和只改名称继续原对话", () => {
    expect(skillTrialChanged("skill", draft, trial())).toBe(false);
    expect(
      skillTrialChanged("skill", { ...draft, title: "新名称" }, trial()),
    ).toBe(false);
  });
  it.each(["instructions", "template"] as const)(
    "修改 %s 需要确认，改回原文后不提示",
    (field) => {
      expect(
        skillTrialChanged(
          "skill",
          { ...draft, [field]: "修改后的正文" },
          trial(),
        ),
      ).toBe(true);
      expect(skillTrialChanged("skill", draft, trial())).toBe(false);
    },
  );
  it("采用最近一次实际发送快照，不采用会话标题或后来更新的配置", () => {
    const conversation = trial();
    const changed = { ...draft, instructions: "新指令" };
    const context = skillDialogueContext("skill", changed, "skill-trial");
    conversation.research = context;
    expect(skillTrialChanged("skill", changed, conversation)).toBe(true);
    conversation.messages.push({
      id: "next",
      role: "user",
      content: "新问题",
      research: context,
    });
    expect(skillTrialChanged("skill", changed, conversation)).toBe(false);
    expect(skillTrialChanged("skill", draft, conversation)).toBe(true);
  });
  it("其他技能和编辑对话不作为测试基准", () => {
    expect(skillTrialChanged("other", draft, trial())).toBe(false);
    const conversation = trial();
    const ordinary = {
      ...conversation,
      messages: [
        { id: "question", role: "user" as const, content: "普通问题" },
      ],
    };
    expect(
      skillTrialChanged("skill", { ...draft, template: "新模板" }, ordinary),
    ).toBe(false);
  });
});
