import { test, expect } from "./desktop-fixture";

test("文件拖入范围只覆盖右侧资料正文", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  const rail = page.getByRole("navigation", { name: "学科", exact: true });
  await rail.getByRole("button", { name: "C 语言", exact: true }).click();
  const library = page.getByRole("region", { name: "学习资料列表" });
  const file = library.getByRole("button", { name: /^C 语言示例教材/ });
  const hint = library.getByText(
    "拖入 PDF、PPTX 或图片，或点击「上传资料」。",
    {
      exact: true,
    },
  );
  const upload = library.getByRole("button", { name: "上传资料", exact: true });
  const activeDropArea = library.locator("[data-dragging-files]");
  await expect(file).toBeVisible();
  await expect(hint).toBeVisible();
  await expect(activeDropArea).toHaveCount(0);
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["%PDF-1.4"], "拖入验收.pdf", { type: "application/pdf" }),
    );
    return transfer;
  });

  await hint.dispatchEvent("dragover", { dataTransfer: files });
  await expect(activeDropArea.getByText("C 语言示例教材")).toBeVisible();
  await expect(activeDropArea.getByText(await hint.innerText())).toBeVisible();
  await expect(
    activeDropArea.getByRole("button", { name: "上传资料" }),
  ).toHaveCount(0);
  await expect(
    activeDropArea.getByRole("navigation", { name: "学科" }),
  ).toHaveCount(0);
  await rail.dispatchEvent("dragover", { dataTransfer: files });
  await expect(activeDropArea).toHaveCount(0);
  await rail.dispatchEvent("drop", { dataTransfer: files });
  const dialog = page.getByRole("dialog", { name: "上传资料" });
  await expect(dialog).toHaveCount(0);

  await file.dispatchEvent("dragover", { dataTransfer: files });
  await expect(activeDropArea).toHaveCount(1);
  await file.dispatchEvent("drop", { dataTransfer: files });
  await expect(dialog.getByRole("list", { name: "待上传文件" })).toContainText(
    "拖入验收.pdf",
  );
  await expect(activeDropArea).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await upload.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("list", { name: "待上传文件" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await files.dispose();
});

test("学科切换、仅资料列表、打开 PDF 阅读", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  await page.waitForTimeout(3000);

  // B1: 学科列表
  await expect(
    page.getByRole("button", { name: "高等数学", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "C 语言", exact: true }),
  ).toBeVisible();

  // 切到 C 语言，学习资料列表出现内置教材
  await page.getByRole("button", { name: "C 语言", exact: true }).click();
  const textbook = page
    .getByRole("region", { name: "学习资料列表" })
    .getByRole("button", { name: /^C 语言示例教材/ });
  await expect(textbook).toBeVisible({ timeout: 15_000 });

  await expect(
    page.getByRole("button", { name: "题目", exact: true }),
  ).toHaveCount(0);

  // C1: 打开 PDF 阅读
  await textbook.click();
  const pageNumber = page.getByLabel("资料页码");
  await expect(pageNumber).toBeVisible({ timeout: 15_000 });
  await expect(
    page
      .locator(`[data-pdf-page="${await pageNumber.inputValue()}"] img`)
      .first(),
  ).toBeVisible({ timeout: 15_000 });
});
