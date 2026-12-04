import { materialFixtures } from "../content/library.test-support";
import { describe, expect, it } from "vitest";
import type { Material, ReadingSelection } from "@solvemate/contracts";
import { createStudyFixture } from "../data/__fixtures__/study";
import { courses } from "../data/catalog";
import { OfficialLibrary } from "../content/library";
import { makeSnapshot } from "../content/storage";
import { createConversation } from "../state/conversations";
import { createNote, deleteNote, unclassifiedNotebookId } from "../state/notes";
import { removeSubject } from "../state/subjects";
import { noteReference } from "./reference";
import {
  LearningRelations,
  learningMaterialId,
  sourceForNote,
} from "./relations";

const page = {
  materialId: "11111111-1111-4111-8111-111111111111",
  contentVersion: "a".repeat(64),
  pageNumber: 3,
};
const book: ReadingSelection = {
  courseId: "calculus",
  version: "example-1",
  kind: "textbooks",
  itemId: "B001",
  pageNumber: 2,
};
const material = {
  id: page.materialId,
  title: "课堂课本",
  subjectId: "c-language",
} as Material;
const values = {
  title: "理解指针",
  content: "指针保存对象的地址。",
  notebookId: unclassifiedNotebookId,
};
function relations(
  data = createStudyFixture(),
  materials: Material[] = materialFixtures(courses),
) {
  return new LearningRelations(
    data,
    courses,
    materials,
    new OfficialLibrary(makeSnapshot(), data),
  );
}

describe("learning material relations", () => {
  it("reads old note associations at their original version without modifying them", () => {
    const data = createStudyFixture(),
      before = structuredClone(data);
    const source = sourceForNote(data.noteLibrary!.notes[0])!;
    expect(source).toMatchObject({
      materialId: "calculus:textbooks:B001",
      pageNumber: 1,
      contentVersion: "example-1",
    });
    expect(
      relations(data)
        .related(source)
        .notes.map((note) => note.id),
    ).toContain("N001");
    expect(relations(data).material(source).available).toBe(true);
    expect(data).toEqual(before);
    expect(
      sourceForNote({ ...data.noteLibrary!.notes[0], origins: [] }),
    ).toBeNull();
  });
  it("groups a book across chapters and versions but keeps each exact original location", () => {
    const data = createStudyFixture();
    const chapter2 = { ...book, chapterIndex: 1, version: "b".repeat(64) };
    const first = createConversation(data, book),
      second = createConversation(data, chapter2);
    data.conversations = [first, second];
    expect(learningMaterialId(book)).toBe(learningMaterialId(chapter2));
    expect(relations(data).related(book).conversations).toHaveLength(2);
    expect(second.selection).toEqual(chapter2);
    expect(
      relations(data).related({ ...book, itemId: "other-book" }).conversations,
    ).toEqual([]);
    expect(
      relations(data).related({
        ...book,
        kind: "textbooks",
        itemId: "other-book",
      }).conversations,
    ).toEqual([]);
  });
  it("indexes actual message citations, deduplicates a conversation and excludes deleted records", () => {
    const data = createStudyFixture();
    const conversation = createConversation(data, book);
    const quoted = {
      title: "课堂课本",
      content: "指针",
      material: page,
      selection: null,
    };
    conversation.messages = [
      { id: "u1", role: "user", content: "解释", references: [quoted, quoted] },
      { id: "u2", role: "user", content: "追问", reference: quoted },
    ];
    const archived = {
      ...conversation,
      id: "archived",
      status: "archived" as const,
      lastActivityAt: 100,
    };
    conversation.lastActivityAt = 200;
    data.conversations = [
      archived,
      conversation,
      { ...conversation, id: "deleted", status: "deleted" },
    ];
    expect(
      relations(data, [material])
        .related(page)
        .conversations.map((item) => item.id),
    ).toEqual([conversation.id, "archived"]);
    expect(relations(data).related(book).conversations).toHaveLength(2);
  });
  it("finds conversations that started from or referenced a note and keeps its exact source", () => {
    const data = createNote(
      createStudyFixture(),
      values,
      page,
      "c-language",
      "note-bidirectional",
    );
    const note = data.noteLibrary!.notes.find(
      (item) => item.id === "note-bidirectional",
    )!;
    const reference = noteReference(note);
    const started = {
      ...createConversation(data),
      noteId: note.id,
      lastActivityAt: 10,
    };
    const cited = createConversation(data);
    cited.status = "archived";
    cited.lastActivityAt = 20;
    cited.messages = [
      {
        id: "quote-note",
        role: "user",
        content: "参照笔记",
        readingContext: reference,
        references: [reference, reference],
      },
    ];
    data.conversations = [
      createConversation(data),
      started,
      cited,
      { ...cited, id: "deleted-note-conversation", status: "deleted" },
      { ...started, id: "different-note-conversation", noteId: "other-note" },
    ];

    const linked = relations(data, [material]).relatedToNote(note);
    expect(linked.conversations.map((item) => item.id)).toEqual([
      cited.id,
      started.id,
    ]);
    expect(linked.origins).toEqual([
      expect.objectContaining({ location: page, available: true }),
    ]);
  });
  it("preserves source and relations after upload rename, move and deletion", () => {
    let data = createStudyFixture();
    data.conversations = [
      createConversation(
        data,
        null,
        data.defaultRobotId,
        null,
        "new",
        null,
        page,
      ),
    ];
    data = createNote(data, values, page, "c-language", "note-upload");
    const source = structuredClone(page);
    const moved = { ...material, title: "指针讲义", subjectId: "calculus" };
    let index = relations(data, [moved]);
    expect(index.material(page)).toMatchObject({
      title: "指针讲义",
      subjectId: "calculus",
      position: "第 3 页",
    });
    expect(index.related({ ...page, pageNumber: 9 })).toMatchObject({
      conversations: [data.conversations[0]],
      notes: [data.noteLibrary!.notes[0]],
    });
    index = relations(data, [{ ...moved, deletedAt: 100 }]);
    expect(index.material(page)).toMatchObject({
      removed: true,
      available: true,
    });
    expect(index.related(page).notes).toHaveLength(1);
    expect(sourceForNote(data.noteLibrary!.notes[0])).toEqual(source);
  });
  it("keeps historical note sources after subject deletion, and does not associate a same-named upload", () => {
    let data = createNote(
      createStudyFixture(),
      values,
      book,
      "calculus",
      "note-book",
    );
    data = removeSubject(data, courses, "calculus");
    const index = relations(data, [
      ...materialFixtures(courses).map((item) => ({
        ...item,
        deletedAt: item.subjectId === "calculus" ? 1 : null,
      })),
      { ...material, title: "高等数学示例教材" },
    ]);
    expect(index.material(book)).toMatchObject({
      removed: true,
      available: true,
    });
    expect(index.related(book).notes.map((item) => item.id)).toEqual([
      "note-book",
      "N001",
      "N002",
    ]);
    expect(index.related(page).notes).toEqual([]);
  });
  it("retains a missing source visibly and removes relations when their note is deleted", () => {
    const data = createNote(
      createStudyFixture(),
      values,
      page,
      null,
      "note-missing",
    );
    expect(relations(data).material(page)).toMatchObject({
      available: false,
      title: "原资料不可用",
    });
    expect(relations(data).related(page).notes).toHaveLength(1);
    expect(
      relations(deleteNote(data, "note-missing", 1)).related(page).notes,
    ).toEqual([]);
    expect(
      relations(data).related({
        ...page,
        materialId: "22222222-2222-4222-8222-222222222222",
      }).notes,
    ).toEqual([]);
  });
  it("does not assign unrelated ordinary conversations or independent notes to a material", () => {
    const data = createNote(
      createStudyFixture(),
      values,
      null,
      null,
      "note-independent",
    );
    data.conversations = [createConversation(data)];
    data.noteLibrary!.notes = data.noteLibrary!.notes.filter(
      (note) => !["N001", "N002"].includes(note.id),
    );
    expect(relations(data).related(book)).toEqual({
      notes: [],
      conversations: [],
    });
    expect(sourceForNote(data.noteLibrary!.notes[0])).toBeNull();
  });
});

describe("linked reading context", () => {
  it("requires an explicit PDF page and does not infer a chapter's first page", async () => {
    const data = createStudyFixture();
    const library = new OfficialLibrary(makeSnapshot([], []), data);
    const index = new LearningRelations(
      data,
      courses,
      materialFixtures(courses),
      library,
    );
    const legacySource = { ...book };
    delete legacySource.pageNumber;
    const legacy = index.material(legacySource);
    expect(legacy.readingLabel).toBe("当前版本已不支持该引用方式");
    await expect(legacy.readContext(async () => "Unexpected")).rejects.toThrow(
      "当前版本已不支持该引用方式",
    );
    expect(legacySource.pageNumber).toBeUndefined();
    const material = index.material({ ...book, pageNumber: 2 });
    const reference = await material.readContext(async () => {
      return courses[0].textbooks[0].pdf!.pages[1];
    });
    expect(reference.title).toBe(material.readingLabel);
    expect(reference.material?.pageNumber).toBe(2);
    expect(reference.content).toBe(courses[0].textbooks[0].pdf!.pages[1]);
  });
  it("reads a fixed PDF page and uses its file when the extracted text is empty", async () => {
    const data = createStudyFixture();
    const upload = {
      id: page.materialId,
      title: "C 语言课本",
      currentVersion: page.contentVersion,
      subjectId: "c-language",
    } as Material;
    const material = new LearningRelations(
      data,
      courses,
      [upload],
      new OfficialLibrary(makeSnapshot([], []), data),
    ).material(page);
    const calls: unknown[] = [];
    const reference = await material.readContext(async (location) => {
      calls.push(location);
      return "int *p = &a;";
    });
    expect(calls).toEqual([page]);
    expect(reference).toMatchObject({
      title: "C 语言课本 · 第 3 页",
      material: page,
      quoteKind: "page",
      content: "int *p = &a;",
    });
    const withoutText = await material.readContext(async () => "  ");
    expect(withoutText).toEqual({
      ...reference,
      content: "",
      pageNumbers: [3],
    });
    await expect(
      material.readContext(async () => {
        throw new Error("文件已删除");
      }),
    ).rejects.toThrow("文件已删除");
  });
});

it("uses the same saved material title for community note and chat sources", () => {
  const data = createStudyFixture();
  const item = {
    id: "calculus:textbooks:B001",
    title: "我的课本",
    subjectId: "calculus",
  } as Material;
  const source = {
    materialId: item.id,
    contentVersion: "example-1",
    pageNumber: 2,
  };
  const index = new LearningRelations(
    data,
    courses,
    [item],
    new OfficialLibrary(makeSnapshot(), { ...data, materials: [item] }),
  );
  expect(index.material(source).readingLabel).toBe("我的课本 · 第 2 页");
  expect(index.material(source).source).toEqual(source);
});
