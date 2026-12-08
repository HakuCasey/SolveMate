import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CONTENT_SERVICE_URL,
  PUBLIC_CONTENT_SERVICE_URL,
  isPresetContentServiceUrl,
  contentApiBase,
  contentServiceUrlError,
  getContentServiceUrl,
  normalizeContentServiceUrl,
  setContentServiceUrl,
  subscribeContentServiceUrl,
} from "./settings";

beforeEach(() => setContentServiceUrl(undefined));
afterEach(() => setContentServiceUrl(undefined));

describe("content service address", () => {
  it("accepts empty values and complete http(s) addresses", () => {
    expect(contentServiceUrlError("")).toBeNull();
    expect(contentServiceUrlError("   ")).toBeNull();
    expect(
      contentServiceUrlError("https://content.example.com/api/v1"),
    ).toBeNull();
    expect(contentServiceUrlError("http://127.0.0.1:8000/api/v1")).toBeNull();
  });

  it("rejects addresses without a supported scheme", () => {
    expect(contentServiceUrlError("content.example.com")).not.toBeNull();
    expect(contentServiceUrlError("/api/v1")).not.toBeNull();
    expect(contentServiceUrlError("ftp://content.example.com")).not.toBeNull();
    expect(
      contentServiceUrlError("//content.example.com/api/v1"),
    ).not.toBeNull();
    expect(
      contentServiceUrlError("https://name:secret@content.example.com/api/v1"),
    ).not.toBeNull();
    expect(
      contentServiceUrlError("https://content.example.com/api/v1?token=secret"),
    ).not.toBeNull();
    expect(contentServiceUrlError("不是地址")).not.toBeNull();
  });

  it("normalizes trailing slashes and treats empty values as unset", () => {
    expect(normalizeContentServiceUrl(undefined)).toBeUndefined();
    expect(normalizeContentServiceUrl("   ")).toBeUndefined();
    expect(normalizeContentServiceUrl("  /api/v1/  ")).toBeUndefined();
    expect(
      normalizeContentServiceUrl("https://content.example.com/api/v1/"),
    ).toBe("https://content.example.com/api/v1");
    expect(normalizeContentServiceUrl("坏地址")).toBeUndefined();
  });

  it("falls back to the built-in default when nothing is configured", () => {
    expect(contentApiBase(undefined)).toBe(DEFAULT_CONTENT_SERVICE_URL);
    expect(contentApiBase("")).toBe(DEFAULT_CONTENT_SERVICE_URL);
    expect(contentApiBase("https://content.example.com/api/v1")).toBe(
      "https://content.example.com/api/v1",
    );
  });

  it("recognizes explicit preset addresses and trailing slashes without trusting other paths", () => {
    expect(isPresetContentServiceUrl()).toBe(true);
    expect(isPresetContentServiceUrl(DEFAULT_CONTENT_SERVICE_URL + "/")).toBe(
      true,
    );
    expect(isPresetContentServiceUrl(PUBLIC_CONTENT_SERVICE_URL)).toBe(true);
    expect(
      isPresetContentServiceUrl(PUBLIC_CONTENT_SERVICE_URL + "/wrong"),
    ).toBe(false);
    expect(isPresetContentServiceUrl("https://custom.example/community")).toBe(
      false,
    );
  });

  it("notifies subscribers only when the stored address changes", () => {
    const listen = vi.fn();
    const stop = subscribeContentServiceUrl(listen);

    setContentServiceUrl("https://content.example.com/api/v1");
    expect(listen).toHaveBeenCalledTimes(1);
    expect(getContentServiceUrl()).toBe("https://content.example.com/api/v1");

    setContentServiceUrl("https://content.example.com/api/v1/");
    expect(listen).toHaveBeenCalledTimes(1);

    setContentServiceUrl("");
    expect(listen).toHaveBeenCalledTimes(2);
    expect(getContentServiceUrl()).toBeUndefined();

    stop();
    setContentServiceUrl("https://another.example.com/api/v1");
    expect(listen).toHaveBeenCalledTimes(2);
  });
});

// 构建默认值与用户保存的覆盖值分别验证，避免把源码版地址带入桌面安装包。
describe("content service build defaults", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  it.each([
    ["", "", "http://127.0.0.1:8000/api/v1"],
    ["1", "", "https://hakucasey.github.io/SolveMate/community"],
    [
      "1",
      "https://content.example.com/custom",
      "https://content.example.com/custom",
    ],
  ])(
    "resolves desktop=%s and build override=%s",
    async (desktop, override, expected) => {
      vi.stubEnv("VITE_DESKTOP", desktop);
      vi.stubEnv("VITE_CONTENT_API_URL", override);
      vi.resetModules();
      const settings = await import("./settings");
      expect(settings.DEFAULT_CONTENT_SERVICE_URL).toBe(expected);
      expect(settings.contentApiBase(undefined)).toBe(expected);
      expect(
        settings.contentApiBase("https://private.example.com/community"),
      ).toBe("https://private.example.com/community");
    },
  );
});
