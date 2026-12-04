import styles from "./EditorSaveBar.module.css";

interface EditorSaveBarProps {
  status?: string;
  error?: boolean;
  cancelDisabled: boolean;
  saveDisabled: boolean;
  saveLabel?: string;
  onCancel: () => void;
  onSave: () => void;
}

export function EditorSaveBar({
  status,
  error,
  cancelDisabled,
  saveDisabled,
  saveLabel = "保存",
  onCancel,
  onSave,
}: EditorSaveBarProps) {
  return (
    <footer className={styles.bar} aria-label="编辑操作">
      <p
        className={styles.status}
        role={error ? "alert" : "status"}
        data-error={error || undefined}
        title={status || undefined}
      >
        {status}
      </p>
      <div className={styles.actions}>
        <button type="button" disabled={cancelDisabled} onClick={onCancel}>
          取消修改
        </button>
        <button
          type="button"
          className={styles.save}
          disabled={saveDisabled}
          onClick={onSave}
        >
          {saveLabel}
        </button>
      </div>
    </footer>
  );
}
