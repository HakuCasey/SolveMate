import { afterEach, expect, it, vi } from "vitest";
import { createStudyFixture } from "../data/__fixtures__/study";
import { operations } from "../operations/store";
import { createNote, deleteNote, editNote } from "../state/notes";
import { applyRecords, type RecordChange } from "./application-records";
import { LocalDataController } from "./controller";
import type { UnsavedRecord } from "./index";

afterEach(() => {
  for (const item of operations.snapshot().failures)
    operations.resolve(item.key);
  vi.restoreAllMocks();
});

function scenario() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let saved = createStudyFixture();
  const pending = new Map<string, UnsavedRecord>();
  let offline = true;
  let changed = false;
  const saveRecords = vi.fn(async (changes: RecordChange[]) => {
    if (offline) throw new Error("Offline");
    saved = applyRecords(saved, changes);
    return changes;
  });
  const preserve = vi.fn(async (record: UnsavedRecord) => {
    pending.set(record.id, structuredClone(record));
  });
  const refresh = vi.fn(async () => ({
    value: saved,
    changes: changed ? undefined : [],
  }));
  const recoveries = vi.fn(async () => structuredClone([...pending.values()]));
  const open = () => {
    const controller = new LocalDataController({
      save: async () => {
        throw new Error("Unexpected snapshot write");
      },
      load: async () => saved,
      refresh,
      saveRecords,
      preserve,
      forget: async (id) => {
        pending.delete(id);
      },
      recoveries,
    });
    controller.initialize(saved);
    return controller;
  };
  const controller = open();
  const note = saved.noteLibrary!.notes[0];
  async function failFont() {
    controller.update((x) => ({
      ...x!,
      settings: { ...x!.settings, chatFontSize: 19 },
    }));
    await vi.waitFor(() => expect(failure("修改显示设置")).toBeDefined());
  }
  return {
    controller,
    open,
    pending,
    recoveries,
    preserve,
    refresh,
    saveRecords,
    note,
    failFont,
    read: () => saved,
    editElsewhere: () => {
      saved = editNote(
        saved,
        note.id,
        { title: note.title, content: "另一窗口的新正文" },
        note.revision,
      );
      changed = true;
    },
    setRemoteFont: () => {
      saved = { ...saved, settings: { ...saved.settings, chatFontSize: 17 } };
      changed = true;
    },
    online: () => {
      offline = false;
    },
    edit: () =>
      controller.commit((x) =>
        editNote(
          x,
          note.id,
          { title: note.title, content: "重启后应能找回" },
          note.revision,
        ),
      ),
    remove: () =>
      controller.commit((x) => deleteNote(x, note.id, note.revision)),
  };
}
const failure = (label: string) =>
  operations.snapshot().failures.find((item) => item.label === label);

it("retries only the selected setting even when an earlier deletion also failed", async () => {
  const s = scenario();
  await expect(s.remove()).rejects.toThrow("Offline");
  await s.failFont();
  s.online();
  const key = failure("修改显示设置")!.key;
  await s.controller.retry("records:unknown");
  await s.controller.retry();
  expect(s.saveRecords).toHaveBeenCalledTimes(2);
  await s.controller.retry(key);
  expect(s.read().noteLibrary!.notes).toContainEqual(s.note);
  expect(s.read().settings.chatFontSize).toBe(19);
  expect(failure("删除笔记")).toBeDefined();
  expect(failure("修改显示设置")).toBeUndefined();
  expect(s.controller.snapshot().saveState).toBe("error");
  await s.controller.retry(key);
  expect(s.saveRecords).toHaveBeenCalledTimes(3);
});
it("keeps a failed font change pending after a PDF selection succeeds", async () => {
  const s = scenario();
  await s.failFont();
  const key = failure("修改显示设置")!.key;
  s.online();
  const location = { materialId: "pdf", contentVersion: "v1", pageNumber: 2 };
  s.controller.update((x) => ({ ...x!, materialSelection: location }));
  await vi.waitFor(() => expect(s.read().materialSelection).toEqual(location));
  expect(s.read().settings.chatFontSize).not.toBe(19);
  expect(s.controller.snapshot().saveState).toBe("error");
  expect(failure("修改显示设置")?.key).toBe(key);
  await s.controller.retry(key);
  expect(s.read().settings.chatFontSize).toBe(19);
  expect(s.read().materialSelection).toEqual(location);
  expect(s.controller.snapshot().saveState).toBe("saved");
  expect(s.pending.size).toBe(0);
});
it("restores the failed note action after restart and keeps a single retry through another outage", async () => {
  const s = scenario();
  await expect(s.edit()).rejects.toThrow("Offline");
  const original = failure("更新笔记")!;
  operations.resolve(original.key);
  const reopened = s.open();
  await reopened.restoreRecoveries();
  expect(failure("更新笔记")?.targetId).toBe(s.note.id);
  expect(s.read().noteLibrary!.notes).toContainEqual(s.note);
  await reopened.retry(failure("更新笔记")!.key);
  expect(s.pending.size).toBe(1);
  s.online();
  await reopened.retry(failure("更新笔记")!.key);
  expect(s.read().noteLibrary!.notes[0].content).toBe("重启后应能找回");
  expect(s.pending.size).toBe(0);
  expect(failure("更新笔记")).toBeUndefined();
  expect(reopened.snapshot().saveState).toBe("saved");
});
it("keeps a remote edit when the user declines to retry a conflicting deletion", async () => {
  const s = scenario();
  await expect(s.remove()).rejects.toThrow();
  s.editElsewhere();
  s.online();
  await s.controller.retry(failure("删除笔记")!.key);
  expect(s.controller.snapshot().conflicts).toHaveLength(1);
  s.controller.resolve(0, "remote");
  expect(s.controller.readData()?.noteLibrary!.notes).toEqual(
    s.read().noteLibrary!.notes,
  );
  expect(s.saveRecords).toHaveBeenCalledTimes(1);
  expect(s.pending.size).toBe(0);
  expect(failure("删除笔记")).toBeUndefined();
});
it.each(["local", "remote"] as const)(
  "keeps the %s choice after a competing font edit",
  async (choice) => {
    const s = scenario();
    await s.failFont();
    const key = failure("修改显示设置")!.key;
    s.setRemoteFont();
    s.online();
    await s.controller.retry(key);
    expect(s.controller.snapshot().conflicts).toHaveLength(1);
    s.controller.resolve(0, choice);
    await s.controller.retry(key);
    expect(s.read().settings.chatFontSize).toBe(choice === "local" ? 19 : 17);
    expect(s.controller.snapshot().conflicts).toHaveLength(0);
    expect(s.pending.size).toBe(0);
  },
);
it("reconciles a manual resubmission of the note without clearing a failed setting", async () => {
  const s = scenario();
  await s.failFont();
  await expect(s.edit()).rejects.toThrow();
  s.online();
  await s.edit();
  expect(s.pending.size).toBe(1);
  expect(failure("更新笔记")).toBeUndefined();
  expect(failure("修改显示设置")).toBeDefined();
  expect(s.read().settings.chatFontSize).not.toBe(19);
  await s.controller.retry(failure("修改显示设置")!.key);
  expect(s.read().noteLibrary!.notes[0].content).toBe("重启后应能找回");
});
it("uses the last confirmed value when the user adjusts a failed font again", async () => {
  const s = scenario();
  await s.failFont();
  s.online();
  s.controller.update((x) => ({
    ...x!,
    settings: { ...x!.settings, chatFontSize: 20 },
  }));
  await vi.waitFor(() => expect(s.read().settings.chatFontSize).toBe(20));
  expect(s.saveRecords.mock.lastCall![0][0].before!.value).toMatchObject({
    fontSize: s.read().settings.fontSize,
  });
  expect(s.saveRecords.mock.lastCall![0][0].before!.value).not.toMatchObject({
    chatFontSize: 19,
  });
  expect(s.pending.size).toBe(0);
});
it("finishes a competing note edit when the saved text is selected", async () => {
  const s = scenario();
  await expect(s.edit()).rejects.toThrow();
  s.editElsewhere();
  s.online();
  await s.controller.retry(failure("更新笔记")!.key);
  expect(s.controller.snapshot().conflicts).toHaveLength(1);
  s.controller.resolve(0, "remote");
  expect(s.controller.readData()?.noteLibrary!.notes[0]).toEqual(
    s.read().noteLibrary!.notes[0],
  );
  expect(s.pending.size).toBe(0);
  expect(s.controller.snapshot().saveState).toBe("saved");
});
it("does not carry a failed setting into a note retry after restart", async () => {
  const s = scenario();
  await s.failFont();
  await expect(s.edit()).rejects.toThrow();
  for (const item of operations.snapshot().failures)
    operations.resolve(item.key);
  const next = s.open();
  await next.restoreRecoveries();
  s.online();
  const key = failure("更新笔记")!.key;
  await Promise.all([next.retry(key), next.retry(key)]);
  expect(s.saveRecords).toHaveBeenCalledTimes(3);
  expect(s.read().settings.chatFontSize).not.toBe(19);
  expect(s.read().noteLibrary!.notes[0].content).toBe("重启后应能找回");
  expect(s.pending.size).toBe(1);
  expect(failure("修改显示设置")).toBeDefined();
});

it("reconciles a newly created note saved from the original editor with new timestamps", async () => {
  const s = scenario();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  const submit = () =>
    s.controller.commit((data) =>
      createNote(
        data,
        { title: "新笔记", content: "", notebookId: s.note.notebookId },
        null,
        null,
        "note-save-again",
      ),
    );
  await expect(submit()).rejects.toThrow("Offline");
  now.mockReturnValue(Date.now() + 2000);
  s.online();
  await submit();
  expect(
    s.read().noteLibrary!.notes.filter((n) => n.id === "note-save-again"),
  ).toHaveLength(1);
  expect(s.pending.size).toBe(0);
  expect(s.controller.snapshot().saveState).toBe("saved");
});

it("keeps readable edits recoverable when another backup cannot be read", async () => {
  const s = scenario();
  await expect(s.edit()).rejects.toThrow("Offline");
  operations.resolve(failure("更新笔记")!.key);
  const [row] = s.pending.values();
  s.pending.set("invalid", {
    ...row,
    id: "invalid",
    value: { ...row.value, schemaVersion: 999 } as unknown as typeof row.value,
  });
  const next = s.open();
  await next.restoreRecoveries();
  const read = failure("读取未保存的修改")!;
  expect(read).toBeDefined();
  expect(failure("更新笔记")?.targetId).toBe(s.note.id);
  await next.retry(read.key);
  expect(next.snapshot().recoveries).toHaveLength(1);
  expect(s.saveRecords).toHaveBeenCalledTimes(1);
  s.online();
  await next.retry(failure("更新笔记")!.key);
  expect(s.read().noteLibrary!.notes[0].content).toBe("重启后应能找回");
  expect([...s.pending.keys()]).toEqual(["invalid"]);
  s.pending.delete("invalid");
  await next.retry(read.key);
  expect(failure("读取未保存的修改")).toBeUndefined();
});

it("warns when both saving and backing up fail and keeps the edit in memory for retry", async () => {
  const s = scenario();
  s.preserve.mockRejectedValueOnce(new Error("QuotaExceededError"));
  await expect(s.edit()).rejects.toThrow("Offline");
  const edit = failure("更新笔记")!;
  expect(edit.guidance).toContain("保持页面打开");
  expect(s.pending.size).toBe(0);
  s.online();
  await s.controller.retry(edit.key);
  expect(s.read().noteLibrary!.notes[0].content).toBe("重启后应能找回");
  expect(failure("更新笔记")).toBeUndefined();
});

it("reports a failed read during retry without resubmitting the deletion", async () => {
  const s = scenario();
  await expect(s.remove()).rejects.toThrow("Offline");
  const key = failure("删除笔记")!.key;
  s.online();
  s.refresh.mockRejectedValueOnce(new Error("读取失败"));
  await s.controller.retry(key);
  expect(failure("删除笔记")?.error).toContain("读取");
  expect(s.saveRecords).toHaveBeenCalledTimes(1);
  expect(s.pending.size).toBe(1);
  await s.controller.retry(key);
  expect(s.read().noteLibrary!.notes).not.toContainEqual(s.note);
  expect(s.pending.size).toBe(0);
});

it("retries reading the backup store without writing the retrieved edit", async () => {
  const s = scenario();
  await expect(s.edit()).rejects.toThrow();
  operations.resolve(failure("更新笔记")!.key);
  const next = s.open();
  s.recoveries.mockRejectedValueOnce(new Error("IndexedDB unavailable"));
  await next.restoreRecoveries();
  expect(next.snapshot().loadState).toBe("ready");
  expect(failure("更新笔记")).toBeUndefined();
  await next.retry(failure("读取未保存的修改")!.key);
  expect(failure("读取未保存的修改")).toBeUndefined();
  expect(failure("更新笔记")?.targetId).toBe(s.note.id);
  expect(s.saveRecords).toHaveBeenCalledTimes(1);
});
