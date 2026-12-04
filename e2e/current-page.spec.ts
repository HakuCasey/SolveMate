import { test, expect } from "./desktop-fixture";
import { expectCompletedReply } from "./helpers/reply";

// 真实模型验收单独启用，避免普通回归隐式调用账号服务。
test.skip(
  process.env.SOLVEMATE_E2E_REAL_AI !== "1",
  "需要显式启用专用真实 AI 验收",
);

for (const missingText of [false, true]) {
  test(
    missingText
      ? "当前页无可提取文字时按 PDF 页码继续发送"
      : "关联当前页提问被正常提交并收到回复",
    async ({ page }) => {
      test.setTimeout(600_000);
      if (missingText) {
        await page.route(
          "**/local-api/v1/materials/**/pages/5",
          async (route) => {
            const response = await route.fetch();
            await route.fulfill({
              response,
              json: { ...(await response.json()), text: "" },
            });
          },
        );
      }
      await page.goto("/");
      await page.getByRole("button", { name: "学科", exact: true }).click();
      await page.getByRole("button", { name: "C 语言", exact: true }).click();
      await page.getByRole("button", { name: /C 语言示例教材/ }).click();
      const pageNumber = page.getByLabel("资料页码");
      await expect(pageNumber).toBeVisible({ timeout: 15_000 });
      await pageNumber.fill("5");
      await pageNumber.press("Enter");
      await expect(
        page.getByRole("button", {
          name: "C 语言示例教材 · 第 5 页",
          exact: true,
        }),
      ).toBeVisible();

      const input = page.getByRole("textbox", { name: "向阅读助手提问" });
      const messages = page.locator("[data-message-content]");
      const before = await messages.count();
      const question = missingText
        ? "请读取这一页并概括内容。"
        : "这一页讲了什么？";
      await input.fill(question);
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
      expect(turn.readingContext.material.pageNumber).toBe(5);
      if (missingText) {
        expect(turn.readingContext).toMatchObject({
          content: "",
          pageNumbers: [5],
        });
      } else {
        expect(turn.readingContext.content).toContain("按值传递");
        expect(turn.readingContext).not.toHaveProperty("pageNumbers");
      }
      await expect(messages.getByText(question, { exact: true })).toBeVisible();
      await expect(messages).toHaveCount(before + 2, { timeout: 240_000 });
      await expectCompletedReply(page, question);
    },
  );
}
