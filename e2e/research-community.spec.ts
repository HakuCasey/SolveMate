import { test, expect } from "./desktop-fixture";

test("教研室列表、技能和对话现场可独立恢复", async ({ page }) => {
  test.skip(
    process.env.SOLVEMATE_E2E_REAL_AI !== "1",
    "需要显式启用专用真实 AI 验收",
  );
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  const research = nav.getByRole("button", { name: "教研室", exact: true });
  const list = page.getByRole("region", { name: "资料选择" });
  const picker = page.getByRole("dialog", { name: "资料选择" });
  const pageInput = page.getByLabel("资料页码");
  const tool = page.getByRole("button", { name: "选择教研技能" });
  const chat = page.getByRole("region", { name: "聊天栏" });
  const draft = chat.locator("textarea");
  const runId = Date.now();
  const question = `教研室页签验收 ${runId}`;
  const noteTitle = `从教研室记录 ${runId}`;

  await research.click();
  const previousTab = page.getByRole("button", { name: /^关闭资料：/ });
  await expect(list.or(previousTab)).toBeVisible();
  if (await previousTab.isVisible()) await previousTab.click();
  await expect(list).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");
  await tool.click();
  const toolPicker = page.getByRole("dialog", { name: "技能选择" });
  for (const name of ["试题研发", "试题精讲"]) {
    await expect(
      toolPicker.getByRole("button", { name, exact: true }),
    ).toBeVisible();
  }
  await toolPicker
    .getByRole("button", { name: "试题研发", exact: true })
    .click();
  await toolPicker
    .getByRole("button", { name: "使用技能", exact: true })
    .click();
  await expect(tool).toHaveText("试题研发");

  const openBook = list.getByRole("button", { name: /高等数学示例教材/ });
  const closeBook = page.getByRole("button", {
    name: "关闭资料：高等数学示例教材",
  });
  const defaultCitation = chat.getByRole("button", {
    name: /高等数学示例教材 · 第 \d+ 页/,
  });
  await openBook.click();
  await expect(defaultCitation).toBeVisible();
  await closeBook.click();
  await expect(list).toBeVisible();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");
  await expect(defaultCitation).toHaveCount(0);

  await openBook.click();
  await pageInput.fill("4");
  await pageInput.press("Enter");
  await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
  await expect(chat.getByRole("tab", { selected: true })).toHaveText(/^新对话/);
  await draft.fill(question);
  await chat.getByRole("button", { name: "提问", exact: true }).click();
  await expect(
    chat.locator("[data-message-content]").getByText(question, { exact: true }),
  ).toBeVisible();
  await draft.fill("保留在教研室的草稿");
  await chat
    .getByRole("button", { name: `关闭对话：${question}`, exact: true })
    .click();
  await expect(chat.getByRole("tab")).toHaveCount(0);
  const referenceLinks = page.getByRole("button", {
    name: "双向引用",
    exact: true,
  });
  await referenceLinks.click();
  const references = page.getByRole("dialog", {
    name: "双向引用",
    exact: true,
  });
  await references.getByRole("button", { name: new RegExp(question) }).click();
  await expect(pageInput).toHaveValue("4");
  await expect(tool).toHaveText("试题研发");
  await expect(draft).toHaveValue("保留在教研室的草稿");
  await defaultCitation.click();
  await page.getByLabel("起始页").fill("2");
  await page.getByLabel("结束页").fill("3");
  await page.getByRole("button", { name: "确认", exact: true }).click();
  const manualCitation = chat.getByText("高等数学示例教材 · 第 2–3 页", {
    exact: true,
  });
  await expect(manualCitation).toBeVisible();

  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await research.click();
  await expect(pageInput).toHaveValue("4");
  await expect(tool).toHaveText("试题研发");
  await expect(draft).toHaveValue("保留在教研室的草稿");
  await expect(manualCitation).toBeVisible();
  await expect(defaultCitation).toHaveCount(0);
  await page.getByRole("button", { name: "打开资料", exact: true }).click();
  await picker.getByRole("button", { name: "C 语言", exact: true }).click();
  await picker.getByRole("button", { name: /C 语言示例教材/ }).click();
  await expect(draft).toHaveValue("保留在教研室的草稿");
  await page.getByRole("button", { name: "关闭资料：C 语言示例教材" }).click();
  await expect(pageInput).toHaveValue("4");
  await page
    .getByRole("button", { name: "关闭资料：高等数学示例教材" })
    .click();
  await expect(list).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(tool).toHaveText("试题研发");
  await expect(draft).toHaveValue("保留在教研室的草稿");
  await expect(manualCitation).toBeVisible();
  await expect(chat.getByRole("button", { name: "引用页码" })).toHaveCount(0);

  await nav.getByRole("button", { name: "对话", exact: true }).click();
  await page
    .getByRole("button", { name: `返回教研室：${question}`, exact: true })
    .click();
  await expect(pageInput).toHaveValue("4");
  await expect(draft).toHaveValue("保留在教研室的草稿");

  await referenceLinks.click();
  await references
    .getByRole("button", { name: "记录笔记", exact: true })
    .click();
  const editor = page.getByRole("dialog", { name: "记录笔记" });
  await editor.getByLabel("标题").fill(noteTitle);
  await editor.getByLabel("正文").fill("这篇笔记来自高等数学第 4 页。");
  await editor.getByRole("button", { name: "保存笔记", exact: true }).click();

  await referenceLinks.click();
  await references
    .getByRole("region", { name: "来源", exact: true })
    .getByRole("button", { name: "高等数学示例教材 第 4 页", exact: true })
    .click();
  await expect(pageInput).toHaveValue("4");
  await referenceLinks.click();
  await references
    .getByRole("region", { name: "笔记", exact: true })
    .getByRole("button", { name: new RegExp(noteTitle) })
    .click();
  await expect(page.getByRole("heading", { name: noteTitle })).toBeVisible();
  // 同一份资料能找到两边的对话。普通对话保持自己的会话类型。
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
  await expect(chat.getByRole("tab", { selected: true })).toHaveText(/^新对话/);
  const subjectQuestion = `学科引用验收 ${Date.now()}`;
  await draft.fill(subjectQuestion);
  await chat.getByRole("button", { name: "提问", exact: true }).click();
  await expect(
    chat.locator("[data-message-content]").getByText(subjectQuestion),
  ).toBeVisible();

  await research.click();
  await referenceLinks.click();
  await references
    .getByRole("button", { name: new RegExp(subjectQuestion) })
    .click();
  await expect(page.getByRole("region", { name: "会话列表" })).toBeVisible();
  await expect(
    chat.locator("[data-message-content]").getByText(subjectQuestion),
  ).toBeVisible();
  await research.click();
  await expect(pageInput).toHaveValue("4");
  await expect(tool).toHaveText("试题研发");
  await expect(draft).toHaveValue("保留在教研室的草稿");
  await page
    .getByRole("button", { name: "关闭资料：高等数学示例教材" })
    .click();
});

test("社区内容展示内置资料与技能", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "发现", exact: true })
    .click();
  await page
    .getByRole("region", { name: "发现", exact: true })
    .getByRole("button", { name: "社区内容", exact: true })
    .click();
  const content = page.getByRole("region", { name: "社区内容", exact: true });
  await expect(
    content.getByRole("button", { name: "资料", exact: true }),
  ).toBeVisible();
  await expect(
    content.getByRole("button", { name: "技能", exact: true }),
  ).toBeVisible();
  await expect(content.getByText("高等数学示例教材").first()).toBeVisible();
  await expect(content.getByText("C 语言示例教材").first()).toBeVisible();
});
