import { DataRequestError } from "../refresh/errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalDataController } from "./controller";
import { LocalDataConflictError } from "./index";
import { createStudyFixture } from "../data/__fixtures__/study";
import { createNote, editNote, unclassifiedNotebookId } from "../state/notes";
import { operations } from "../operations/store";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(() => vi.restoreAllMocks());
it.each(["confirmed", "different", "missing"])(
  "reconciles retained writes only when the complete saved result is confirmed (%s)",
  async (result) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const original = createStudyFixture();
    let stored = original;
    const forget = vi.fn(async () => {});
    const controller = new LocalDataController({
      load: async () => stored,
      refresh: async () => ({ value: stored }),
      save: async (value) => {
        stored = value;
        throw new Error("Reply lost");
      },
      forget,
    });
    controller.initialize(original);
    await expect(
      controller.commit((data) =>
        createNote(
          data,
          {
            title: "回执测试",
            content: "已写入",
            notebookId: unclassifiedNotebookId,
          },
          null,
          null,
          `note-${result}`,
        ),
      ),
    ).rejects.toThrow("Reply lost");
    expect(controller.snapshot().recoveries).toHaveLength(1);
    if (result === "different")
      stored = editNote(
        stored,
        `note-${result}`,
        { title: "回执测试", content: "其他窗口已修改" },
        1,
      );
    if (result === "missing") stored = original;
    // 与本次写入无关的设置变化不会使已确认的笔记再次报错。
    stored = { ...stored, settings: { ...stored.settings, fontSize: 19 } };
    await controller.refresh();
    expect(controller.snapshot().recoveries).toHaveLength(
      result === "confirmed" ? 0 : 1,
    );
    expect(forget).toHaveBeenCalledTimes(result === "confirmed" ? 1 : 0);
    expect(
      operations
        .snapshot()
        .failures.some((item) => item.targetId === `note-${result}`),
    ).toBe(result !== "confirmed");
  },
);
describe("saved metadata transactions", () => {
  it("publishes configuration only after saving and preserves events arriving during the save", async () => {
    const gate = deferred(),
      save = vi
        .fn()
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValue(undefined);
    const controller = new LocalDataController({
      load: async () => null,
      save,
    });
    const data = createStudyFixture();
    controller.initialize(data);
    const pending = controller.commit((previous) => ({
      ...previous,
      settings: { ...previous.settings, fontSize: 21 },
    }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    controller.update((previous) =>
      previous
        ? {
            ...previous,
            conversations: previous.conversations.map((item, index) =>
              index
                ? item
                : {
                    ...item,
                    messages: [
                      ...item.messages,
                      {
                        id: "new-result",
                        role: "assistant",
                        content: "保存过程中收到的回复",
                      },
                    ],
                  },
            ),
          }
        : previous,
    );
    expect(controller.snapshot().data?.settings.fontSize).toBe(12);
    gate.resolve();
    await pending;
    expect(controller.snapshot().data?.settings.fontSize).toBe(21);
    expect(
      controller.snapshot().data?.conversations[0].messages.at(-1)?.id,
    ).toBe("new-result");
    expect(save).toHaveBeenCalledTimes(2);
  });
  it("keeps saved configuration on quota failure and allows an explicit retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const save = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("Full", "QuotaExceededError"))
      .mockResolvedValue(undefined);
    const controller = new LocalDataController({
      load: async () => null,
      save,
    });
    const original = createStudyFixture();
    controller.initialize(original);
    const change = (previous: typeof original) => ({
      ...previous,
      settings: { ...previous.settings, fontSize: 21 },
    });
    await expect(controller.commit(change)).rejects.toThrow("Full");
    expect(controller.snapshot().data).toBe(original);
    expect(controller.snapshot().saveState).toBe("error");
    await controller.commit(change);
    expect(controller.snapshot().data?.settings.fontSize).toBe(21);
    expect(controller.snapshot().saveState).toBe("saved");
  });
  it("reports a storage conflict without replacing the loaded data", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const original = createStudyFixture();
    const controller = new LocalDataController({
      load: async () => null,
      save: async () => {
        throw new LocalDataConflictError();
      },
    });
    controller.initialize(original);
    await expect(
      controller.commit((previous) => ({ ...previous })),
    ).rejects.toBeInstanceOf(LocalDataConflictError);
    expect(controller.snapshot().conflict).toBe(true);
    expect(controller.snapshot().data).toBe(original);
  });
  it("rejects overlapping configuration commits instead of racing their saved values", async () => {
    const gate = deferred(),
      controller = new LocalDataController({
        load: async () => null,
        save: () => gate.promise,
      });
    controller.initialize(createStudyFixture());
    const first = controller.commit((previous) => previous);
    await expect(controller.commit((previous) => previous)).rejects.toThrow(
      "正在保存",
    );
    gate.resolve();
    await first;
  });
});

describe("refreshing shared local records", () => {
  it("keeps this window's reading selection while loading other browser edits", async () => {
    const original = createStudyFixture();
    const remote = structuredClone(original);
    remote.conversations[0].title = "另一浏览器改名";
    remote.selection.itemId = "M002";
    const controller = new LocalDataController({
      load: async () => remote,
      save: vi.fn(),
    });
    controller.initialize(original);
    await controller.refresh();
    expect(controller.readData()?.conversations[0].title).toBe(
      "另一浏览器改名",
    );
    expect(controller.readData()?.selection).toEqual(original.selection);
  });
  it("does not replace unsaved changes with a newer server snapshot", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = vi.fn(async () => createStudyFixture());
    const controller = new LocalDataController({
      load,
      save: async () => {
        throw new Error("Unavailable");
      },
    });
    controller.initialize(createStudyFixture());
    controller.update((previous) => ({
      ...previous!,
      settings: { ...previous!.settings, fontSize: 21 },
    }));
    await vi.waitFor(() =>
      expect(controller.snapshot().saveState).toBe("error"),
    );
    await controller.refresh();
    expect(load).toHaveBeenCalledOnce();
    expect(controller.readData()?.settings.fontSize).toBe(21);
  });
});

describe("refresh conflict recovery", () => {
  it("backs up failed saves, refreshes independent edits, and only writes again on explicit retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = createStudyFixture(),
      remote = structuredClone(base);
    remote.settings.appearance = "dark";
    const save = vi
        .fn()
        .mockRejectedValueOnce(new Error("Offline"))
        .mockResolvedValue(undefined),
      preserve = vi.fn(async () => {});
    const controller = new LocalDataController({
      load: async () => base,
      refresh: async () => ({ value: remote }),
      save,
      preserve,
    });
    controller.initialize(base);
    controller.update({
      ...base,
      settings: { ...base.settings, fontSize: 21 },
    });
    await vi.waitFor(() =>
      expect(controller.snapshot().saveState).toBe("error"),
    );
    await controller.refresh();
    expect(controller.readData()?.settings).toMatchObject({
      fontSize: 21,
      appearance: "dark",
    });
    expect(preserve).toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    controller.retry();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1][0].settings.appearance).toBe("dark");
  });
  it("requires resolution of the latest same-field conflict across repeated refreshes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = createStudyFixture(),
      remote = structuredClone(base);
    remote.settings.fontSize = 18;
    const save = vi.fn().mockRejectedValue(new Error("Offline"));
    const controller = new LocalDataController({
      load: async () => remote,
      save,
      preserve: vi.fn(async () => {}),
    });
    controller.initialize(base);
    controller.update({
      ...base,
      settings: { ...base.settings, fontSize: 21 },
    });
    await vi.waitFor(() =>
      expect(controller.snapshot().saveState).toBe("error"),
    );
    await controller.refresh();
    await controller.refresh();
    expect(controller.snapshot().conflicts).toHaveLength(1);
    remote.settings.fontSize = 19;
    await controller.refresh();
    expect(controller.snapshot().conflicts[0].remote).toBe(19);
    await expect(controller.commit((x) => x)).rejects.toThrow("修改冲突");
    controller.resolve(0, "remote");
    expect(controller.readData()?.settings.fontSize).toBe(19);
    expect(controller.snapshot().conflicts).toHaveLength(0);
    expect(save).toHaveBeenCalledTimes(1);
  });
  it("retains a failed transactional candidate even when it was never published", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = createStudyFixture(),
      preserve = vi.fn(async () => {});
    const controller = new LocalDataController({
      load: async () => base,
      save: async () => {
        throw new Error("Offline");
      },
      preserve,
    });
    controller.initialize(base);
    await expect(
      controller.commit((x) => ({
        ...x,
        settings: { ...x.settings, fontSize: 21 },
      })),
    ).rejects.toThrow("Offline");
    await controller.refresh();
    expect(controller.readData()?.settings.fontSize).toBe(12);
    expect(controller.snapshot().recoveries[0].value.settings.fontSize).toBe(
      21,
    );
  });
  it("keeps background message events while a refresh is pending", async () => {
    const pending = deferred(),
      base = createStudyFixture(),
      remote = structuredClone(base);
    remote.settings.appearance = "dark";
    const controller = new LocalDataController({
      load: async () => {
        await pending.promise;
        return remote;
      },
      save: vi.fn(async () => {}),
    });
    controller.initialize(base);
    const refreshing = controller.refresh();
    await Promise.resolve();
    await Promise.resolve();
    controller.update((previous) => ({
      ...previous!,
      conversations: previous!.conversations.map((x, i) =>
        i
          ? x
          : {
              ...x,
              messages: [
                ...x.messages,
                { id: "incoming", role: "assistant", content: "继续生成" },
              ],
            },
      ),
    }));
    pending.resolve();
    await refreshing;
    expect(controller.readData()?.settings.appearance).toBe("dark");
    expect(controller.readData()?.conversations[0].messages.at(-1)?.id).toBe(
      "incoming",
    );
  });
  it("retains the working view when reading or backup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const base = createStudyFixture(),
      controller = new LocalDataController({
        load: async () => {
          throw new Error("Offline");
        },
        save: vi.fn(),
      });
    controller.initialize(base);
    await expect(controller.refresh()).rejects.toThrow("Offline");
    expect(controller.readData()).toBe(base);
    expect(controller.snapshot().refreshError).toBe("Offline");
  });
});

it("displays the current records without merging edits from a previous data directory", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const original = createStudyFixture();
  const current = createStudyFixture();
  current.conversations[0].title = "当前对话";
  const save = vi
    .fn()
    .mockRejectedValueOnce(new LocalDataConflictError())
    .mockResolvedValue(undefined);
  const preserve = vi.fn(async () => {});
  const controller = new LocalDataController({
    load: async () => original,
    refresh: async () => ({ value: current, previousStoreId: "old-store" }),
    save,
    preserve,
  });
  controller.initialize(original);
  controller.update({
    ...original,
    settings: { ...original.settings, fontSize: 21 },
  });
  await vi.waitFor(() => expect(controller.snapshot().saveState).toBe("error"));
  await controller.refresh();
  expect(controller.readData()).toEqual(current);
  expect(controller.snapshot().conflict).toBe(false);
  expect(preserve).toHaveBeenCalledWith(
    expect.objectContaining({
      value: expect.objectContaining({
        settings: expect.objectContaining({ fontSize: 21 }),
      }),
    }),
  );
  await controller.commit((data) => ({
    ...data,
    settings: { ...data.settings, fontSize: 19 },
  }));
  expect(save).toHaveBeenLastCalledWith({
    ...current,
    settings: { ...current.settings, fontSize: 19 },
  });
});

it("keeps failed transactional candidates separately from subsequent working updates", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const base = createStudyFixture(),
    controller = new LocalDataController({
      load: async () => base,
      save: async () => {
        throw new Error("Offline");
      },
      preserve: async () => {},
    });
  controller.initialize(base);
  await expect(
    controller.commit((x) => ({
      ...x,
      settings: { ...x.settings, fontSize: 21 },
    })),
  ).rejects.toThrow();
  controller.update((x) => ({
    ...x!,
    settings: { ...x!.settings, appearance: "dark" },
  }));
  await vi.waitFor(() =>
    expect(controller.snapshot().recoveries.length).toBe(2),
  );
  expect(
    controller
      .snapshot()
      .recoveries.some((x) => x.value.settings.fontSize === 21),
  ).toBe(true);
});

it("restores unsaved old note content using the current metadata without changing its origin", async () => {
  const fixtures = (
    await import("../../../../packages/contracts/fixtures/note-metadata.json")
  ).default;
  const { migrateAppRecords } = await import("../data/migrate-app-records");
  const original = {
    ...createStudyFixture(),
    schemaVersion: 3,
    noteLibrary: {
      ...createStudyFixture().noteLibrary!,
      notes: [fixtures[1].note],
    },
  };
  const base = original as unknown as import("@solvemate/contracts").AppData;
  const pending = structuredClone(base);
  pending.noteLibrary!.notes[0].content = "没有保存成功的笔记内容";
  const current = migrateAppRecords(base);
  const save = vi.fn(async () => {});
  const controller = new LocalDataController({
    load: async () => current,
    save,
    recoveries: async () => [
      { id: "old-write", createdAt: 1, base, value: pending },
    ],
  });
  controller.initialize(current);
  await controller.restoreRecoveries();
  expect(await controller.restoreRecovery("old-write")).toBe(true);
  const note = controller.readData()!.noteLibrary!.notes[0];
  expect(note.content).toBe("没有保存成功的笔记内容");
  expect(note.origins).toEqual(fixtures[1].origins);
  expect(note).not.toHaveProperty("excerpt");
});

it("keeps the workspace available after a read failure and never saves its empty display state", async () => {
  const { createEmptyData: freshData } = await import("../data/catalog");
  const fallback = freshData(),
    save = vi.fn(async () => {}),
    preserve = vi.fn(async () => {});
  const controller = new LocalDataController(
    { load: async () => null, save, preserve },
    fallback,
  );
  controller.failLoad(new Error("记录格式无法读取"));
  expect(controller.readData()).toBe(fallback);
  expect(controller.readData()!.conversations).toEqual([]);
  expect(controller.readData()!.noteLibrary!.notes).toEqual([]);
  controller.update((old) => ({
    ...old!,
    settings: { ...old!.settings, appearance: "dark" },
  }));
  await expect(
    controller.commit((old) => ({
      ...old,
      drafts: { general: { text: "未保存的输入", references: [] } },
    })),
  ).rejects.toThrow("用户数据尚未读取成功");
  expect(save).not.toHaveBeenCalled();
  expect(preserve).toHaveBeenCalled();
  expect(controller.snapshot().loadState).toBe("error");
  const existing = createStudyFixture();
  controller.initialize(existing);
  expect(controller.readData()).toBe(existing);
  expect(controller.snapshot().loadFailure).toBeNull();
  expect(controller.snapshot().recoveries.length).toBeGreaterThan(0);
});

it("retries the failed committed change instead of saving the unchanged old configuration", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const original = createStudyFixture();
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue(undefined);
  const controller = new LocalDataController({
    load: async () => original,
    save,
  });
  controller.initialize(original);
  await expect(
    controller.commit((data) => ({
      ...data,
      settings: { ...data.settings, fontSize: 21 },
    })),
  ).rejects.toThrow("Unavailable");
  expect(controller.readData()?.settings.fontSize).toBe(12);
  await controller.retry();
  expect(controller.readData()?.settings.fontSize).toBe(21);
  expect(save.mock.lastCall?.[0].settings.fontSize).toBe(21);
});

it("reports the robot operation on a stale-window save and preserves that window's data", async () => {
  const { operations } = await import("../operations/store");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const before = createStudyFixture();
  const controller = new LocalDataController({
    load: async () => before,
    save: async () => {
      throw new LocalDataConflictError();
    },
  });
  controller.initialize(before);
  await expect(
    controller.commit((previous) => ({
      ...previous,
      robots: previous.robots.map((robot, index) =>
        index ? robot : { ...robot, name: "另一窗口改名" },
      ),
    })),
  ).rejects.toBeInstanceOf(LocalDataConflictError);
  expect(controller.readData()?.robots).toEqual(before.robots);
  expect(
    operations
      .snapshot()
      .diagnostics.find((item) => item.label === "重命名机器人配置")?.status,
  ).toBe("failed");
});

it("接手时等待本页未完成的提交，明确被其他窗口拒绝的操作不留待重放", async () => {
  const base = createStudyFixture();
  const gate = deferred();
  const refresh = vi.fn(async () => ({ value: base }));
  const preserve = vi.fn();
  const controller = new LocalDataController({
    load: async () => base,
    save: async () => {},
    refresh,
    preserve,
    saveRecords: async () => {
      await gate.promise;
      throw new DataRequestError("busy", "item_in_use", 409);
    },
  });
  controller.initialize(base);
  const pending = controller.commit((data) => ({
    ...data,
    robots: data.robots.slice(1),
  }));
  const reading = controller.refreshForOpen();
  expect(refresh).not.toHaveBeenCalled();
  gate.resolve();
  await expect(pending).rejects.toThrow("busy");
  await reading;
  expect(refresh).toHaveBeenCalled();
  expect(preserve).not.toHaveBeenCalled();
  expect(controller.snapshot().recoveries).toEqual([]);
});
