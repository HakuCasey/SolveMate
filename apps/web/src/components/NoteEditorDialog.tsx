import { useState } from "react";
import { Dialog } from "radix-ui";
import { truncateNoteTitle } from "@solvemate/contracts";
import type { LearningLocation, NoteLibrary } from "@solvemate/contracts";
import { useUnsavedForm } from "../refresh/drafts";
import { unclassifiedNotebookId, type NoteContent } from "../state/notes";
import styles from "./NoteManagement.module.css";
import editor from "./NoteEditorDialog.module.css";
import { NotebookDestinationSelect } from "./NotebookDestinationSelect";

export interface NoteEditorTarget {
  id: string;
  source: LearningLocation | null;
}
export function NoteEditorDialog({
  target,
  library,
  sourceLabel,
  onSave,
  onClose,
}: {
  target: NoteEditorTarget;
  library: NoteLibrary;
  sourceLabel: string;
  onSave: (value: NoteContent) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState<NoteContent>({
    title: "",
    content: "",
    notebookId: unclassifiedNotebookId,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty =
    !!value.title ||
    !!value.content ||
    value.destination?.kind === "new" ||
    value.notebookId !== unclassifiedNotebookId;
  const release = useUnsavedForm(`note-editor:${target.id}`, dirty);
  function close() {
    if (saving) return;
    release();
    onClose();
  }
  async function save() {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      await onSave(value);
      release();
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "笔记未能保存，请重试。",
      );
    } finally {
      setSaving(false);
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
          className={`${styles.dialog} ${editor.editor}`}
          aria-describedby="note-editor-source"
          onInteractOutside={(event) => {
            if (dirty || saving) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (dirty || saving) event.preventDefault();
          }}
        >
          <Dialog.Title>记录笔记</Dialog.Title>
          <Dialog.Description id="note-editor-source">
            {sourceLabel || "独立笔记"}
          </Dialog.Description>
          <label>
            标题
            <input
              disabled={saving}
              value={value.title}
              placeholder="为笔记起一个标题"
              onChange={(event) =>
                setValue({
                  ...value,
                  title: truncateNoteTitle(event.target.value),
                })
              }
            />
          </label>
          <NotebookDestinationSelect
            library={library}
            value={
              value.destination ?? {
                kind: "existing",
                notebookId: value.notebookId,
              }
            }
            disabled={saving}
            onChange={(destination) =>
              setValue({
                ...value,
                destination,
                ...(destination.kind === "existing"
                  ? { notebookId: destination.notebookId }
                  : {}),
              })
            }
          />
          <label>
            正文
            <textarea
              disabled={saving}
              value={value.content}
              maxLength={100000}
              placeholder="写下你的理解、疑问或想法，支持 Markdown。"
              onChange={(event) =>
                setValue({ ...value, content: event.target.value })
              }
            />
          </label>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <div className={styles.actions}>
            <button disabled={saving} onClick={close}>
              取消
            </button>
            <button
              className={styles.primary}
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? "正在保存…" : "保存笔记"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
