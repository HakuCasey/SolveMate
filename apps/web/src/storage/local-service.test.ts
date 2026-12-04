import type { AppData } from "@solvemate/contracts";
import "fake-indexeddb/auto";
import Dexie from "dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStudyFixture } from "../data/__fixtures__/study";

let state: import("./local-client").StateEnvelope = {
  storeId: "test-storage",
  revision: 0,
  value: null as ReturnType<typeof createStudyFixture> | null,
};
let available = true;
const reply = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
function fetcher(input: string | URL | Request, init?: RequestInit) {
  if (!available) return Promise.reject(new TypeError("Network unavailable"));
  const path = String(input);
  if (path.includes("/records?"))
    return Promise.resolve(
      reply({
        storeId: state.storeId,
        revision: state.revision,
        changes: null,
      }),
    );
  if (path.endsWith("/state")) {
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body as string);
      if (body.expectedRevision !== state.revision)
        return Promise.resolve(
          reply({ code: "revision_conflict", detail: "Conflict" }, 409),
        );
      state = { ...state, revision: state.revision + 1, value: body.value };
    }
    return Promise.resolve(reply(state));
  }
  return Promise.resolve(reply({ detail: "Unknown test route" }, 404));
}
beforeEach(async () => {
  await Promise.all(
    ["solvemate-local", "solvemate-content", "solvemate-server-cache"].map(
      (name) => Dexie.delete(name),
    ),
  );
  vi.resetModules();
  state = { storeId: "test-storage", revision: 0, value: null };
  available = true;
  vi.stubGlobal("fetch", vi.fn(fetcher));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("local service storage", () => {
  it("loads and saves explicit PDF pages and question locations without chapter metadata", async () => {
    const service = await import("./local-service");
    const storage = new service.LocalAppStorage();
    const original = createStudyFixture();
    original.selection = {
      courseId: "c-language",
      version: "example-1",
      kind: "textbooks",
      itemId: "CB001",
      pageNumber: 2,
    };
    original.conversations[0].selection = { ...original.selection };
    try {
      await storage.load();
      await storage.save(original);
      expect((await storage.refresh()).value).toEqual(original);
      original.selection = {
        courseId: "c-language",
        version: "example-1",
        kind: "textbooks",
        pageNumber: 1,
        itemId: "C001",
      };
      await storage.save(original);
      expect((await storage.refresh()).value).toEqual(original);
    } finally {
      service.userCache.close();
    }
  });
  it("uses one server revision across clients and retains unsaved changes after a conflict", async () => {
    const service = await import("./local-service");
    const first = new service.LocalAppStorage(),
      second = new service.LocalAppStorage();
    expect(await first.load()).toBeNull();
    await first.save(createStudyFixture());
    const stale = (await second.load())!;
    const next = structuredClone(stale);
    next.settings.fontSize = 21;
    await first.save(next);
    stale.settings.appearance = "dark";
    await expect(second.save(stale)).rejects.toMatchObject({
      name: "LocalDataConflictError",
    });
    expect(state.value?.settings.fontSize).toBe(21);
    expect(state.value?.settings.appearance).toBe("light");
    const { mergeData } = await import("../refresh/merge");
    const latest = (await second.refresh()).value!;
    const rebased = mergeData(createStudyFixture(), stale, latest);
    expect(rebased.conflicts).toEqual([]);
    await second.save(rebased.data);
    expect(state.value?.settings).toMatchObject({
      fontSize: 21,
      appearance: "dark",
    });
    service.userCache.close();
  });
  it("reads cached data offline, fails writes visibly, and saves the retained change on retry", async () => {
    const service = await import("./local-service");
    const storage = new service.LocalAppStorage();
    await storage.load();
    await storage.save(createStudyFixture());
    available = false;
    expect((await storage.load())?.settings.fontSize).toBe(12);
    expect(service.userStorageStatus.snapshot().online).toBe(false);
    const next = createStudyFixture();
    next.settings.fontSize = 17;
    await expect(storage.save(next)).rejects.toThrow("无法连接本机服务");
    expect(state.value?.settings.fontSize).toBe(12);
    available = true;
    await storage.save(next);
    expect(state.value?.settings.fontSize).toBe(17);
    service.userCache.close();
  });
  it("does not initialize examples on a broken response or unavailable empty service", async () => {
    const service = await import("./local-service");
    available = false;
    await expect(new service.LocalAppStorage().load()).rejects.toThrow(
      "无法连接本机服务",
    );
    expect(state.value).toBeNull();
    available = true;
    vi.mocked(fetch).mockResolvedValueOnce(reply({ revision: 0, value: null }));
    await expect(new service.LocalAppStorage().load()).rejects.toThrow(
      "本机服务返回的用户数据格式不正确",
    );
    expect(state.value).toBeNull();
    service.userCache.close();
  });
  it("blocks writes if a different user directory is attached while the page is open", async () => {
    const service = await import("./local-service");
    const storage = new service.LocalAppStorage();
    await storage.load();
    state = { ...state, storeId: "another-directory" };
    await expect(storage.save(createStudyFixture())).rejects.toMatchObject({
      name: "LocalDataConflictError",
    });
    expect(state.value).toBeNull();
    service.userCache.close();
  });
});

it("refreshes from the service without treating a cache as the latest state", async () => {
  const service = await import("./local-service"),
    storage = new service.LocalAppStorage();
  await storage.load();
  await storage.save(createStudyFixture());
  state = {
    ...state,
    revision: state.revision + 1,
    value: {
      ...state.value!,
      settings: { ...state.value!.settings, fontSize: 21 },
    },
  };
  expect((await storage.refresh()).value?.settings.fontSize).toBe(21);
  available = false;
  await expect(storage.refresh()).rejects.toThrow("无法连接本机服务");
  expect(
    (await service.userCache.get<{ value: AppData }>("state"))?.value.settings
      .fontSize,
  ).toBe(21);
  available = true;
  const record = {
    id: "backup",
    createdAt: 1,
    base: createStudyFixture(),
    value: createStudyFixture(),
  };
  await storage.preserve(record);
  await storage.preserve({
    ...record,
    id: "other",
    storeId: "other-directory",
  });
  await service.userCache.put("unsaved:unknown", record);
  expect(await storage.recoveries()).toEqual([
    { ...record, storeId: state.storeId },
  ]);
  service.userCache.close();
});

it("refreshes and caches only revised records after an initial snapshot", async () => {
  const service = await import("./local-service");
  const storage = new service.LocalAppStorage();
  const original = createStudyFixture();
  state = { ...state, revision: 1, value: original };
  const saved = await storage.load();
  const settings = { ...original.settings, fontSize: 19 };
  const urls: string[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    urls.push(url);
    if (url.includes("/records?")) {
      const since = new URLSearchParams(url.split("?")[1]).get("since");
      return Promise.resolve(
        reply({
          storeId: state.storeId,
          revision: 2,
          changes:
            since === "1"
              ? [
                  {
                    kind: "root",
                    owner: "",
                    id: "settings",
                    before: null,
                    after: { position: 0, value: settings },
                  },
                ]
              : [],
        }),
      );
    }
    return fetcher(url, init);
  });
  const refreshed = await storage.refresh();
  expect(refreshed.value?.settings).toEqual(settings);
  expect(refreshed.value?.conversations).toBe(saved?.conversations);
  expect((await storage.refresh()).changes).toEqual([]);
  expect(urls).toEqual([
    "/local-api/v1/user/records?storeId=test-storage&since=1",
    "/local-api/v1/user/records?storeId=test-storage&since=2",
  ]);
  await vi.waitFor(async () =>
    expect(await service.userCache.stateChanges.count()).toBe(1),
  );
  expect((await service.userCache.get<typeof state>("state"))?.revision).toBe(
    1,
  );
  available = false;
  expect((await new service.LocalAppStorage().load())?.settings).toEqual(
    settings,
  );
  service.userCache.close();
});

it("upgrades old offline note caches after retaining the original envelope", async () => {
  const service = await import("./local-service");
  const { cachedEnvelope } = await import("./local-client");
  const fixtures = (
    await import("../../../../packages/contracts/fixtures/note-metadata.json")
  ).default;
  const original = {
    storeId: "original-store",
    revision: 7,
    value: {
      ...createStudyFixture(),
      schemaVersion: 3,
      noteLibrary: {
        ...createStudyFixture().noteLibrary!,
        notes: [fixtures[3].note],
      },
    },
  };
  const next = await cachedEnvelope(
    original as unknown as import("./local-client").StateEnvelope,
  );
  expect(next.value!.noteLibrary!.notes[0].origins).toEqual(
    fixtures[3].origins,
  );
  expect(
    await service.userCache.get("records-backup:original-store:7"),
  ).toEqual(original);
  expect(original.value.noteLibrary.notes[0]).toHaveProperty("excerpt");
  service.userCache.close();
});

it("uses a readable cache when returned records cannot be parsed and refuses to overwrite the server", async () => {
  const service = await import("./local-service");
  const storage = new service.LocalAppStorage();
  await storage.load();
  await storage.save(createStudyFixture());
  const original = state.value;
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL | Request, init?: RequestInit) =>
      String(input).endsWith("/state") && init?.method !== "PUT"
        ? Promise.resolve(reply({ ...state, value: { broken: true } }))
        : fetcher(input, init),
    ),
  );
  expect(await storage.load()).toEqual(original);
  expect(service.userStorageStatus.snapshot().loadFailure).toBeInstanceOf(
    Error,
  );
  await expect(storage.save(createStudyFixture())).rejects.toThrow(
    "未通过校验",
  );
  expect(state.value).toBe(original);
  service.userCache.close();
});

it("keeps a valid cache readable when the server reports corrupt JSON", async () => {
  const service = await import("./local-service");
  const storage = new service.LocalAppStorage();
  await storage.load();
  await storage.save(createStudyFixture());
  const original = state.value;
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        reply(
          {
            code: "invalid_user_data",
            detail: "用户数据无法解析，原有数据已保留。",
          },
          422,
        ),
      ),
    ),
  );
  expect(await storage.load()).toEqual(original);
  expect(service.userStorageStatus.snapshot().loadFailure).toBeInstanceOf(
    Error,
  );
  await expect(storage.save(createStudyFixture())).rejects.toThrow("无法解析");
  expect(state.value).toBe(original);
  vi.stubGlobal("fetch", vi.fn(fetcher));
  expect((await storage.refresh()).value).toEqual(original);
  expect(service.userStorageStatus.snapshot().loadFailure).toBeNull();
  service.userCache.close();
});

it("retains readable caches without overriding the availability of a service reporting a disk error", async () => {
  const service = await import("./local-service");
  const storage = new service.LocalAppStorage();
  await storage.load();
  await storage.save(createStudyFixture());
  const original = state.value;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      reply(
        {
          code: "local_storage_failed",
          detail: "磁盘空间不足，请清理后重新读取。",
        },
        503,
      ),
    ),
  );
  expect(await storage.load()).toEqual(original);
  expect(service.userStorageStatus.snapshot().online).toBe(true);
  expect(service.userStorageStatus.snapshot().loadFailure).toMatchObject({
    code: "local_storage_failed",
  });
  expect(state.value).toBe(original);
  vi.stubGlobal("fetch", vi.fn(fetcher));
  expect((await storage.refresh()).value).toEqual(original);
  expect(service.userStorageStatus.snapshot().loadFailure).toBeNull();
  service.userCache.close();
});

it("uses only the active directory even when older browser data exists", async () => {
  const old = new Dexie("solvemate-local");
  old.version(1).stores({ state: "id" });
  const browserState = { id: "main", value: createStudyFixture() };
  await old.table("state").put(browserState);
  const service = await import("./local-service");
  const pending = {
    id: "previous-directory",
    storeId: "other-store",
    value: createStudyFixture(),
    updatedAt: 1,
  };
  try {
    await service.userCache.table("pending").put(pending);
    expect(await new service.LocalAppStorage().load()).toBeNull();
    expect(state.value).toBeNull();
    const existing = createStudyFixture();
    existing.settings.fontSize = 19;
    state = { ...state, revision: 3, value: existing };
    expect(await new service.LocalAppStorage().load()).toEqual(existing);
    expect(service.userStorageStatus.snapshot().loadFailure).toBeNull();
    expect(await old.table("state").get("main")).toEqual(browserState);
    expect(await service.userCache.table("pending").get(pending.id)).toEqual(
      pending,
    );
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
      "/local-api/v1/user/state",
      "/local-api/v1/user/state",
    ]);
  } finally {
    old.close();
    service.userCache.close();
  }
});

it("reads the current data after an offline start and saves against its current revision", async () => {
  const service = await import("./local-service");
  const storage = new service.LocalAppStorage();
  const cached = createStudyFixture();
  cached.conversations[0].title = "旧缓存的对话";
  const current = createStudyFixture();
  current.conversations[0].title = "当前对话";
  await service.userCache.put("state", {
    storeId: "old-store",
    revision: 90,
    value: cached,
  });
  available = false;
  expect(await storage.load()).toEqual(cached);

  available = true;
  state = { ...state, revision: 4, value: current };
  expect(await storage.refresh()).toEqual({
    previousStoreId: "old-store",
    value: current,
  });
  expect(service.userStorageStatus.snapshot().loadFailure).toBeNull();
  await storage.save({
    ...current,
    settings: { ...current.settings, fontSize: 19 },
  });
  expect(state.value?.conversations[0].title).toBe("当前对话");
  expect(state.value?.settings.fontSize).toBe(19);
  expect(state.revision).toBe(5);
  service.userCache.close();
});
