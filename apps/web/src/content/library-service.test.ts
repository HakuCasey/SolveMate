import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { libraryFixture } from "./library.test-support";
import { OfficialLibrary } from "./library";
import { OfficialLibraryService } from "./library-service";
import { materialApi } from "../materials/api";
afterEach(() => vi.restoreAllMocks());
describe("community acquisition delegates to the shared material service", () => {
  it("reactivates only the selected material with its revision", async () => {
    const { data, snapshot } = await libraryFixture();
    const item = data.materials[0];
    item.deletedAt = 200;
    const activate = vi.spyOn(materialApi, "activate").mockResolvedValue(item);
    const refresh = vi.fn(async () => undefined);
    const service = new OfficialLibraryService({
      read: () => new OfficialLibrary(snapshot, data),
      refresh,
      load: refresh,
      install: vi.fn(),
    });
    await service.acquire(item.id);
    expect(activate).toHaveBeenCalledExactlyOnceWith(item, item.currentVersion);
    expect(refresh).toHaveBeenCalledTimes(3);
  });
  it("reports persistence failure without rewriting metadata in app records", async () => {
    const { data, snapshot } = await libraryFixture();
    const before = structuredClone(data);
    vi.spyOn(materialApi, "activate").mockRejectedValue(
      new Error("Disk unavailable"),
    );
    const service = new OfficialLibraryService({
      read: () => new OfficialLibrary(snapshot, data),
      refresh: async () => {},
      load: async () => {},
      install: vi.fn(),
    });
    await expect(service.acquire(data.materials[0].id)).rejects.toThrow(
      "Disk unavailable",
    );
    expect(data).toEqual(before);
    expect(service.snapshot()).toEqual({
      busy: false,
      error: "Disk unavailable",
    });
  });
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const fails of [false, true]) {
  it(`waits for the same material operation and reads the ${fails ? "retained" : "activated"} version`, async () => {
    const { data, snapshot, saved } = await libraryFixture();
    const item = data.materials[0];
    const oldVersion = item.currentVersion;
    const nextVersion = "f".repeat(64);
    const next = {
      ...saved,
      version: nextVersion,
      course: { ...saved.course, version: nextVersion },
    };
    snapshot.installed.push(next);
    snapshot.allCourses.push(next.course);
    const activating = deferred();
    const finishActivation = deferred();
    const readingBack = deferred();
    const finishReadback = deferred();
    let activated = false;
    vi.spyOn(materialApi, "activate").mockImplementation(async () => {
      activating.resolve();
      await finishActivation.promise;
      if (fails) throw new Error("Activation failed");
      item.currentVersion = nextVersion;
      item.version = { ...item.version, contentVersion: nextVersion };
      activated = true;
      return item;
    });
    const service = new OfficialLibraryService({
      read: () => new OfficialLibrary(snapshot, data),
      install: async () => next,
      load: async () => {},
      refresh: async () => {
        if (activated) {
          readingBack.resolve();
          await finishReadback.promise;
        }
      },
    });
    const acquired = service.acquire(item.id, true);
    const outcome = acquired.then(
      () => "saved",
      () => "failed",
    );
    await activating.promise;
    let opened = false;
    const reading = service.read(item.id, undefined, true).then((value) => {
      opened = true;
      return value;
    });
    // 无定时等待，允许已排入的 Promise 回调执行。
    await Promise.resolve();
    expect(opened).toBe(false);
    finishActivation.resolve();
    if (!fails) {
      await readingBack.promise;
      expect(opened).toBe(false);
    }
    finishReadback.resolve();
    expect(await outcome).toBe(fails ? "failed" : "saved");
    await expect(reading).resolves.toMatchObject({
      version: fails ? oldVersion : nextVersion,
    });
    expect(service.snapshot().busy).toBe(false);
    if (fails) expect(service.snapshot().error).toBe("Activation failed");
  });
}

it("does not block another material while one material is being activated", async () => {
  const { data, snapshot } = await libraryFixture();
  const item = data.materials[0];
  const other = { ...structuredClone(item), id: "calculus:textbooks:B002" };
  data.materials.push(other);
  snapshot.allCourses[0].textbooks.push({
    ...snapshot.allCourses[0].textbooks[0],
    id: "B002",
  });
  const entered = deferred();
  const finish = deferred();
  vi.spyOn(materialApi, "activate").mockImplementation(async () => {
    entered.resolve();
    await finish.promise;
    return item;
  });
  const service = new OfficialLibraryService({
    read: () => new OfficialLibrary(snapshot, data),
    refresh: async () => {},
    load: async () => {},
    install: vi.fn(),
  });
  const acquired = service.acquire(item.id);
  await entered.promise;
  try {
    await expect(
      service.read(other.id, undefined, true),
    ).resolves.toMatchObject({ version: other.currentVersion });
  } finally {
    finish.resolve();
    await acquired;
  }
});
