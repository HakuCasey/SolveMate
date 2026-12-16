import { useUnsavedForm } from "../refresh/drafts";
import { useEditValue } from "../refresh/useEditRevision";
import { useState } from "react";
import type { RobotAiDefaults } from "@solvemate/contracts";
import type { AiSettings } from "../ai/local-api";
import { robotAiError } from "../ai/robot-config";
import { AiSelectionFields } from "./AiSelectionFields";
import styles from "./AiSettings.module.css";

export function AiSelectionForm({
  scopeId,
  readOnlyReason,
  saved,
  canApply,
  settings,
  onSave,
}: {
  scopeId: string;
  readOnlyReason: string;
  saved: RobotAiDefaults;
  canApply: boolean;
  settings: AiSettings | null;
  onSave: (config: RobotAiDefaults) => Promise<void>;
}) {
  const [draft, setDraft] = useState<{
    value: RobotAiDefaults;
    baseline: RobotAiDefaults;
  } | null>(null);
  const config = draft ? draft.value : saved;
  const check = useEditValue(draft ? draft.baseline : saved, saved, scopeId);
  function setConfig(value: RobotAiDefaults) {
    setDraft({
      value,
      baseline: draft ? draft.baseline : structuredClone(saved),
    });
  }
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const changed = JSON.stringify(saved) !== JSON.stringify(config);
  const release = useUnsavedForm(`ai-selection:${scopeId}`, changed);
  const error = robotAiError(config, settings);
  return (
    <section
      className={`${styles.settings} ${styles.pickerForm}`}
      aria-label="AI 选择"
    >
      <AiSelectionFields
        stacked
        config={config}
        settings={settings}
        disabled={saving || !!readOnlyReason}
        onChange={(value) => {
          setConfig(value);
          setStatus("");
        }}
      />
      {(readOnlyReason || status) && (
        <p role="status">{readOnlyReason || status}</p>
      )}
      <div className={styles.actions}>
        <button
          disabled={!changed || saving}
          onClick={() => {
            release();
            setDraft(null);
            check.accept(saved);
            setStatus("已取消本次 AI 选择修改。");
          }}
        >
          取消修改
        </button>
        <button
          className={styles.primary}
          disabled={
            !!readOnlyReason || (!changed && !canApply) || !!error || saving
          }
          onClick={async () => {
            setSaving(true);
            try {
              check();
              await onSave(config);
              release();
            } catch (failure) {
              setStatus(
                failure instanceof Error
                  ? failure.message
                  : "保存失败，请重试。",
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "保存中…" : "保存选择"}
        </button>
      </div>
    </section>
  );
}
