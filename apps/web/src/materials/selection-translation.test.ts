import { expect, test, vi } from "vitest";
import { operations } from "../operations/store";
import {
  needsTranslation,
  SelectionTranslation,
  type TranslationInput,
} from "./selection-translation";

test("reuses the translated input and keeps manual edits when reverting or switching back", async () => {
  const translate = vi.fn(async (input: TranslationInput) => input.mode);
  const session = new SelectionTranslation("Original", translate);
  await session.submit(false);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate.mock.calls[0][0]).toEqual({
    text: "Original",
    sourceLanguage: "auto",
    targetLanguage: "zh",
    mode: "ordinary",
  });
  session.editResult("手动修改的译文");
  session.editSource("Expanded");
  expect(needsTranslation(session.snapshot())).toBe(true);
  session.editSource(" Original ");
  await session.submit();
  expect(session.snapshot()).toMatchObject({
    notice: "请修改原文后点击重新翻译。",
    result: "手动修改的译文",
  });
  expect(translate).toHaveBeenCalledTimes(1);

  session.changeOptions({ mode: "professional" });
  await vi.waitFor(() =>
    expect(session.snapshot().result).toBe("professional"),
  );
  session.changeOptions({ mode: "ordinary" });
  expect(session.snapshot().result).toBe("手动修改的译文");
  expect(translate).toHaveBeenCalledTimes(2);
});

test("a pending request retains its input after source editing and ignores a duplicate submit", async () => {
  let resolve!: (text: string) => void;
  const translate = vi.fn(
    () =>
      new Promise<string>((finish) => {
        resolve = finish;
      }),
  );
  const session = new SelectionTranslation("Original", translate);
  const initial = session.submit(false);
  session.editSource("Original with edits");
  await session.submit();
  expect(translate).toHaveBeenCalledTimes(1);
  resolve("旧译文");
  await initial;
  expect(session.snapshot().result).toBe("旧译文");
  expect(needsTranslation(session.snapshot())).toBe(true);

  session.changeOptions({ targetLanguage: "ja" });
  expect(translate).toHaveBeenCalledTimes(1);
  const next = session.submit();
  expect(session.snapshot()).toMatchObject({ pending: true, result: "旧译文" });
  expect(translate).toHaveBeenLastCalledWith(
    expect.objectContaining({
      text: "Original with edits",
      targetLanguage: "ja",
    }),
    expect.any(AbortSignal),
  );
  resolve("新译文");
  await next;
  expect(session.snapshot()).toMatchObject({
    pending: false,
    result: "新译文",
  });
  expect(needsTranslation(session.snapshot())).toBe(false);
});

test("a failed retranslation preserves the current result and can be retried", async () => {
  const translate = vi
    .fn<() => Promise<string>>()
    .mockResolvedValueOnce("译文")
    .mockRejectedValueOnce(new Error("翻译服务暂时限制了请求，请稍后再试。"))
    .mockResolvedValueOnce("重译结果");
  const session = new SelectionTranslation("Original", translate);
  await session.submit(false);
  session.editSource("Changed");
  await session.submit();
  expect(session.snapshot()).toMatchObject({
    result: "译文",
    error: "翻译服务暂时限制了请求，请稍后再试。",
    pending: false,
  });
  await session.submit();
  expect(session.snapshot()).toMatchObject({ result: "重译结果", error: "" });
});

test("closing aborts the browser request and discards its late result", async () => {
  let resolve!: (text: string) => void;
  const translate = vi.fn<
    (input: TranslationInput, signal: AbortSignal) => Promise<string>
  >(
    () =>
      new Promise<string>((finish) => {
        resolve = finish;
      }),
  );
  const session = new SelectionTranslation("Original", translate);
  const pending = session.submit(false);
  session.close();
  expect(translate.mock.calls[0][1].aborted).toBe(true);
  resolve("迟到的结果");
  await pending;
  expect(session.snapshot().result).toBe("");
  await session.submit();
  expect(translate).toHaveBeenCalledTimes(1);
});

test("stopping and immediately retrying keeps the new request active", async () => {
  const requests: Array<(text: string) => void> = [];
  const translate = vi.fn<
    (input: TranslationInput, signal: AbortSignal) => Promise<string>
  >(() => new Promise((resolve) => requests.push(resolve)));
  const session = new SelectionTranslation("Original", translate);
  const first = session.submit();
  session.stop();
  expect(session.snapshot()).toMatchObject({
    pending: false,
    error: "",
    notice: "已停止翻译。",
  });
  expect(translate.mock.calls[0][1].aborted).toBe(true);
  const second = session.submit();
  requests[0]("迟到的结果");
  await first;
  expect(session.snapshot()).toMatchObject({ pending: true, result: "" });
  await session.submit();
  expect(translate).toHaveBeenCalledTimes(2);
  requests[1]("新译文");
  await second;
  expect(session.snapshot()).toMatchObject({
    pending: false,
    result: "新译文",
  });
});

test("browser connection failures can be exported without recording selected text", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(Response.json({ text: "重试后的译文" })),
  );
  try {
    const before = operations.snapshot();
    const session = new SelectionTranslation("private selected text");
    await session.submit();
    expect(session.snapshot().error).toContain("无法连接本机翻译接口");
    expect(operations.snapshot().failures).toBe(before.failures);
    const [diagnostic] = operations.diagnosticData();
    expect(diagnostic.errorCode).toBe("translation_local_unavailable");
    expect(JSON.stringify(diagnostic)).not.toContain("private selected text");
    await session.submit();
    expect(session.snapshot()).toMatchObject({
      error: "",
      result: "重试后的译文",
    });
    expect(operations.diagnosticData()[0]).toEqual(diagnostic);
  } finally {
    vi.unstubAllGlobals();
  }
});
