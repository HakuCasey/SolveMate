import { useState } from "react";
import { Dialog } from "radix-ui";
import { Save, X } from "lucide-react";
import styles from "../components/ConversationSwitchDialog.module.css";

export function SkillSaveConflictDialog({
  onChoose,
  onClose,
}: {
  onChoose: (copy: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function choose(copy: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onChoose(copy);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "技能保存失败，请重试。",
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
            <Save size={17} aria-hidden="true" />
            <Dialog.Title>保存技能</Dialog.Title>
            <Dialog.Close
              disabled={busy}
              className={styles.close}
              aria-label="关闭"
            >
              <X size={17} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Dialog.Description>
            已保存的技能在你编辑期间发生了变化。覆盖保存会用当前内容替换它；另存为新技能会保留两个版本。
          </Dialog.Description>
          {error && <p role="alert">{error}</p>}
          <div className={styles.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void choose(true)}
            >
              另存为新技能
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void choose(false)}
            >
              覆盖保存
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
