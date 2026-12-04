import { useState } from "react";
import { Dialog } from "radix-ui";
import { NotebookPen } from "lucide-react";
import type { NoteLibrary, ReadingReference } from "@solvemate/contracts";
import { unclassifiedNotebookId, type NoteDestination } from "../state/notes";
import { useUnsavedForm } from "../refresh/drafts";
import { NotebookDestinationSelect } from "./NotebookDestinationSelect";
import styles from "./NoteManagement.module.css";
import editor from "./NoteEditorDialog.module.css";

export function SelectionNoteDialog({
  id,
  reference,
  initialContent = reference.content,
  library,
  onSave,
  onClose,
}: {
  id: string;
  reference: ReadingReference;
  initialContent?: string;
  library: NoteLibrary;
  onSave: (destination: NoteDestination, content: string) => Promise<void>;
  onClose: () => void;
}) {
  const [destination, setDestination] = useState<NoteDestination>({
    kind: "existing",
    notebookId: unclassifiedNotebookId,
  });
  const [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const [content, setContent] = useState(initialContent);
  const release = useUnsavedForm(`selection-note:${id}`, true);
  function close() {
    if (!saving) {
      release();
      onClose();
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={styles.overlay} />
        <Dialog.Content
          data-study-area="note"
          className={`${styles.dialog} ${editor.selection}`}
          onInteractOutside={(event) => {
            if (saving || content !== initialContent) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (saving || content !== initialContent) event.preventDefault();
          }}
        >
          <Dialog.Title>
            <NotebookPen aria-hidden="true" />
            添加到笔记
          </Dialog.Title>
          <NotebookDestinationSelect
            library={library}
            value={destination}
            onChange={setDestination}
            disabled={saving}
            className={editor.destination}
          />
          <div className={editor.selectionBody}>
            <Dialog.Description title={reference.title}>
              {reference.title}
            </Dialog.Description>
            <textarea
              aria-label="笔记正文"
              rows={6}
              maxLength={100000}
              disabled={saving}
              value={content}
              onChange={(event) => setContent(event.target.value)}
            />
          </div>
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <div className={`${styles.actions} ${editor.selectionFooter}`}>
            <button disabled={saving} onClick={close}>
              取消
            </button>
            <button
              className={styles.primary}
              disabled={
                saving ||
                !content.trim() ||
                (destination.kind === "new" && !destination.title.trim())
              }
              onClick={async () => {
                setSaving(true);
                setError("");
                try {
                  await onSave(destination, content);
                  release();
                  onClose();
                } catch (failure) {
                  setError(
                    failure instanceof Error
                      ? failure.message
                      : "保存失败，请重试。",
                  );
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? "正在保存…" : "保存笔记"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
