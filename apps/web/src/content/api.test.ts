import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentApi } from "./api";
import { packageFixture } from "./fixtures.test-support";
import { readPackage } from "./package";
import { skillFixture } from "../research/skills.test-support";

afterEach(() => vi.unstubAllGlobals());
describe("content requests", () => {
  it("checks updates from the published catalog and downloads the verified fixed version without credentials", async () => {
    const previous = await packageFixture("旧题目");
    const { manifest, archive } = await packageFixture("新题目");
    const base = "https://content.example/SolveMate/community";
    const release = `${base}/courses/calculus/${manifest.version}`;
    const requests: { url: string; options?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, options?: RequestInit) => {
        requests.push({ url, options });
        if (url === `${release}/content.zip`)
          return new Response(new Uint8Array(archive).buffer);
        if (url === `${release}/manifest.json`) return Response.json(manifest);
        if (url === `${base}/catalog.json`)
          return Response.json({
            schema_version: 1,
            courses: [
              {
                course: manifest.course,
                latest_version: manifest.version,
                versions: [previous.manifest.version, manifest.version],
              },
            ],
            tools: [],
          });
        return new Response(null, { status: 404 });
      }),
    );
    const api = new ContentApi(base);
    const [course] = await api.catalog();
    const update = await api.update(course, previous.manifest.version);
    expect(update.status).toBe("update_available");
    const bytes = await api.download(update.latest);
    const damaged = bytes.slice();
    damaged[0] ^= 1;
    await expect(readPackage(update.latest, damaged)).rejects.toThrow(
      "校验失败",
    );
    const downloaded = await readPackage(update.latest, bytes);
    expect(downloaded.version).toBe(manifest.version);
    expect(downloaded.memory.learningPoints[0].title).toContain("新题目");
    expect(requests.map(({ url }) => url)).toEqual([
      `${base}/catalog.json`,
      `${release}/manifest.json`,
      `${release}/content.zip`,
    ]);
    expect(
      requests.every(({ options }) => options?.credentials === "omit"),
    ).toBe(true);
  });
  it("loads skills from the published catalog and verifies the downloaded hash", async () => {
    const { instructions, ...fields } = skillFixture();
    const tool = { ...fields, skill: instructions, source: "official" };
    const payload = JSON.stringify(tool);
    const hash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(payload),
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const fetchTool = vi.fn(async (url: string) => {
      if (url === `/community/tools/${tool.id}/${hash}.json`)
        return new Response(payload);
      if (url === "/community/catalog.json")
        return Response.json({ tools: [{ ...tool, latest_version: hash }] });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchTool);
    const api = new ContentApi("/community");
    const [entry] = await api.skills();
    expect(await api.downloadSkill(entry)).toMatchObject({
      id: tool.id,
      version: hash,
    });
    fetchTool.mockResolvedValueOnce(new Response("{}"));
    await expect(api.downloadSkill(entry)).rejects.toThrow("技能校验失败");
  });
  it("rejects interrupted and oversized downloads rather than accepting partial bytes", async () => {
    const fixture = await packageFixture();
    const api = new ContentApi("/api/v1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2]).buffer)),
    );
    await expect(api.download(fixture.manifest)).rejects.toThrow("下载未完成");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new Uint8Array(fixture.archive.length + 1).buffer),
      ),
    );
    await expect(api.download(fixture.manifest)).rejects.toThrow("不一致");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new TypeError("Network interrupted."));
              },
            }),
          ),
      ),
    );
    await expect(api.download(fixture.manifest)).rejects.toThrow(
      "无法连接社区内容服务",
    );
  });
});

it("explains network failure without masking cancellation or HTTP errors", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
  );
  await expect(new ContentApi("/community").catalog()).rejects.toThrow(
    "无法连接社区内容服务",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
  );
  await expect(new ContentApi("/community").catalog()).rejects.not.toThrow(
    "无法连接社区内容服务",
  );
});

it("distinguishes timeout from user cancellation", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal!.addEventListener(
            "abort",
            () => reject(options.signal!.reason),
            { once: true },
          );
        }),
    ),
  );
  try {
    const api = new ContentApi("/community");
    const controller = new AbortController();
    const cancelled = expect(
      api.catalog(controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    const timedOut = expect(api.catalog()).rejects.toThrow(
      "连接社区内容服务超时",
    );
    await vi.advanceTimersByTimeAsync(30000);
    await timedOut;
  } finally {
    vi.useRealTimers();
  }
});
