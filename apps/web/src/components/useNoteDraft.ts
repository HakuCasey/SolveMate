import { useRef, useState } from "react";
import type { Note } from "@solvemate/contracts";
import { EditGuard } from "../refresh/useEditRevision";
import { useUnsavedForm } from "../refresh/drafts";
import type { NoteDestination } from "../state/notes";
import type { NoteMode } from "./note-format";

export type NoteDraftChange = Partial<
  Pick<Note, "title" | "content"> & { mode: NoteMode; error: string }
>;
export type NoteDraft = Required<NoteDraftChange> & {
  id: string;
  saving: boolean;
} & (
    | { kind: "edit"; original: Note; guard: EditGuard }
    | { kind: "new"; destination: NoteDestination }
  );

export type NoteExitKind = "switch" | "close" | "leave" | "cancel";
type NoteExit = {
  kind: NoteExitKind;
  proceed: (discardedNewId?: string) => void;
};

export function canSaveNoteDraft(draft: NoteDraft) {
  return !!draft.title.trim() && !!draft.content.trim();
}

function isDirty(draft: NoteDraft) {
  return draft.kind === "edit"
    ? draft.title !== draft.original.title ||
        draft.content !== draft.original.content
    : !!draft.title || !!draft.content;
}

/** 页签持有已打开的编号，当前窗口只持有一份可编辑草稿。 */
export function useNoteDraft(
  save: (draft: NoteDraft) => Promise<void>,
  discardNewTab: (id: string) => void,
) {
  const [draft, setDraft] = useState<NoteDraft>();
  const [exit, setExit] = useState<NoteExit>();
  const writing = useRef(false);
  const hasChanges = !!draft && (draft.saving || isDirty(draft));
  const release = useUnsavedForm("note-page", hasChanges);

  function update(id: string, change: NoteDraftChange) {
    setDraft((current) =>
      current?.id === id && !current.saving
        ? { ...current, ...change }
        : current,
    );
  }

  function begin(note: Note, mode: NoteMode = "visual") {
    setDraft({
      id: note.id,
      kind: "edit",
      original: note,
      title: note.title,
      content: note.content,
      guard: new EditGuard(note.revision),
      saving: false,
      mode,
      error: "",
    });
  }

  function beginCreation(id: string, destination: NoteDestination) {
    setDraft({
      id,
      kind: "new",
      destination,
      title: "",
      content: "",
      saving: false,
      mode: "visual",
      error: "",
    });
  }

  function setDestination(id: string, destination: NoteDestination) {
    setDraft((current) =>
      current?.kind === "new" && current.id === id && !current.saving
        ? { ...current, destination, error: "" }
        : current,
    );
  }

  function finish(discard: boolean, action?: NoteExit) {
    const discardedNewId =
      discard && draft?.kind === "new" ? draft.id : undefined;
    release();
    setDraft(undefined);
    setExit(undefined);
    if (discardedNewId) discardNewTab(discardedNewId);
    action?.proceed(discardedNewId);
  }

  function requestExit(
    kind: NoteExitKind,
    proceed: NoteExit["proceed"] = () => {},
  ) {
    if (writing.current || exit) return;
    if (!draft) return proceed();
    if (isDirty(draft)) setExit({ kind, proceed });
    else finish(true, { kind, proceed });
  }

  async function commit() {
    if (!draft || writing.current || !canSaveNoteDraft(draft)) return;
    if (draft.kind === "edit" && !isDirty(draft)) {
      finish(false, exit);
      return;
    }
    writing.current = true;
    setDraft({ ...draft, saving: true, error: "" });
    try {
      await save(draft);
    } catch (failure) {
      setDraft({
        ...draft,
        saving: false,
        error:
          failure instanceof Error ? failure.message : "笔记未能保存，请重试。",
      });
      return;
    } finally {
      writing.current = false;
    }
    finish(false, exit);
  }

  return {
    draft,
    hasChanges,
    exit,
    update,
    begin,
    beginCreation,
    setDestination,
    requestExit,
    commit,
    continueEditing: () => {
      if (!writing.current) setExit(undefined);
    },
    discard: () => {
      if (!writing.current && exit) finish(true, exit);
    },
  };
}
