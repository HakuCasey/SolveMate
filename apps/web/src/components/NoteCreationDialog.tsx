import { useRef, useState } from "react";
import { FilePlus, Notebook } from "lucide-react";
import { Dialog } from "radix-ui";
import type { NoteLibrary } from "@solvemate/contracts";
import { useUnsavedForm } from "../refresh/drafts";
import { validateNoteDestination, type NoteDestination } from "../state/notes";
import { NotebookDestinationSelect } from "./NotebookDestinationSelect";
import styles from "./NoteManagement.module.css";

type Props = {
  library: NoteLibrary;
  onClose: () => void;
} & (
  | { kind: "notebook"; onConfirm: (title: string) => Promise<void> }
  | {
      kind: "note";
      initial: NoteDestination;
      changeDestination?: boolean;
      onConfirm: (destination: NoteDestination) => void;
    }
);

export function NoteCreationDialog(props: Props) {
  const [destination, setDestination] = useState<NoteDestination>(
    props.kind === "note" ? props.initial : { kind: "new", title: "" },
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const release = useUnsavedForm(
    "note-creation",
    destination.kind === "new" && !!destination.title.trim(),
  );
  const title = destination.kind === "new" ? destination.title : "";
  const isBook = props.kind === "notebook";
  const changing = props.kind === "note" && props.changeDestination;
  const Icon = isBook ? Notebook : FilePlus;

  function change(next: NoteDestination) {
    setDestination(next);
    setError("");
  }

  function close() {
    if (pending.current) return;
    release();
    props.onClose();
  }

  async function confirm() {
    if (pending.current) return;
    setError("");
    try {
      if (props.kind === "note") {
        validateNoteDestination(props.library, destination);
        close();
        props.onConfirm(destination);
        return;
      }
      pending.current = true;
      setSaving(true);
      await props.onConfirm(title);
      pending.current = false;
      close();
    } catch (failure) {
      pending.current = false;
      setSaving(false);
      setError(
        failure instanceof Error ? failure.message : "未能创建笔记本，请重试。",
      );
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
          aria-describedby={undefined}
          onInteractOutside={(event) => {
            if (title.trim() || saving) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (saving) event.preventDefault();
          }}
        >
          <Dialog.Title>
            <Icon aria-hidden="true" />
            {isBook ? "新建笔记本" : changing ? "更换笔记本" : "新建笔记"}
          </Dialog.Title>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            {isBook ? (
              <label className={styles.creationField}>
                <span>名称</span>
                <input
                  value={title}
                  maxLength={80}
                  readOnly={saving}
                  onChange={(event) =>
                    change({ kind: "new", title: event.target.value })
                  }
                />
              </label>
            ) : (
              <NotebookDestinationSelect
                className={styles.creationField}
                library={props.library}
                value={destination}
                onChange={change}
              />
            )}
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <div className={styles.actions}>
              <button type="button" onClick={close} disabled={saving}>
                取消
              </button>
              <button
                type="submit"
                className={styles.primary}
                disabled={
                  saving || (destination.kind === "new" && !title.trim())
                }
              >
                {saving
                  ? "创建中…"
                  : isBook
                    ? "创建"
                    : changing
                      ? "确认"
                      : "开始编辑"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
