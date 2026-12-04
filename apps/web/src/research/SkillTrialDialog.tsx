import { useState } from "react";
import { Dialog } from "radix-ui";
import { FlaskConical, X } from "lucide-react";
import styles from "../components/ConversationSwitchDialog.module.css";

export function SkillTrialDialog({
  reason,
  onChoose,
  onClose,
}: {
  reason: "history" | "changed";
  onChoose: (fresh: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function choose(fresh: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onChoose(fresh);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "无法打开测试对话，请重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content className={styles.dialog}>
          <div className={styles.heading}>
            <FlaskConical size={17} aria-hidden="true" />
            <Dialog.Title>测试技能</Dialog.Title>
            <Dialog.Close
              disabled={busy}
              className={styles.close}
              aria-label="关闭"
            >
              <X size={17} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description>
            {reason === "history"
              ? "当前对话已有历史消息，是否开启新对话测试技能？"
              : "技能已修改，建议开启新的对话进行测试，避免上下文影响测试效果。"}
          </Dialog.Description>
          {error && <p role="alert">{error}</p>}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void choose(false)}
            >
              {reason === "history" ? "继续当前对话" : "打开原对话"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void choose(true)}
            >
              开启新对话
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
