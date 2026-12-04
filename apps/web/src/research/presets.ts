import type { QuestionResearchWorkspace } from "@solvemate/contracts";
export function initialResearchWorkspace(): QuestionResearchWorkspace {
  return {
    source: null,
    conversationId: null,
    skills: [],
    selectedSkillId: null,
  };
}
