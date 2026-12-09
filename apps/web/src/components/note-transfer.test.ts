import { describe, expect, it } from "vitest";
import { createStudyFixture } from "../data/__fixtures__/study";
import { importNotes, unclassifiedNotebookId } from "../state/notes";
import { exportMarkdownNotes, readNoteTransfer } from "./note-transfer";

describe("title-only note file exchange", () => {
  it.each([false, true])(
    "preserves empty content through Markdown/ZIP export and import (%s)",
    async (archive) => {
      const data = createStudyFixture();
      const note = {
        ...data.noteLibrary!.notes[0],
        title: "仅有标题",
        content: "",
        origins: [],
      };
      const signal = new AbortController().signal;
      const blob = await exportMarkdownNotes([note], archive, () => "", signal);
      const file = new File([blob], archive ? "笔记.zip" : "笔记.md");
      const transfer = await readNoteTransfer(file, signal);
      const notes = await transfer.prepare(signal);
      expect(notes).toEqual([
        { title: note.title, content: "", sourceLabels: [] },
      ]);
      const imported = importNotes(data, unclassifiedNotebookId, [
        { ...notes[0], id: "imported-title-only" },
      ]);
      expect(imported.noteLibrary!.notes.at(-1)).toMatchObject({
        id: "imported-title-only",
        title: note.title,
        content: "",
      });
    },
  );
});
