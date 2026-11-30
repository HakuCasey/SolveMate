import { test, expect } from "@playwright/test";

test("学科恢复资料页签，关完回列表并保留对话草稿与引用", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  const subject = nav.getByRole("button", { name: "学科", exact: true });
  const picker = page.getByRole("dialog", { name: "资料选择" });
  const list = page.getByRole("region", { name: "资料选择" });
  const pageInput = page.getByLabel("资料页码");
  const chat = page.getByRole("region", { name: "聊天栏" });
  const draft = chat.locator("textarea");
  const cBook = "C 语言示例教材";
  const calculusBook = "高等数学示例教材";
  const tabs = page.getByRole("group", { name: "已打开的资料" });
  const openAnother = page.getByRole("button", {
    name: "打开资料",
    exact: true,
  });
  const close = (title: string) =>
    page.getByRole("button", { name: `关闭资料：${title}`, exact: true });

  await subject.click();
  await expect(list).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");
  await draft.fill("保留在学科的草稿");
  await list.getByRole("button", { name: "C 语言", exact: true }).click();
  await list.getByRole("button", { name: new RegExp(cBook) }).click();
  const defaultCitation = chat.getByRole("button", {
    name: /C 语言示例教材 · 第 \d+ 页/,
  });
  await expect(defaultCitation).toBeVisible();
  await expect(draft).toHaveValue("保留在学科的草稿");
  await draft.fill("");
  await close(cBook).click();
  await expect(list).toBeVisible();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");
  await expect(defaultCitation).toHaveCount(0);

  await draft.fill("保留在学科的草稿");
  await list.getByRole("button", { name: new RegExp(cBook) }).click();
  await expect(draft).toHaveValue("保留在学科的草稿");
  await pageInput.fill("7");
  await pageInput.press("Enter");
  await expect(pageInput).toHaveValue("7");

  await chat.getByRole("button", { name: /C 语言示例教材 · 第 7 页/ }).click();
  await page.getByLabel("起始页").fill("2");
  await page.getByLabel("结束页").fill("4");
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await expect(chat.getByText(/C 语言示例教材 · 第 2–4 页/)).toBeVisible();

  await openAnother.click();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(pageInput).toHaveValue("7");

  await openAnother.click();
  await picker.getByRole("button", { name: "高等数学", exact: true }).click();
  await picker.getByRole("button", { name: new RegExp(calculusBook) }).click();
  await expect(draft).toHaveValue("保留在学科的草稿");
  await expect(
    tabs.getByRole("button", { name: calculusBook, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  await openAnother.click();
  await picker.getByRole("button", { name: "C 语言", exact: true }).click();
  await picker.getByRole("button", { name: new RegExp(cBook) }).click();
  await expect(
    tabs.getByRole("button", { name: cBook, exact: true }),
  ).toHaveCount(1);
  await expect(pageInput).toHaveValue("7");

  await nav.getByRole("button", { name: "对话", exact: true }).click();
  await subject.click();
  await expect(pageInput).toHaveValue("7");
  await expect(draft).toHaveValue("保留在学科的草稿");
  await close(cBook).click();
  await expect(
    tabs.getByRole("button", { name: calculusBook, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await close(calculusBook).click();
  await expect(list).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(pageInput).toHaveCount(0);
  await expect(draft).toHaveValue("保留在学科的草稿");
  await expect(chat.getByText(/C 语言示例教材 · 第 2–4 页/)).toBeVisible();
  await expect(
    chat.getByRole("button", { name: /C 语言示例教材 · 第 7 页/ }),
  ).toHaveCount(0);

  await list.getByRole("button", { name: new RegExp(cBook) }).click();
  await expect(pageInput).toHaveValue("7");

  const question = `学科页签验收 ${Date.now()}`;
  await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
  await expect(chat.getByRole("tab", { selected: true })).toHaveText(/^新对话/);
  await draft.fill(question);
  await chat.getByRole("button", { name: "提问", exact: true }).click();
  await expect(
    chat.locator("[data-message-content]").getByText(question),
  ).toBeVisible();
  await chat.getByRole("button", { name: /C 语言示例教材 · 第 7 页/ }).click();
  await page.getByLabel("起始页").fill("5");
  await page.getByLabel("结束页").fill("6");
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await draft.fill("同一个对话的未发送草稿");
  await chat
    .getByRole("button", { name: `关闭对话：${question}`, exact: true })
    .click();
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await expect(draft).not.toHaveValue("同一个对话的未发送草稿");
  await expect(chat.getByText(/C 语言示例教材 · 第 5–6 页/)).toHaveCount(0);

  const conversations = nav.getByRole("button", { name: "对话", exact: true });
  await conversations.click();
  const history = page.getByRole("region", { name: "会话列表" });
  await history.getByRole("button", { name: "新建对话", exact: true }).click();
  await expect(
    chat.locator("[data-message-content]").getByText(question),
  ).toHaveCount(0);
  await subject.click();
  await expect(
    chat.locator("[data-message-content]").getByText(question),
  ).toHaveCount(0);
  await conversations.click();
  await history
    .getByRole("button", { name: `返回阅读：${question}`, exact: true })
    .click();
  await expect(pageInput).toHaveValue("7");
  await expect(
    chat.locator("[data-message-content]").getByText(question),
  ).toBeVisible();
  await expect(draft).toHaveValue("同一个对话的未发送草稿");
  await expect(chat.getByText(/C 语言示例教材 · 第 5–6 页/)).toBeVisible();
});

for (const workspace of ["学科", "教研室"]) {
  test(`${workspace}的 PDF 全文搜索从阅读栏右上角打开`, async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: workspace, exact: true }).click();
    const list = page.getByRole("region", { name: "资料选择" });
    await list.getByRole("button", { name: "高等数学", exact: true }).click();
    await list.getByRole("button", { name: /高等数学示例教材/ }).click();

    const reader = page.getByRole("region", { name: "学习资料阅读栏" });
    const header = reader.getByLabel("资料页签", { exact: true });
    const trigger = header.getByRole("button", {
      name: "在资料中查找",
      exact: true,
    });
    await expect(trigger).toBeVisible();
    await expect(
      reader
        .locator("footer")
        .getByRole("button", { name: "在资料中查找", exact: true }),
    ).toHaveCount(0);
    if (workspace === "教研室") {
      const tools = header.getByRole("button", { name: "选择教研工具" });
      const [toolBounds, searchBounds] = await Promise.all([
        tools.boundingBox(),
        trigger.boundingBox(),
      ]);
      expect(searchBounds!.x).toBeGreaterThanOrEqual(
        toolBounds!.x + toolBounds!.width,
      );
    }

    await trigger.click();
    const search = reader.getByRole("search", { name: "在资料中查找" });
    const field = search.getByRole("textbox", { name: "查找文字" });
    await expect(field).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-pressed", "true");
    await field.fill("高等数学");
    await expect(search.locator("output")).toHaveText(/\d+ \/ \d+/);

    await field.press("Escape");
    await expect(search).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+f" : "Control+f",
    );
    await expect(field).toBeFocused();
  });
}
