import { AlertDialog } from "radix-ui";
import {
  canSaveNoteDraft,
  type NoteDraft,
  type NoteExitKind,
} from "./useNoteDraft";
import styles from "./NoteManagement.module.css";

export function NoteExitDialog({
  draft,
  kind,
  onContinue,
  onDiscard,
  onSave,
}: {
  draft: NoteDraft;
  kind: NoteExitKind;
  onContinue: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const action =
    kind === "switch" ? "切换" : kind === "close" ? "关闭" : "离开";
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onContinue();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={styles.overlay} />
        <AlertDialog.Content
          className={`${styles.dialog} ${styles.noteExit}`}
          onEscapeKeyDown={(event) => {
            if (draft.saving) event.preventDefault();
          }}
        >
          <AlertDialog.Title>笔记有未保存的修改</AlertDialog.Title>
          <AlertDialog.Description>
            「{draft.title.trim() || "未命名笔记"}」的修改尚未保存。
          </AlertDialog.Description>
          {draft.error && (
            <p
              className={styles.error}
              role={draft.error.startsWith("已切换") ? "status" : "alert"}
            >
              {draft.error}
            </p>
          )}
          {kind !== "cancel" && !canSaveNoteDraft(draft) && (
            <p>保存前请填写标题和正文。</p>
          )}
          <div className={styles.actions}>
            <AlertDialog.Cancel disabled={draft.saving}>
              继续编辑
            </AlertDialog.Cancel>
            <button type="button" disabled={draft.saving} onClick={onDiscard}>
              {kind === "cancel" ? "放弃修改" : `放弃并${action}`}
            </button>
            {kind !== "cancel" && (
              <button
                type="button"
                className={styles.primary}
                disabled={draft.saving || !canSaveNoteDraft(draft)}
                onClick={onSave}
              >
                {draft.saving ? "保存中…" : `保存并${action}`}
              </button>
            )}
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
