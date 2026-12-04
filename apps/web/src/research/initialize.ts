import type { AppData, TeachingSkill } from "@solvemate/contracts";
import question from "../../../../data/tools/question-development.json";
import explanation from "../../../../data/tools/question-explanation.json";
import { decodePublishedSkill } from "./catalog";
import { sha256 } from "../content/package";
import { changeResearch, researchWorkspace } from "./state";

import ppt from "../../../../packages/contracts/ppt-generation.json";

const official = [question, explanation];
const comprehensive = {
  id: "template-comprehensive",
  title: "综合题模板",
  content:
    "# 试题\n\n## 第 1 题\n### 题干\n给出完整条件和具体问题。\n\n### 小问\n1. 第一问\n2. 第二问\n\n---\n\n# 参考答案与解析\n\n## 第 1 题\n### 参考答案\n逐项给出答案。\n\n### 推理过程\n保留影响结论的关键步骤。\n\n### 评分要点\n说明各小问的得分依据。",
};

/** 与内容发布服务使用相同的字段排序和 JSON 编码，预置版本可直接参与更新比较。 */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${sortedJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

// 只替换完整匹配的旧预置项；用户改过正文、名称或技能的记录继续保留。
function isOldPreset(skill: TeachingSkill): boolean {
  return (
    skill.id.startsWith("legacy-") &&
    skill.updatedAt === 0 &&
    sortedJson(skill.instructions) === sortedJson(question.skill) &&
    [question.template, comprehensive].some(
      (template) =>
        skill.title === template.title &&
        sortedJson(skill.template) === sortedJson(template),
    )
  );
}

export async function initializeTeachingSkills(
  data: AppData,
): Promise<AppData> {
  const workspace = researchWorkspace(data);
  const replaced = workspace.skills.filter(isOldPreset);
  // 已有目录（包括用户删空的目录）不重复补回技能，也不覆盖下载的更新版本。
  if (data.questionResearch?.skills && !replaced.length) return data;
  const kept = workspace.skills.filter((skill) => !isOldPreset(skill));
  const bundled = await Promise.all(
    official.map(async (item) =>
      decodePublishedSkill(
        item,
        await sha256(new TextEncoder().encode(sortedJson(item))),
      ),
    ),
  );
  const skills: TeachingSkill[] = [
    ...(!data.questionResearch
      ? [{ ...structuredClone(ppt), source: "user" as const }]
      : []),
    ...bundled.map(
      (skill) => kept.find((item) => item.id === skill.id) ?? skill,
    ),
    ...kept.filter((skill) => !bundled.some((item) => item.id === skill.id)),
  ];
  const selectedSkillId = skills.some(
    (skill) => skill.id === workspace.selectedSkillId,
  )
    ? workspace.selectedSkillId
    : null;
  return changeResearch(data, { skills, selectedSkillId });
}
