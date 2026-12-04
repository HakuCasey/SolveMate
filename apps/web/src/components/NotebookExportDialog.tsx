import { NotebookPen } from "lucide-react";
import type { Note, Notebook, NoteOrigin } from "@solvemate/contracts";
import { exportNotebook } from "./notebook-export";
import { ExportDialog } from "./ExportDialog";
import { exportMarkdownNotes, noteExportExtension } from "./note-transfer";

export function NotebookExportDialog({
  notebook,
  notes,
  tags,
  originLabel,
  onClose,
  format,
  singleNote = false,
  unsavedNoteId,
}: {
  notebook: Notebook;
  notes: Note[];
  tags: Record<string, string>;
  originLabel: (origin: NoteOrigin) => string;
  onClose: () => void;
  format: "pdf" | "markdown";
  singleNote?: boolean;
  unsavedNoteId?: string;
}) {
  const pdf = format === "pdf";
  const name = singleNote ? notes[0].title : notebook.title;
  return (
    <ExportDialog
      title={singleNote ? "导出笔记" : "笔记本导出"}
      name={name}
      icon={NotebookPen}
      extension={pdf ? "pdf" : noteExportExtension(notes, !singleNote)}
      description={singleNote ? name : `${name} · ${notes.length} 篇笔记`}
      generate={(signal) => {
        if (notes.some(({ id }) => id === unsavedNoteId))
          throw new Error("请先保存笔记的修改，再导出。");
        return pdf
          ? exportNotebook(notebook, notes, tags, signal, originLabel)
          : exportMarkdownNotes(notes, !singleNote, originLabel, signal);
      }}
      onClose={onClose}
    />
  );
}
