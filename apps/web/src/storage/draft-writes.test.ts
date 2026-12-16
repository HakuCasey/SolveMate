import { expect, it } from "vitest";
import { DraftWrites } from "./draft-writes";

it("取回前等待在途写入并提交最后输入，不留晚到的旧草稿", async () => {
  const writes = new DraftWrites();
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const saved: string[] = [];
  writes.schedule("c", async () => {
    entered.resolve();
    await gate.promise;
    saved.push("first");
  });
  const first = writes.settle("c");
  await entered.promise;
  writes.schedule("c", async () => {
    saved.push("last");
  });
  const last = writes.settle("c");
  expect(saved).toEqual([]);
  gate.resolve();
  await Promise.all([first, last]);
  expect(saved).toEqual(["first", "last"]);
  writes.close();
});

it("离开页面立即提交延迟输入，并在在途写入完成后保存最后输入", async () => {
  const writes = new DraftWrites();
  const gate = Promise.withResolvers<void>();
  const saved: string[] = [];
  writes.schedule("a", async () => {
    await gate.promise;
    saved.push("first");
  });
  writes.flushAll();
  writes.schedule("a", async () => {
    saved.push("last");
  });
  writes.schedule("b", async () => {
    saved.push("other");
  });
  writes.close();
  expect(saved).toEqual(["other"]);
  gate.resolve();
  await writes.settle("a");
  expect(saved).toEqual(["other", "first", "last"]);
});

it("关闭时写入失败不能假装已保存，重新提交时以最新输入为准", async () => {
  const writes = new DraftWrites();
  writes.schedule("a", async () => {
    throw new Error("offline");
  });
  await expect(writes.settle("a")).rejects.toThrow("offline");
  const saved: string[] = [];
  writes.schedule("a", async () => {
    saved.push("new");
  });
  await writes.settle("a");
  expect(saved).toEqual(["new"]);
});
it.each([true, false])(
  "发送时旧写入仍未返回，确认后丢弃待写草稿，失败则保留最新输入 %s",
  async (success) => {
    const writes = new DraftWrites();
    const gate = Promise.withResolvers<void>();
    const saved: string[] = [];
    writes.schedule("a", () => gate.promise);
    writes.flushAll();
    writes.schedule("a", async () => {
      saved.push("latest");
    });
    const id = await writes.prepareSubmission("a");
    expect(id).toBeTruthy();
    if (success) {
      writes.submitted("a");
      await writes.settle("a");
    } else writes.submissionFailed("a");
    gate.resolve();
    await writes.settle("a");
    expect(saved).toEqual(success ? [] : ["latest"]);
  },
);
