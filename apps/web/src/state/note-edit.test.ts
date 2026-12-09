import { afterEach, describe, expect, it, vi } from "vitest";
import { createStudyFixture } from "../data/__fixtures__/study";
import { NoteEdit } from "./note-edit";
import { deleteNote, editNote, unclassifiedNotebookId } from "./notes";

afterEach(() => vi.useRealTimers());

const value = {
  title: "待保存的笔记",
  content: "",
  notebookId: unclassifiedNotebookId,
};

describe("note save confirmation", () => {
  it("confirms a created note and notebook without another creation or revision", () => {
    const original = createStudyFixture();
    const edit = new NoteEdit("note-new");
    const input = {
      ...value,
      destination: { kind: "new" as const, title: "新笔记本" },
    };
    const written = edit.prepare(original, input);
    expect(edit.needsConfirmation).toBe(true);
    expect(edit.prepare(written, input)).toBe(written);
    expect(
      written.noteLibrary!.notes.filter((note) => note.id === "note-new"),
    ).toHaveLength(1);
    expect(
      written.noteLibrary!.notebooks.filter(
        (book) => book.title === "新笔记本",
      ),
    ).toHaveLength(1);
    expect(
      original.noteLibrary!.notes.some((note) => note.id === "note-new"),
    ).toBe(false);
  });

  it("confirms its own edit using the complete saved note, including timestamps", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const original = createStudyFixture();
    const note = original.noteLibrary!.notes[0];
    const edit = new NoteEdit(note.id, note);
    const written = edit.prepare(original, value);
    vi.setSystemTime(9000);
    expect(edit.prepare(written, value)).toBe(written);
    expect(written.noteLibrary!.notes[0]).toMatchObject({
      id: note.id,
      origins: note.origins,
      revision: note.revision + 1,
    });
  });

  it.each([false, true])(
    "saves the latest draft after an unacknowledged write (existing: %s)",
    (existing) => {
      const original = createStudyFixture();
      const note = existing ? original.noteLibrary!.notes[0] : undefined;
      const id = note?.id ?? "note-new";
      const edit = new NoteEdit(id, note);
      const written = edit.prepare(original, value);
      const first = written.noteLibrary!.notes.find((item) => item.id === id)!;
      const changed = edit.prepare(written, {
        ...value,
        title: "",
        content: "",
      });
      expect(
        changed.noteLibrary!.notes.find((item) => item.id === id),
      ).toMatchObject({
        id,
        title: "未命名笔记",
        content: "",
        revision: first.revision + 1,
        createdAt: first.createdAt,
        origins: first.origins,
        notebookId: first.notebookId,
      });
    },
  );

  it("retries a write that never reached the service using the latest input", () => {
    const original = createStudyFixture();
    const note = original.noteLibrary!.notes[0];
    const edit = new NoteEdit(note.id, note);
    edit.prepare(original, value);
    const saved = edit.prepare(original, { ...value, content: "重试前改写" });
    expect(saved.noteLibrary!.notes[0]).toMatchObject({
      content: "重试前改写",
      revision: note.revision + 1,
    });
    const reverted = edit.prepare(original, {
      ...value,
      title: note.title,
      content: note.content,
    });
    expect(reverted.noteLibrary!.notes[0]).toMatchObject({
      revision: note.revision + 1,
    });
  });

  it.each([false, true])(
    "does not mistake another window's edit for its own write (existing: %s)",
    (existing) => {
      const original = createStudyFixture();
      const note = existing ? original.noteLibrary!.notes[0] : undefined;
      const id = note?.id ?? "note-new";
      const edit = new NoteEdit(id, note);
      const written = edit.prepare(original, value);
      const saved = written.noteLibrary!.notes.find((item) => item.id === id)!;
      // 正文甚至可以相同；其他窗口推进过修订也不能自动认成自己的保存。
      const other = editNote(written, id, value, saved.revision);
      expect(() => edit.prepare(other, value)).toThrow("已");
      expect(
        other.noteLibrary!.notes.find((item) => item.id === id)!.revision,
      ).toBe(saved.revision + 1);
    },
  );

  it("does not recreate an existing note deleted after an unacknowledged edit", () => {
    const original = createStudyFixture();
    const note = original.noteLibrary!.notes[0];
    const edit = new NoteEdit(note.id, note);
    const written = edit.prepare(original, value);
    const removed = deleteNote(written, note.id, note.revision + 1);
    expect(() => edit.prepare(removed, value)).toThrow("已删除");
    expect(removed.noteLibrary!.notes.some((item) => item.id === note.id)).toBe(
      false,
    );
  });
  it("keeps the original source and moves the same confirmed note if its destination is changed", () => {
    const data = createStudyFixture();
    const source = {
      materialId: "11111111-1111-4111-8111-111111111111",
      contentVersion: "a".repeat(64),
      pageNumber: 3,
    };
    const edit = new NoteEdit("note-source");
    const first = edit.prepare(
      data,
      { ...value, destination: { kind: "new", title: "第一次选择" } },
      { source, subjectId: "c-language" },
    );
    const saved = first.noteLibrary!.notes.find(
      (note) => note.id === "note-source",
    )!;
    const next = edit.prepare(first, {
      ...value,
      destination: { kind: "existing", notebookId: unclassifiedNotebookId },
    });
    expect(
      next.noteLibrary!.notes.find((note) => note.id === saved.id),
    ).toMatchObject({
      origins: saved.origins,
      tagIds: saved.tagIds,
      createdAt: saved.createdAt,
      notebookId: unclassifiedNotebookId,
      revision: saved.revision + 1,
    });
    expect(
      next.noteLibrary!.notes.filter((note) => note.id === saved.id),
    ).toHaveLength(1);
    expect(
      next.noteLibrary!.notebooks.filter((book) => book.title === "第一次选择"),
    ).toHaveLength(1);
  });
});
