import { readFileSync } from "node:fs";
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  parseDiscovery,
  matchesResource,
  externalUrl,
  discoveryFailureMessage,
} from "./catalog";
import { ContentApi } from "../content/api";
const fixture = () =>
  JSON.parse(
    readFileSync(
      new URL("../../../../data/discovery.json", import.meta.url),
      "utf8",
    ),
  );
afterEach(() => vi.unstubAllGlobals());
describe("discovery metadata", () => {
  it("uses one identity across categories and searches titles, aliases and tags", () => {
    const catalog = parseDiscovery(fixture());
    expect(catalog.entries).toHaveLength(fixture().entries.length);
    expect(catalog.entries.filter((e) => e.id === "hugging-face")).toHaveLength(
      1,
    );
    expect(
      catalog.entries.find((e) => e.id === "hugging-face")?.categories,
    ).toEqual(["research"]);
    expect(
      matchesResource(
        catalog.entries.find((e) => e.id === "smartcar")!,
        "恩智浦",
      ),
    ).toBe(true);
    expect(
      matchesResource(
        catalog.entries.find((e) => e.id === "andrew-ng-ml")!,
        "吴恩达 机器学习",
      ),
    ).toBe(true);
  });
  it.each([
    "javascript:alert(1)",
    "file:///tmp/test",
    "https://user:pass@example.org",
    "https://example.org/ bad",
  ])("rejects unsafe links %s", (url) => {
    expect(() => externalUrl(url)).toThrow();
  });
  it("rejects duplicate identities, unknown references and invalid schedules", () => {
    for (const mutate of [
      (d: ReturnType<typeof fixture>) => d.entries.push(d.entries[0]),
      (d: ReturnType<typeof fixture>) =>
        d.entries[0].categories.push("unknown"),
      (d: ReturnType<typeof fixture>) =>
        (d.entries[1].schedule.starts_at = "2027-01-28T17:00:00"),
      (d: ReturnType<typeof fixture>) =>
        (d.entries[1].schedule.ends_at = "2026-01-01T00:00:00Z"),
      (d: ReturnType<typeof fixture>) =>
        (d.entries[0].verified_on = "2026-02-30"),
    ]) {
      const data = fixture();
      mutate(data);
      expect(() => parseDiscovery(data)).toThrow();
    }
  });
  it("fetches a verified snapshot and rejects corrupt updates and missing discovery feeds", async () => {
    const payload = JSON.stringify(fixture());
    const hash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(payload),
        ),
      ),
    )
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/catalog.json")
        ? Response.json({ schema_version: 1, discovery: { version: hash } })
        : new Response(payload),
    );
    vi.stubGlobal("fetch", fetch);
    const api = new ContentApi("https://example.org/community");
    const snapshot = await api.discovery();
    expect(snapshot.catalog.entries).toHaveLength(fixture().entries.length);
    expect(fetch.mock.calls[1][0]).toBe(
      `https://example.org/community/discovery/${hash}.json`,
    );
    fetch.mockClear();
    expect(await api.discovery(undefined, snapshot)).toBe(snapshot);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(
      "https://example.org/community/catalog.json",
    );
    fetch.mockImplementation(async (url: string) =>
      url.endsWith("/catalog.json")
        ? Response.json({ schema_version: 1, discovery: { version: hash } })
        : new Response("{}"),
    );
    await expect(api.discovery()).rejects.toThrow("校验失败");
    fetch.mockResolvedValue(Response.json({ schema_version: 1 }));
    await expect(api.discovery()).rejects.toThrow("尚未提供");
  });
});

it("reports network and timeout failures in readable Chinese", () => {
  expect(discoveryFailureMessage(new TypeError("Failed to fetch"))).toContain(
    "网络",
  );
  expect(
    discoveryFailureMessage(
      new DOMException("Request timed out", "TimeoutError"),
    ),
  ).toContain("超时");
});
