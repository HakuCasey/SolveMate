import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { Dialog } from "radix-ui";
import type { Notebook } from "@solvemate/contracts";
import { useUnsavedForm } from "../refresh/drafts";
import type { NoteImportEntry } from "../state/notes";
import { SettingsSelect } from "./SettingsSelect";
import { readNoteTransfer } from "./note-transfer";
import styles from "./NoteManagement.module.css";

export function NoteImportDialog({
  notebooks,
  initialNotebookId,
  onImport,
  onClose,
}: {
  notebooks: Notebook[];
  initialNotebookId: string;
  onImport: (notebookId: string, notes: NoteImportEntry[]) => Promise<void>;
  onClose: () => void;
}) {
  const [notebookId, setNotebookId] = useState(initialNotebookId);
  const [file, setFile] = useState<File>();
  const [phase, setPhase] = useState<"idle" | "preparing" | "saving">("idle");
  const [error, setError] = useState("");
  const active = useRef<{ controller: AbortController; saving: boolean }>(null);
  const prepared = useRef<NoteImportEntry[]>(undefined);
  useEffect(() => () => active.current?.controller.abort(), []);
  const release = useUnsavedForm("note-import", !!file || phase !== "idle");
  const exists = notebooks.some(({ id }) => id === notebookId);

  function close() {
    if (active.current?.saving) return;
    active.current?.controller.abort();
    release();
    onClose();
  }

  async function submit() {
    if (!file || !exists || active.current) return;
    const operation = new AbortController();
    active.current = { controller: operation, saving: false };
    setError("");
    setPhase("preparing");
    try {
      if (!prepared.current) {
        const transfer = await readNoteTransfer(file, operation.signal);
        const notes = await transfer.prepare(operation.signal);
        prepared.current = notes.map((note) => ({
          ...note,
          id: `note-${crypto.randomUUID()}`,
        }));
      }
      operation.signal.throwIfAborted();
      active.current.saving = true;
      setPhase("saving");
      await onImport(notebookId, prepared.current);
      release();
      onClose();
    } catch (failure) {
      if (!operation.signal.aborted) {
        setError(
          failure instanceof Error ? failure.message : "笔记导入失败，请重试。",
        );
        setPhase("idle");
      }
    } finally {
      active.current = null;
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
          className={`${styles.dialog} ${styles.creation}`}
          aria-busy={phase !== "idle"}
          onInteractOutside={(event) => {
            if (file) event.preventDefault();
          }}
          aria-describedby={undefined}
        >
          <Dialog.Title>
            <FileUp aria-hidden="true" />
            导入笔记
          </Dialog.Title>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label>
              笔记文件
              <input
                type="file"
                accept=".md,.zip"
                disabled={phase !== "idle"}
                onChange={(event) => {
                  prepared.current = undefined;
                  setFile(event.target.files?.[0]);
                  setError("");
                }}
              />
            </label>
            <div className={styles.creationField}>
              <SettingsSelect
                label="笔记本"
                value={exists ? notebookId : ""}
                options={notebooks.map(({ id, title }) => ({
                  value: id,
                  name: title,
                }))}
                onValueChange={setNotebookId}
                disabled={phase !== "idle"}
              />
            </div>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <div className={styles.actions}>
              <button
                type="button"
                disabled={phase === "saving"}
                onClick={close}
              >
                取消
              </button>
              <button
                type="submit"
                className={styles.primary}
                disabled={!file || !exists || phase !== "idle"}
              >
                {phase === "saving"
                  ? "正在保存…"
                  : phase === "preparing"
                    ? "正在读取…"
                    : "导入"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
