import type {
  AppData,
  Note,
  LearningLocation,
  ReadingReference,
} from "@solvemate/contracts";
import { DataRequestError } from "../refresh/errors";
import { dataEqual } from "../refresh/merge";
import { EditGuard } from "../refresh/useEditRevision";
import {
  createNote,
  editNote,
  moveNote,
  type NoteContent,
  type NoteDestination,
} from "./notes";

/** 一份草稿保留上次提交结果，用完整对象确认自己的写入，不把重试当成新建。 */
export class NoteEdit {
  private attempted?: Note;
  private guard?: EditGuard;
  private destination?: NoteDestination;

  constructor(
    private readonly id: string,
    original?: Note,
  ) {
    if (original) this.guard = new EditGuard(original.revision);
  }

  get needsConfirmation() {
    return !!this.attempted;
  }

  prepare(
    data: AppData,
    value: NoteContent,
    origin?: {
      source: LearningLocation | null;
      subjectId: string | null;
      reference?: ReadingReference;
    },
  ): AppData {
    const current = data.noteLibrary!.notes.find((note) => note.id === this.id);
    const confirmed = !!this.attempted && dataEqual(current, this.attempted);
    if (confirmed) {
      // 回执未到但完整对象已写入：后续修改从这次保存的修订继续。
      this.guard = new EditGuard(current!.revision);
    }
    const destinationChanged =
      this.destination &&
      value.destination &&
      !dataEqual(this.destination, value.destination);
    let next: AppData;
    if (this.guard) {
      this.guard.check(current?.revision);
      next = editNote(data, this.id, value, current!.revision);
      const edited = next.noteLibrary!.notes.find(
        (note) => note.id === this.id,
      )!;
      if (
        confirmed &&
        edited.title === current!.title &&
        edited.content === current!.content
      )
        next = data;
      if (destinationChanged) {
        next = moveNote(
          next,
          this.id,
          value.destination!,
          next.noteLibrary!.notes.find((note) => note.id === this.id)!.revision,
        );
      }
    } else {
      if (current)
        throw new DataRequestError(
          "笔记已变化，输入内容仍保留，请核对已保存的笔记。",
          "revision_conflict",
          409,
        );
      next = createNote(
        data,
        value,
        origin?.source ?? null,
        origin?.subjectId ?? null,
        this.id,
        origin?.reference,
      );
    }
    if (next === data) return data;
    this.destination = value.destination
      ? structuredClone(value.destination)
      : undefined;
    this.attempted = structuredClone(
      next.noteLibrary!.notes.find((note) => note.id === this.id)!,
    );
    return next;
  }
}
