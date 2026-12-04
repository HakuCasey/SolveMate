import { describe, expect, it } from "vitest";
import { assertUserData } from "@solvemate/contracts";
import { createInitialData } from "../data/catalog";
import {
  createConversation,
  conversationForReading,
} from "../state/conversations";
import { recordQuestion } from "../state/questions";
import {
  renameSkill,
  skillTitle,
  changeResearch,
  researchWorkspace,
  saveSkill,
  installSkill,
  removeSkill,
  selectSkill,
  restoreResearch,
  restoreResearchConversation,
  customSkill,
  skillContext,
} from "./state";
import { skillFixture } from "./skills.test-support";

describe("teaching skills", () => {
  it("keeps each active conversation's skill choice and its original message snapshots", () => {
    const a = skillFixture();
    const b = customSkill(a);
    const initial = saveSkill(saveSkill(createInitialData(), a), b);
    const first = { ...createConversation(initial), research: skillContext(a) };
    const second = {
      ...createConversation(initial),
      research: skillContext(a),
    };
    const data = changeResearch(
      { ...initial, conversations: [first, second] },
      { conversationId: second.id },
    );
    const selected = selectSkill(data, b.id);
    expect(selected.conversations[0]).toEqual(first);
    expect(selected.conversations[1]).toEqual(second);
    const back = restoreResearch(selected, first, null);
    expect(researchWorkspace(back).selectedSkillId).toBe(a.id);
    expect(
      researchWorkspace(restoreResearch(back, selected.conversations[1], null))
        .selectedSkillId,
    ).toBe(a.id);
    assertUserData(selected);
  });
  it("starts empty, downloads once, and shares selection and removal", () => {
    const original = createInitialData();
    expect(researchWorkspace(original).skills).toEqual([]);
    const skill = {
      ...skillFixture(),
      source: "official" as const,
      version: "a".repeat(64),
    };
    let data = installSkill(original, skill);
    data = selectSkill(data, skill.id);
    data = changeResearch(data, {
      source: { ...original.selection, pageNumber: 1 },
    });
    const next = installSkill(data, {
      ...skill,
      version: "b".repeat(64),
      template: { ...skill.template, content: "新版输出" },
    });
    expect(researchWorkspace(next).context!.template.content).toBe("新版输出");
    expect(researchWorkspace(next).skills).toHaveLength(1);
    expect(researchWorkspace(next).source).toEqual(
      researchWorkspace(data).source,
    );
    expect(() => saveSkill(next, skill)).toThrow("自定义");
    const removed = removeSkill(next, skill.id);
    expect(researchWorkspace(removed).selectedSkillId).toBeNull();
    expect(researchWorkspace(removed).skills).toEqual([]);
    assertUserData(removed);
  });
  it("saves a separate custom skill and safely retries without overwriting saved content", () => {
    const official = {
      ...skillFixture(),
      source: "official" as const,
      version: "a".repeat(64),
    };
    const original = installSkill(createInitialData(), official);
    const custom = customSkill(official);
    const first = saveSkill(original, custom);
    const saved = researchWorkspace(first).skills.find(
      (t) => t.id === custom.id,
    )!;
    const next = saveSkill(first, custom);
    expect(researchWorkspace(next).skills).toHaveLength(2);
    expect(
      researchWorkspace(next).skills.find((t) => t.id === custom.id),
    ).toEqual(saved);
    expect(
      researchWorkspace(next).skills.find((t) => t.id === official.id),
    ).toEqual(official);
    expect(() =>
      saveSkill(next, {
        ...saved,
        instructions: { ...saved.instructions, content: "新的技能要求" },
      }),
    ).toThrow("另存为新技能");
    assertUserData(next);
  });
  it("saves changed user skills as a new selection without changing the original or conversation snapshot", () => {
    const original = skillFixture();
    const data = saveSkill(createInitialData(), original);
    const snapshot = skillContext(original);
    const copy = customSkill(original);
    copy.title = "新的技能";
    copy.template.content = "新的输出模板";
    const next = saveSkill(data, copy);
    const workspace = researchWorkspace(next);
    expect(workspace.skills).toHaveLength(2);
    expect(workspace.selectedSkillId).toBe(copy.id);
    expect(
      workspace.skills.find((t) => t.id === original.id)?.template,
    ).toEqual(original.template);
    expect(snapshot.template).toEqual(original.template);
    expect(copy.instructions.id).not.toBe(original.instructions.id);
    expect(copy.template.id).not.toBe(original.template.id);
    expect(researchWorkspace(data).selectedSkillId).toBe(original.id);
    assertUserData(next);
  });
  it("checks that confirmed skill content is still current", () => {
    const original = {
      ...skillFixture(),
      source: "official" as const,
      version: "a".repeat(64),
    };
    const data = installSkill(createInitialData(), original);
    expect(
      researchWorkspace(
        selectSkill(data, original.id, structuredClone(original)),
      ).selectedSkillId,
    ).toBe(original.id);
    const updated = installSkill(data, {
      ...original,
      version: "b".repeat(64),
      template: { ...original.template, content: "更新后的模板" },
    });
    expect(() => selectSkill(updated, original.id, original)).toThrow(
      "内容已更新",
    );
    expect(() =>
      selectSkill(removeSkill(data, original.id), original.id, original),
    ).toThrow("已删除");
  });
  it("snapshots sent instructions and keeps them for retry after edits", () => {
    const data = saveSkill(createInitialData(), skillFixture());
    const conversation = createConversation(data, data.selection);
    const research = researchWorkspace(data).context!;
    const input = {
      conversation,
      research,
      robotId: data.defaultRobotId!,
      messageId: "question",
      turnId: "turn-one",
      text: "出题",
      references: [],
      createdAt: 1,
      create: true,
    };
    const saved = recordQuestion(data, input, null);
    research.template.content = "已修改";
    const previous = saved.conversations.find((c) => c.id === conversation.id)!;
    const next = recordQuestion(
      saved,
      { ...input, conversation: previous, retry: true, turnId: "turn-two" },
      null,
    );
    const current = next.conversations.find((c) => c.id === conversation.id)!;
    expect(current.research).toEqual(previous.messages[0].research);
    expect(current.research!.template.content).not.toBe("已修改");
    expect(conversationForReading([current], data.selection)).toBeUndefined();
    assertUserData(next);
  });
  it("restores a conversation without recreating deleted skills", () => {
    let data = saveSkill(createInitialData(), skillFixture());
    const conversation = {
      ...createConversation(data),
      research: researchWorkspace(data).context,
    };
    data = removeSkill(data, skillFixture().id);
    const restored = restoreResearch(data, conversation, null);
    expect(researchWorkspace(restored).selectedSkillId).toBeNull();
    expect(researchWorkspace(restored).skills).toEqual([]);
  });
});

it("renames both skill sources by id and retains the local name during community updates", () => {
  const official = {
    ...skillFixture(),
    source: "official" as const,
    version: "a".repeat(64),
  };
  let data = installSkill(createInitialData(), official);
  data = selectSkill(data, official.id);
  data = renameSkill(data, official.id, "我的试题技能", official.title);
  expect(researchWorkspace(data).context!.skillTitle).toBe("我的试题技能");
  const next = installSkill(data, {
    ...official,
    title: "发布者修改的名称",
    version: "b".repeat(64),
  });
  const updated = researchWorkspace(next).skills[0];
  expect(skillTitle(updated)).toBe("我的试题技能");
  expect(updated.version).toBe("b".repeat(64));
  expect(updated.title).toBe("发布者修改的名称");
  expect(updated.instructions).toEqual(official.instructions);
  expect(() =>
    renameSkill(next, official.id, "陈旧修改", official.title),
  ).toThrow("名称已被修改");
  const copy = customSkill(updated);
  const user = saveSkill(next, copy);
  const renamed = renameSkill(user, copy.id, "自定义技能名称", copy.title);
  expect(
    skillTitle(
      researchWorkspace(renamed).skills.find((t) => t.id === copy.id)!,
    ),
  ).toBe("自定义技能名称");
  expect(() => renameSkill(renamed, "missing", "名称", "旧名称")).toThrow(
    "技能已删除",
  );
  assertUserData(renamed);
});

it("restores only the explicitly saved active research conversation", () => {
  const base = createInitialData();
  const first = {
    ...createConversation(base),
    research: skillContext(skillFixture()),
  };
  const second = {
    ...first,
    id: "other-research",
    lastActivityAt: Date.now() + 1,
  };
  expect(restoreResearchConversation([first, second], first.id)).toBe(first);
  expect(restoreResearchConversation([first], null)).toBeUndefined();
  expect(restoreResearchConversation([first], "missing")).toBeUndefined();
  expect(
    restoreResearchConversation([{ ...first, status: "archived" }], first.id),
  ).toBeUndefined();
  expect(
    restoreResearchConversation([{ ...first, status: "deleted" }], first.id),
  ).toBeUndefined();
  expect(
    restoreResearchConversation([{ ...first, research: undefined }], first.id),
  ).toBeUndefined();
});
