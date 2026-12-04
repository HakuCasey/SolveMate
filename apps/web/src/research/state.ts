import {
  assertMetadata,
  type AppData,
  type QuestionResearchWorkspace,
  type QuestionResearchContext,
  type TeachingSkill,
  type SkillDraft,
  type Conversation,
  type LearningLocation,
} from "@solvemate/contracts";
import { dataEqual } from "../refresh/merge";
import { recoverSkillChatDrafts } from "../state/conversation-drafts";
import { requireReadingLocation } from "../reading/reference";
import { initialResearchWorkspace } from "./presets";

export type TeachingWorkspace = QuestionResearchWorkspace & {
  context?: QuestionResearchContext;
};
export function skillTitle(skill: TeachingSkill): string {
  return skill.customTitle ?? skill.title;
}

export function renameSkill(
  data: AppData,
  id: string,
  title: string,
  expectedTitle: string,
): AppData {
  const workspace = researchWorkspace(data);
  const skill = workspace.skills.find((item) => item.id === id);
  const draft = data.skillDrafts?.[id];
  if (!skill && !draft) throw new Error("技能已删除，请重新选择。");
  const name = title.trim();
  if (!name || name.length > 80) throw new Error("名称应为 1 至 80 个字符。");
  const current = draft?.title ?? skillTitle(skill!);
  if (current !== expectedTitle && current !== name)
    throw new Error("名称已被修改，请刷新后重新命名。");
  const next = skill
    ? changeResearch(data, {
        skills: workspace.skills.map((item) =>
          item.id === id ? { ...item, customTitle: name } : item,
        ),
      })
    : data;
  return draft
    ? writeSkillDraft(next, id, {
        ...draft,
        title: name,
        ...(skill && draft.baseTitle === skillTitle(skill)
          ? { baseTitle: name }
          : {}),
      })
    : next;
}

export function skillContext(skill: TeachingSkill): QuestionResearchContext {
  return {
    kind: "question-research",
    skillId: skill.id,
    skillTitle: skillTitle(skill),
    instructions: structuredClone(skill.instructions),
    template: structuredClone(skill.template),
  };
}

/** 技能目录是唯一可编辑内容；对话中的配置是发送时的快照。 */
export function researchWorkspace(data: AppData | null): TeachingWorkspace {
  const stored = data?.questionResearch;
  if (!stored) return initialResearchWorkspace();
  const selected = stored.skills.find(
    (skill) => skill.id === stored.selectedSkillId,
  );
  return {
    ...stored,
    selectedSkillId: selected?.id ?? null,
    context: selected ? skillContext(selected) : undefined,
  };
}

/** 新窗口按已保存的对话编号恢复教研内容，不凭标题或时间猜测关联。 */
export function restoreResearchConversation(
  conversations: readonly Conversation[],
  id: string | null | undefined,
): Conversation | undefined {
  return conversations.find(
    (item) =>
      item.id === id &&
      item.status === "active" &&
      item.research?.kind === "question-research",
  );
}

export function changeResearch(
  data: AppData,
  patch: Partial<QuestionResearchWorkspace>,
): AppData {
  const stored = data.questionResearch ?? initialResearchWorkspace();
  const workspace = { ...stored, ...patch };
  const selected = workspace.skills.find(
    (t) => t.id === workspace.selectedSkillId,
  );
  workspace.selectedSkillId = selected?.id ?? null;
  if (workspace.source) requireReadingLocation(workspace.source);
  return { ...data, questionResearch: workspace };
}
export function selectSkill(
  data: AppData,
  id: string | null,
  expected?: TeachingSkill,
): AppData {
  if (id === null) return changeResearch(data, { selectedSkillId: null });
  const current = researchWorkspace(data).skills.find(
    (skill) => skill.id === id,
  );
  if (!current) throw new Error("技能已删除，请重新选择。");
  if (expected && !dataEqual(current, expected))
    throw new Error("技能内容已更新，请重新选择并确认。");
  return chooseSkill(data, current);
}

function chooseSkill(
  data: AppData,
  skill: TeachingSkill,
  skills?: TeachingSkill[],
): AppData {
  const next = changeResearch(data, {
    ...(skills ? { skills } : {}),
    selectedSkillId: skill.id,
  });
  return next;
}
function normalizedSkill(skill: TeachingSkill): TeachingSkill {
  const normalized: TeachingSkill = {
    ...skill,
    title: skill.title.trim(),
    instructions: {
      ...skill.instructions,
      content: skill.instructions.content.trim(),
    },
    template: { ...skill.template, content: skill.template.content.trim() },
    updatedAt: Date.now(),
  };
  if (
    !normalized.title ||
    !normalized.instructions.content ||
    !normalized.template.content
  )
    throw new Error("请填写技能名称、技能指令和模板内容。");
  assertMetadata("TeachingSkill", normalized);
  return normalized;
}

export function saveSkill(data: AppData, skill: TeachingSkill): AppData {
  const workspace = researchWorkspace(data);
  const existing = workspace.skills.find((t) => t.id === skill.id);
  if (existing?.source === "official" || skill.source !== "user")
    throw new Error("请将社区技能保存为自定义技能。");
  const normalized = normalizedSkill(skill);
  if (existing) {
    // 保存结果未返回时允许重复确认同一份内容，不覆盖另一份已保存的内容。
    if (!dataEqual(existing, { ...normalized, updatedAt: existing.updatedAt }))
      throw new Error("该技能已有其他内容，请另存为新技能。");
    return selectSkill(data, existing.id);
  }
  return chooseSkill(data, normalized, [...workspace.skills, normalized]);
}
export function installSkill(data: AppData, skill: TeachingSkill): AppData {
  assertMetadata("TeachingSkill", skill);
  if (skill.source !== "official" || !skill.version)
    throw new Error("社区技能缺少版本信息。");
  const workspace = researchWorkspace(data);
  const existing = workspace.skills.find((t) => t.id === skill.id);
  if (existing && existing.source !== "official")
    throw new Error("技能编号冲突，原技能未被替换。");
  return changeResearch(data, {
    skills: [
      ...workspace.skills.filter((t) => t.id !== skill.id),
      {
        ...skill,
        // 名称归用户管理，下载更新只替换发布内容。
        ...(existing?.customTitle ? { customTitle: existing.customTitle } : {}),
      },
    ],
  });
}
export function removeSkill(data: AppData, id: string): AppData {
  const workspace = researchWorkspace(data);
  return recoverSkillChatDrafts(
    changeResearch(discardSkillDraft(data, id), {
      skills: workspace.skills.filter((t) => t.id !== id),
      selectedSkillId:
        workspace.selectedSkillId === id ? null : workspace.selectedSkillId,
    }),
  );
}
export function customSkill(
  original?: TeachingSkill,
  id: string = crypto.randomUUID(),
): TeachingSkill {
  return {
    id,
    suggestions: original?.suggestions,
    title: original ? `${skillTitle(original)}（自定义）`.slice(0, 80) : "",
    description: original?.description ?? "",
    instructions: {
      id: `${id}-skill`,
      title: "技能要求",
      content: original?.instructions.content ?? "",
    },
    template: {
      id: `${id}-template`,
      title: "输出模板",
      content: original?.template.content ?? "",
    },
    source: "user",
    updatedAt: Date.now(),
  };
}
export function skillDraft(skill: TeachingSkill, existing = true): SkillDraft {
  return {
    title: skillTitle(skill),
    instructions: skill.instructions.content,
    template: skill.template.content,
    ...(existing
      ? { baseUpdatedAt: skill.updatedAt, baseTitle: skillTitle(skill) }
      : {}),
  };
}

export function writeSkillDraft(
  data: AppData,
  id: string,
  draft: SkillDraft,
): AppData {
  assertMetadata("SkillDraft", draft);
  return { ...data, skillDrafts: { ...data.skillDrafts, [id]: draft } };
}

export function discardSkillDraft(
  data: AppData,
  id: string,
  expected?: SkillDraft,
): AppData {
  if (expected && !dataEqual(data.skillDrafts?.[id], expected))
    throw new Error("技能草稿已变化，请核对后再放弃修改。");
  if (!data.skillDrafts || !Object.hasOwn(data.skillDrafts, id)) return data;
  const drafts = { ...data.skillDrafts };
  delete drafts[id];
  return { ...data, skillDrafts: drafts };
}

/** 草稿基于哪个已保存版本，由保存和界面共用同一判断。 */
export function skillDraftConflicts(
  saved: TeachingSkill | undefined,
  draft: SkillDraft,
): boolean {
  return (
    saved?.updatedAt !== draft.baseUpdatedAt ||
    (saved
      ? skillTitle(saved) !== draft.baseTitle
      : draft.baseTitle !== undefined)
  );
}

export function saveSkillDraft(
  data: AppData,
  id: string,
  draft: SkillDraft,
  confirmed?: TeachingSkill,
): AppData {
  if (!dataEqual(data.skillDrafts?.[id], draft))
    throw new Error("技能草稿已变化，请核对当前内容后再保存。");
  const { skills } = researchWorkspace(data);
  const existing = skills.find((item) => item.id === id);
  if (existing?.source === "official") throw new Error("请先复制社区技能。");
  // 覆盖必须针对用户确认时的完整版本；确认后再次变化仍拒绝覆盖。
  if (
    confirmed
      ? !existing || confirmed.id !== id || !dataEqual(existing, confirmed)
      : skillDraftConflicts(existing, draft)
  )
    throw new Error("已保存的技能发生变化，请重新点击保存并确认处理方式。");
  const base = existing ?? customSkill(undefined, id);
  const candidate = { ...base };
  delete candidate.customTitle;
  const normalized = normalizedSkill({
    ...candidate,
    title: draft.title,
    instructions: { ...base.instructions, content: draft.instructions },
    template: { ...base.template, content: draft.template },
  });
  if (existing)
    normalized.updatedAt = Math.max(
      normalized.updatedAt,
      existing.updatedAt + 1,
    );
  return changeResearch(discardSkillDraft(data, id), {
    skills: existing
      ? skills.map((item) => (item.id === id ? normalized : item))
      : [...skills, normalized],
  });
}

/** 另存与清除旧草稿在同一次保存中完成，不留下需要再次保存的中间草稿。 */
export function saveSkillDraftAsNew(
  data: AppData,
  id: string,
  draft: SkillDraft,
  newId: string,
): AppData {
  if (!dataEqual(data.skillDrafts?.[id], draft))
    throw new Error("技能草稿已变化，请核对当前内容后再保存。");
  if (
    researchWorkspace(data).skills.some((skill) => skill.id === newId) ||
    data.skillDrafts?.[newId]
  )
    throw new Error("技能编号已存在，请重新另存。");
  const copy = {
    title: nextSkillName(data, draft.title),
    instructions: draft.instructions,
    template: draft.template,
  };
  return saveSkillDraft(
    writeSkillDraft(discardSkillDraft(data, id), newId, copy),
    newId,
    copy,
  );
}

export function restoreResearch(
  data: AppData,
  conversation: Conversation,
  source: LearningLocation | null,
  saved = true,
): AppData {
  if (conversation.research?.kind !== "question-research")
    throw new Error("此对话不属于教研室。");
  if (saved && data.questionResearch?.conversationId === conversation.id)
    return data;
  const workspace = researchWorkspace(data);
  const skill = workspace.skills.find(
    (t) =>
      t.id === conversation.research?.skillId ||
      (!conversation.research?.skillId &&
        t.template.id === conversation.research?.template.id),
  );
  return changeResearch(data, {
    source,
    conversationId: saved ? conversation.id : null,
    selectedSkillId: skill?.id ?? null,
  });
}
export async function readSkillText(file: File): Promise<string> {
  if (!/\.(md|txt)$/i.test(file.name))
    throw new Error("请选择 Markdown（.md）或纯文本（.txt）文件。");
  if (file.size > 128 * 1024)
    throw new Error("文件超过 128 KB，请缩小后重新选择。");
  const content = await file.text();
  if (!content.trim()) throw new Error("文件内容为空。");
  if (content.length > 20000)
    throw new Error("内容最多 20000 个字符，请缩短后重新选择。");
  return content;
}

/** 新建和复制共用命名规则，包含尚未保存的草稿，避免连续创建重名。 */
export function nextSkillName(data: AppData, original?: string): string {
  const names = new Set([
    ...researchWorkspace(data).skills.map(skillTitle),
    ...Object.values(data.skillDrafts ?? {}).map((draft) => draft.title.trim()),
  ]);
  for (let index = 1; ; index++) {
    const suffix = original ? `（副本${index === 1 ? "" : ` ${index}`}）` : "";
    const name = original
      ? original.slice(0, 80 - suffix.length) + suffix
      : `技能 ${index}`;
    if (!names.has(name)) return name;
  }
}
export function createSkillDraft(
  data: AppData,
  id: string,
  originalId?: string,
): AppData {
  const saved = researchWorkspace(data).skills.find(
    (skill) => skill.id === originalId,
  );
  const original = originalId
    ? (data.skillDrafts?.[originalId] ??
      (saved ? skillDraft(saved) : undefined))
    : undefined;
  if (originalId && !original) throw new Error("技能已删除，请重新选择。");
  return writeSkillDraft(data, id, {
    title: nextSkillName(data, original?.title),
    instructions: original?.instructions ?? "",
    template: original?.template ?? "",
  });
}
