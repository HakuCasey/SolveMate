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
