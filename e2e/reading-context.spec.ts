import { test, expect } from "./desktop-fixture";
import { expectCompletedReply } from "./helpers/reply";

// 真实模型验收单独启用，避免普通回归隐式调用账号服务。
test.skip(
  process.env.SOLVEMATE_E2E_REAL_AI !== "1",
  "需要显式启用专用真实 AI 验收",
);

test("指定页码提问被正常提交并收到回复", async ({ page }) => {
  test.setTimeout(600_000);
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  await page.getByRole("button", { name: "C 语言", exact: true }).click();
  await page.getByRole("button", { name: /C 语言示例教材/ }).click();
  await expect(page.getByLabel("资料页码")).toBeVisible({ timeout: 15_000 });

  // 设置页码范围 5-8
  await page
    .getByRole("button", { name: /C 语言示例教材 · 第 \d+ 页/ })
    .click();
  await page.getByLabel("起始页").fill("5");
  await page.getByLabel("结束页").fill("8");
  await page.getByRole("button", { name: "确认", exact: true }).click();

  // 提问
  const input = page.getByRole("textbox", { name: "向阅读助手提问" });
  const question = "这几页一共有几个公式？";
  await input.fill(question);
  const messages = page.locator("[data-message-content]");
  const before = await messages.count();
  const [submission] = await Promise.all([
    page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === "/local-api/v1/user/records" &&
        request.postDataJSON().turn?.text === question,
      { timeout: 15_000 },
    ),
    page.getByRole("button", { name: "提问", exact: true }).click(),
  ]);

  const turn = submission.postDataJSON().turn;
  expect(turn.references).toHaveLength(1);
  expect(turn.references[0]).toMatchObject({
    content: "",
    pageNumbers: [5, 6, 7, 8],
  });
  expect(turn).not.toHaveProperty("readingContext");
  await expect(messages.getByText(question, { exact: true })).toBeVisible();
  await expect(messages).toHaveCount(before + 2, { timeout: 240_000 });
  await expectCompletedReply(page, question);
});
