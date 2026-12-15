import type {
  AppData,
  Conversation,
  QuestionResearchContext,
  SkillDraft,
  TeachingSkill,
} from "@solvemate/contracts";
import { type ConversationScope } from "../components/useConversationTabs";
import { latestConversation } from "../state/conversations";
import {
  customSkill,
  researchWorkspace,
  skillDraft,
  skillTitle,
} from "./state";

export type SkillText = Pick<SkillDraft, "title" | "instructions" | "template">;
type SkillDialogue = Extract<QuestionResearchContext, { kind: "skill-trial" }>;

export function skillDialogueScope(
  id: string,
  kind: "skill-trial",
): ConversationScope {
  return `skill:${id}:${kind}`;
}

export function getSkillDraft(
  data: AppData,
  id: string,
): SkillDraft | undefined {
  const saved = researchWorkspace(data).skills.find((item) => item.id === id);
  return data.skillDrafts?.[id] ?? (saved ? skillDraft(saved) : undefined);
}

export function skillDialogueContext(
  id: string,
  draft: SkillDraft,
  kind: "skill-trial",
  saved?: TeachingSkill,
): SkillDialogue {
  const base = saved ?? customSkill(undefined, id);
  return {
    kind,
    skillId: id,
    skillTitle: draft.title,
    instructions: { ...base.instructions, content: draft.instructions },
    template: { ...base.template, content: draft.template },
  };
}

/** 引用只确定技能编号。点击发送时优先读取编辑器尚未写回的输入。 */
export function resolveSendSkill(
  data: AppData,
  context: QuestionResearchContext | undefined,
  editor: { id: string | null; draft?: SkillDraft },
): QuestionResearchContext | undefined {
  if (!context?.skillId) return context;
  const id = context.skillId;
  const draft = editor.id === id ? editor.draft : getSkillDraft(data, id);
  if (!draft) throw new Error("引用的技能已不存在，请移除后重新选择技能。");
  if (!canTrySkill(draft))
    throw new Error("请先填写技能名称、技能指令和输出模板，或移除技能后发送。");
  const saved = researchWorkspace(data).skills.find((skill) => skill.id === id);
  const latest = skillDialogueContext(id, draft, "skill-trial", saved);
  return { ...latest, kind: context.kind };
}

export function canTrySkill(draft: SkillText) {
  return Boolean(
    draft.title.trim() && draft.instructions.trim() && draft.template.trim(),
  );
}

/** 与实际发送时的快照比较，保存按钮和技能名称不决定测试上下文是否变化。 */
export function skillTrialChanged(
  skillId: string,
  draft: SkillText,
  conversation?: Conversation,
) {
  const previous = conversation?.messages.findLast(
    (message) =>
      message.role === "user" && message.research?.skillId === skillId,
  )?.research;
  return (
    !!previous &&
    (previous.instructions.content !== draft.instructions ||
      previous.template.content !== draft.template)
  );
}

export function restoreRobotWorkspaceChat(conversations: Conversation[]) {
  return latestConversation(
    conversations.filter(
      (item) =>
        !item.research && !item.noteId && !item.material && !item.selection,
    ),
  );
}

export function skillWorkspaceItems(data: AppData) {
  const { skills } = researchWorkspace(data);
  const savedIds = new Set(skills.map(({ id }) => id));
  return [
    ...skills.map((skill) => ({
      id: skill.id,
      title: data.skillDrafts?.[skill.id]?.title.trim() || skillTitle(skill),
      skill,
    })),
    ...Object.entries(data.skillDrafts ?? {})
      .filter(([id]) => !savedIds.has(id))
      .map(([id, draft]) => ({
        id,
        title: draft.title.trim() || "未命名技能",
        skill: undefined,
      })),
  ];
}
