import { useState } from "react";
import { ChevronDown, Puzzle } from "lucide-react";
import type { TeachingSkill } from "@solvemate/contracts";
import { SkillChoiceDialog } from "./SkillChoiceDialog";
import type { TeachingSkills } from "./useTeachingSkills";
import { skillTitle } from "./state";
import styles from "./QuestionResearchPanel.module.css";

export function ResearchSkillPicker({
  selectedSkillId,
  skills,
  onOfficial,
}: {
  selectedSkillId: string | null;
  skills: TeachingSkills;
  onOfficial: () => void;
}) {
  const [choice, setChoice] = useState<{ original?: TeachingSkill } | null>(
    null,
  );
  const current = skills.items.find((skill) => skill.id === selectedSkillId);
  const label = current ? skillTitle(current) : "不使用技能";
  return (
    <>
      <button
        type="button"
        className={styles.selectTrigger}
        aria-label="选择教研技能"
        title={label}
        onClick={() =>
          setChoice({
            original: current ? structuredClone(current) : undefined,
          })
        }
      >
        <Puzzle aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {choice && (
        <SkillChoiceDialog
          original={choice.original}
          skills={skills}
          onClose={() => setChoice(null)}
          onOfficial={() => {
            setChoice(null);
            onOfficial();
          }}
        />
      )}
    </>
  );
}
