import type { TeachingSkill } from "@solvemate/contracts";
export const skillFixture = (id = "example-skill"): TeachingSkill => ({
  id,
  title: "试题研发",
  description: "根据资料出题",
  source: "user",
  updatedAt: 1,
  instructions: {
    id: "instructions",
    title: "技能要求",
    content: "核对答案与解析。",
  },
  template: { id: "template", title: "输出模板", content: "# 题目\n# 答案" },
});
