import { useState } from "react";
import { ChevronDown, Wrench } from "lucide-react";
import type { TeachingTool } from "@solvemate/contracts";
import { ToolChoiceDialog } from "./ToolChoiceDialog";
import type { TeachingTools } from "./useTeachingTools";
import { toolTitle } from "./state";
import styles from "./QuestionResearchPanel.module.css";

export function ResearchToolPicker({
  selectedToolId,
  tools,
  onOfficial,
}: {
  selectedToolId: string | null;
  tools: TeachingTools;
  onOfficial: () => void;
}) {
  const [choice, setChoice] = useState<{ original?: TeachingTool } | null>(
    null,
  );
  const current = tools.items.find((tool) => tool.id === selectedToolId);
  const label = current ? toolTitle(current) : "选择工具";
  return (
    <>
      <button
        type="button"
        className={styles.selectTrigger}
        aria-label="选择教研工具"
        title={label}
        onClick={() =>
          setChoice({
            original: current ? structuredClone(current) : undefined,
          })
        }
      >
        <Wrench aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {choice && (
        <ToolChoiceDialog
          original={choice.original}
          tools={tools}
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
