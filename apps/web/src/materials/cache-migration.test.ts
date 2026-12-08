import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, expect, it, vi } from "vitest";

const opened: Dexie[] = [];
afterEach(async () => {
  opened.splice(0).forEach((db) => db.close());
  await Dexie.delete("solvemate-materials");
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([2, 3, 4])(
  "upgrades cache version %i removes retired question/page-text caches while preserving PDFs and annotations",
  async (version) => {
    const old = new Dexie("solvemate-materials");
    opened.push(old);
    old.version(1).stores({ materials: "id", files: "key", pages: "key" });
    old.version(2).stores({ versions: "key", questions: "key" });
    if (version >= 3) old.version(3).stores({ annotations: "key" });
    if (version === 4) old.version(4).stores({ questions: null });
    if (version < 4)
      await old.table("questions").put({ key: "retired", items: [] });
    await old.table("pages").put({ key: "page-1", text: "不再使用的逐页正文" });
    await old
      .table("files")
      .put({ key: "reader-1", blob: new Blob(["cached PDF"]) });
    await old
      .table("versions")
      .put({ key: "version-1", record: { id: "material-1" } });
    if (version >= 3)
      await old
        .table("annotations")
        .put({ key: "annotation-1", value: { items: [] } });
    old.close();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json([])),
    );
    const { materialApi } = await import("./api");
    await materialApi.list();
    const current = new Dexie("solvemate-materials");
    opened.push(current);
    await current.open();
    expect(current.verno).toBe(5);
    expect(current.tables.map((table) => table.name)).not.toContain(
      "questions",
    );
    expect(current.tables.map((table) => table.name)).not.toContain("pages");
    expect(
      await (await current.table("files").get("reader-1")).blob.text(),
    ).toBe("cached PDF");
    expect(await current.table("versions").get("version-1")).toEqual({
      key: "version-1",
      record: { id: "material-1" },
    });
    if (version >= 3)
      expect(await current.table("annotations").get("annotation-1")).toEqual({
        key: "annotation-1",
        value: { items: [] },
      });
  },
);
