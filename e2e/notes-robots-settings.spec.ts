import { test, expect } from "./desktop-fixture";
import { readFileSync } from "node:fs";
import ppt from "../packages/contracts/ppt-generation.json" with { type: "json" };

test("预置内容实际显示新版 PPT 技能与 SVM 笔记", async ({ page }) => {
  test.setTimeout(60_000);
  // 在首次安装或已明确同步预置内容的实例运行，读取真实保存值，不模拟初始化数据。
  await page.goto("/");
  await expect(
    page.getByRole("navigation", { name: "功能菜单" }),
  ).toBeVisible();
  const response = await page.request.get("/local-api/v1/user/state", {
    headers: { "X-SolveMate-Client": "web" },
  });
  expect(response.ok()).toBe(true);
  const { value } = await response.json();
  expect(
    value.robots.some(
      (robot: { id: string }) => robot.id === "c-language-teacher",
    ),
  ).toBe(false);
  expect(
    value.questionResearch.skills.some(
      (skill: { id: string }) => skill.id === "lecture-development",
    ),
  ).toBe(false);
  const installed = value.questionResearch.skills.find(
    (skill: { id: string }) => skill.id === ppt.id,
  );
  expect(installed?.instructions).toEqual(ppt.instructions);
  expect(installed?.template).toEqual(ppt.template);
  const note = value.noteLibrary.notes.find(
    (item: { id: string }) => item.id === "builtin-note-svm",
  );
  expect(note?.notebookId).toBe("notebook-unclassified");
  expect(note?.content).toBe(
    readFileSync(
      new URL("../apps/web/src/data/svm-note.md", import.meta.url),
      "utf8",
    ),
  );
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "机器人", exact: true }).click();
  for (const name of ["通用机器人", "高数教师"]) {
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  }
  await page.getByRole("button", { name: "技能", exact: true }).click();
  const skills = page.getByRole("region", { name: "技能管理" });
  await skills
    .locator("aside")
    .getByRole("button", { name: "PPT 生成", exact: true })
    .click();
  await expect(skills.getByLabel("技能指令", { exact: true })).toHaveValue(
    ppt.instructions.content,
  );
  await expect(skills.getByLabel("输出模板", { exact: true })).toHaveValue(
    ppt.template.content,
  );
  await skills.screenshot({ path: "test-results/installed-ppt-skill.png" });
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  const list = page.getByRole("region", { name: "笔记列表" });
  await list.getByRole("button", { name: "未分类", exact: true }).click();
  await list.getByRole("button", { name: note.title, exact: true }).click();
  const reader = page.getByRole("region", { name: "笔记阅读区" });
  await expect(reader.locator("table")).toHaveCount(1);
  await expect(reader.locator("pre")).toHaveCount(1);
  await expect(reader.locator("input[type=checkbox]")).toHaveCount(4);
  expect(await reader.locator(".katex").count()).toBeGreaterThan(10);
  await reader
    .locator("img")
    .evaluate((image: HTMLImageElement) => image.decode());
  await reader.screenshot({ path: "test-results/installed-svm-note.png" });
});

test("NOTE-25 初始 SVM 笔记可视化编辑保存后保留图片、表格和公式", async ({
  page,
}) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await page
    .getByRole("region", { name: "笔记列表" })
    .getByRole("button", { name: "未分类", exact: true })
    .click();
  const title = "支持向量机：从间隔到分类";
  await page
    .getByRole("region", { name: "笔记列表" })
    .getByRole("button", { name: title, exact: true })
    .click();
  const reader = page.getByRole("region", { name: "笔记阅读区" });
  const formulaCount = await reader.locator(".katex").count();
  expect(formulaCount).toBeGreaterThan(10);
  await expect(reader.locator("table")).toHaveCount(1);
  await reader
    .locator("img")
    .evaluate((image: HTMLImageElement) => image.decode());
  await reader.getByRole("button", { name: "编辑笔记", exact: true }).click();
  const editor = reader.locator("[contenteditable=true]");
  await expect(editor).toBeVisible();
  const marker = `笔记格式验收 ${Date.now()}`;
  await editor.locator("p").last().click({ clickCount: 3 });
  await editor.press("ArrowRight");
  await editor.pressSequentially(marker);
  await reader.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    reader.getByRole("button", { name: "编辑笔记", exact: true }),
  ).toBeVisible();
  await page.reload();
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await page
    .getByRole("region", { name: "笔记列表" })
    .getByRole("button", { name: title, exact: true })
    .click();
  await expect(reader).toContainText(marker);
  await expect(reader.locator(".katex")).toHaveCount(formulaCount);
  await expect(reader.locator("table")).toHaveCount(1);
  await expect(reader.locator("pre")).toHaveCount(1);
  await expect(reader.locator("input[type=checkbox]")).toHaveCount(4);
  await reader
    .locator("img")
    .evaluate((image: HTMLImageElement) => image.decode());
});

test("笔记直接显示列表，选择和关闭页签时保留草稿", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  const notes = nav.getByRole("button", { name: "笔记", exact: true });
  const list = page.getByRole("region", { name: "笔记选择" });
  const picker = page.getByRole("dialog", { name: "笔记选择" });
  const draft = page
    .getByRole("region", { name: "聊天栏" })
    .locator("textarea");

  await notes.click();
  await expect(list.getByRole("region", { name: "笔记列表" })).toBeVisible();
  await expect(
    list.getByRole("button", { name: "未分类", exact: true }),
  ).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");

  const subjects = nav.getByRole("button", { name: "学科", exact: true });
  await subjects.click();
  await page.getByRole("button", { name: /高等数学示例教材/ }).click();
  const stamp = Date.now().toString(36);
  const firstNote = `页签测试笔记甲 ${stamp}`;
  const secondNote = `页签测试笔记乙 ${stamp}`;
  for (const title of [firstNote, secondNote]) {
    if ((await subjects.getAttribute("aria-pressed")) !== "true")
      await subjects.click();
    await page.getByRole("button", { name: "双向引用", exact: true }).click();
    await page.getByRole("button", { name: "记录笔记" }).click();
    const editor = page.getByRole("dialog", { name: "记录笔记" });
    await editor.getByLabel("标题").fill(title);
    await editor.getByLabel("正文").fill("正文内容。\n\n".repeat(180));
    await editor.getByRole("button", { name: "保存笔记", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
  }

  const reader = page.getByRole("region", { name: "笔记阅读区" });
  const chat = page.getByRole("region", { name: "聊天栏" });
  const closeNote = (title: string) =>
    page
      .getByRole("button", { name: `关闭笔记：${title}`, exact: true })
      .click();
  await expect(
    chat.getByText(`笔记 · ${secondNote}`, { exact: true }),
  ).toBeVisible();
  await closeNote(secondNote);
  await expect(
    chat.getByText(`笔记 · ${firstNote}`, { exact: true }),
  ).toBeVisible();
  await closeNote(firstNote);
  await expect(list).toBeVisible();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveValue("");
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await expect(chat.getByText(/^笔记 · /)).toHaveCount(0);

  await list.getByRole("button", { name: firstNote, exact: true }).click();
  await page.getByRole("button", { name: "打开笔记", exact: true }).click();
  await picker.getByRole("button", { name: secondNote, exact: true }).click();
  await chat.getByRole("button", { name: "在聊天栏新建对话" }).click();
  await expect(chat.getByRole("tab", { selected: true })).toHaveText(/^新对话/);
  await draft.fill("保留在笔记的草稿");
  await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await reader.getByRole("button", { name: "双向引用", exact: true }).click();
  const links = page.getByRole("dialog", { name: "双向引用" });
  await expect(
    links.getByRole("button", { name: /高等数学示例教材\s+第 \d+ 页/ }),
  ).toBeVisible();
  await links
    .getByRole("region", { name: "对话" })
    .getByRole("button", { name: /^新对话/ })
    .click();
  await expect(links).toHaveCount(0);
  await expect(reader.getByRole("heading", { name: secondNote })).toBeVisible();
  const noteViewport = reader.locator('[class*="noteViewport"]');
  await noteViewport.evaluate((element) => {
    element.scrollTop = 430;
  });
  await expect
    .poll(() => noteViewport.evaluate((element) => element.scrollTop))
    .toBe(430);
  await expect(draft).toHaveValue("保留在笔记的草稿");
  await nav.getByRole("button", { name: "对话", exact: true }).click();
  await notes.click();
  await expect(page.getByRole("heading", { name: secondNote })).toBeVisible();
  await expect
    .poll(() => noteViewport.evaluate((element) => element.scrollTop))
    .toBe(430);
  await expect(draft).toHaveValue("保留在笔记的草稿");

  await chat.getByRole("button", { name: /^关闭对话：新对话/ }).click();
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await nav.getByRole("button", { name: "对话", exact: true }).click();
  await notes.click();
  await expect(chat.getByRole("tab")).toHaveCount(0);
  await reader.getByRole("button", { name: "双向引用", exact: true }).click();
  await links
    .getByRole("region", { name: "对话" })
    .getByRole("button", { name: /^新对话/ })
    .click();
  await expect(draft).toHaveValue("保留在笔记的草稿");

  await page.getByRole("button", { name: "打开笔记", exact: true }).click();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await closeNote(secondNote);
  await expect(page.getByRole("heading", { name: firstNote })).toBeVisible();
  await closeNote(firstNote);
  await expect(list).toBeVisible();
  await expect(picker).toHaveCount(0);
  await expect(draft).toHaveValue("保留在笔记的草稿");
  await expect(chat.getByText(/^笔记 · /)).toHaveCount(0);
});

test("独立新建笔记并在离开编辑时处理未保存的内容", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "笔记", exact: true })
    .click();
  const list = page.getByRole("region", { name: "笔记列表" });
  const reader = page.locator('section[aria-label="笔记阅读区"]');
  const toolbar = reader.locator('header[aria-label="笔记页签"]');
  const picker = page.getByRole("dialog", { name: "笔记选择" });
  const tabs = reader.getByRole("group", { name: "已打开的笔记" });
  const title = reader.locator('input[aria-label="笔记标题"]');
  const body = reader.locator(
    '[contenteditable="true"][aria-label="笔记正文"]',
  );
  const confirmExit = page.getByRole("alertdialog", {
    name: "笔记有未保存的修改",
  });
  const bookName = `测试本 ${Date.now()}`;
  const pendingBook = `${bookName} 草稿`;
  const first = "独立笔记甲";
  const second = "独立笔记乙";

  await list.getByRole("button", { name: "新建笔记本", exact: true }).click();
  const bookDialog = page.getByRole("dialog", { name: "新建笔记本" });
  await bookDialog.getByRole("textbox", { name: "名称" }).fill(bookName);
  await bookDialog.getByRole("button", { name: "创建", exact: true }).click();
  await expect(
    list.getByRole("button", { name: bookName, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  async function startNote(
    from: typeof list,
    target: string,
    newBook?: string,
  ) {
    await from.getByRole("button", { name: "新建笔记", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "新建笔记" });
    const destination = dialog.getByRole("combobox", { name: "笔记本" });
    await expect(destination).toHaveText(target);
    if (newBook) {
      await destination.click();
      await page.getByRole("option", { name: "新建笔记本" }).click();
      await dialog.getByRole("textbox", { name: "新笔记本名称" }).fill(newBook);
    }
    await dialog.getByRole("button", { name: "开始编辑" }).click();
    await expect(title).toBeFocused();
  }

  await startNote(list, bookName, pendingBook);
  await reader.getByRole("button", { name: "取消", exact: true }).click();
  await expect(list).toBeVisible();
  await expect(list.getByRole("button", { name: pendingBook })).toHaveCount(0);
  await expect(
    list.getByRole("button", { name: bookName, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await startNote(list, bookName);
  await title.fill(first);
  await body.fill("第一篇独立笔记的正文。");
  await toolbar.getByRole("button", { name: "保存", exact: true }).click();
  await expect(reader.getByRole("heading", { name: first })).toBeVisible();
  await toolbar.getByRole("button", { name: "编辑笔记" }).click();
  await expect(
    toolbar.getByRole("button", { name: "取消", exact: true }),
  ).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "编辑笔记" })).toHaveCount(
    0,
  );
  await body.fill("这段正文已重新保存。");
  await toolbar.getByRole("button", { name: "保存", exact: true }).click();
  await expect(toolbar.getByRole("button", { name: "编辑笔记" })).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "保存", exact: true }),
  ).toHaveCount(0);

  await reader.getByRole("button", { name: "打开笔记", exact: true }).click();
  await startNote(picker, bookName, pendingBook);
  await title.fill(second);
  await body.fill("第二篇独立笔记的正文。");
  await tabs.getByRole("button", { name: first, exact: true }).click();
  await expect(confirmExit).toContainText(second);
  await confirmExit.getByRole("button", { name: "继续编辑" }).click();
  await expect(title).toHaveValue(second);

  let rejectSave = true;
  await page.route("**/local-api/v1/user/records", async (route) => {
    if (
      rejectSave &&
      route.request().method() === "PUT" &&
      route.request().postData()?.includes(second)
    ) {
      rejectSave = false;
      await route.fulfill({
        status: 503,
        json: { detail: "暂时无法保存测试笔记" },
      });
    } else {
      await route.continue();
    }
  });
  await tabs.getByRole("button", { name: first, exact: true }).click();
  await confirmExit.getByRole("button", { name: "保存并切换" }).click();
  await expect(confirmExit.getByRole("alert")).toBeVisible();
  await expect(title).toHaveValue(second);
  await expect(body).toHaveText("第二篇独立笔记的正文。");
  await confirmExit.getByRole("button", { name: "保存并切换" }).click();
  await expect(reader.getByRole("heading", { name: first })).toBeVisible();
  await expect(
    reader.getByRole("button", { name: "保存", exact: true }),
  ).toHaveCount(0);

  await tabs.getByRole("button", { name: second, exact: true }).click();
  await reader.getByRole("button", { name: "编辑笔记" }).click();
  await title.fill("这次修改应放弃");
  await tabs
    .getByRole("button", { name: `关闭笔记：${second}`, exact: true })
    .click();
  await confirmExit.getByRole("button", { name: "放弃并关闭" }).click();
  await expect(reader.getByRole("heading", { name: first })).toBeVisible();
  await reader.getByRole("button", { name: "打开笔记", exact: true }).click();
  await picker.getByRole("button", { name: pendingBook, exact: true }).click();
  await picker.getByRole("button", { name: second, exact: true }).click();
  await expect(reader.getByRole("heading", { name: second })).toBeVisible();

  await reader.getByRole("button", { name: "编辑笔记" }).click();
  await title.fill("保存后关闭的笔记");
  await tabs
    .getByRole("button", { name: `关闭笔记：${second}`, exact: true })
    .click();
  await confirmExit.getByRole("button", { name: "保存并关闭" }).click();
  await expect(reader.getByRole("heading", { name: first })).toBeVisible();
  await tabs
    .getByRole("button", { name: `关闭笔记：${first}`, exact: true })
    .click();
  await expect(
    list.getByRole("button", { name: "保存后关闭的笔记", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("navigation", { name: "功能菜单" })
    .getByRole("button", { name: "笔记", exact: true })
    .click();
  await expect(
    list.getByRole("button", { name: pendingBook, exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    list.getByRole("button", { name: "保存后关闭的笔记", exact: true }),
  ).toBeVisible();
});

test("上下拖动笔记本和笔记、跨笔记本移动后，刷新保留顺序和归属", async ({
  page,
}) => {
  await page.goto("/");
  const notes = page.getByRole("button", { name: "笔记", exact: true });
  await notes.click();
  const books = page.getByRole("navigation", { name: "笔记本" });
  const stamp = Date.now();
  const book = `排序验收 ${stamp}`;
  const firstNote = `排序甲 ${stamp}`;
  const secondNote = `排序乙 ${stamp}`;
  await books.getByRole("button", { name: "新建笔记本" }).click();
  const createBook = page.getByRole("dialog", { name: "新建笔记本" });
  await createBook.getByRole("textbox", { name: "名称" }).fill(book);
  await createBook.getByRole("button", { name: "创建", exact: true }).click();
  const bookButton = books.getByRole("button", { name: book, exact: true });
  await expect(bookButton).toHaveAttribute("aria-pressed", "true");
  const list = page.getByRole("group", { name: `${book}条目`, exact: true });
  const reader = page.getByRole("region", { name: "笔记阅读区" });
  for (const title of [firstNote, secondNote]) {
    await list.getByRole("button", { name: "新建笔记" }).click();
    await page
      .getByRole("dialog", { name: "新建笔记" })
      .getByRole("button", { name: "开始编辑" })
      .click();
    await reader.getByRole("textbox", { name: "笔记标题" }).fill(title);
    await reader
      .locator('[contenteditable="true"][aria-label="笔记正文"]')
      .fill("测试正文");
    await reader.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      reader.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await reader
      .getByRole("button", { name: `关闭笔记：${title}`, exact: true })
      .click();
  }
  const preview = page.locator("[data-reorder-preview]");
  const bookRows = books.locator("[data-reorder-id]");
  const firstBookButton = bookRows.locator("> button[aria-pressed]").first();
  const firstBookTitle = await firstBookButton.getAttribute("aria-label");
  if (!firstBookTitle) throw new Error("未找到第一个笔记本");
  const bookHandle = (name: string) =>
    books.getByRole("button", { name: `调整顺序：${name}`, exact: true });
  const noteButton = (name: string) =>
    list.getByRole("button", { name, exact: true });
  async function drag(
    source: import("@playwright/test").Locator,
    target: import("@playwright/test").Locator,
    edge?: "before" | "after",
  ) {
    const from = (await source.boundingBox())!;
    const to = (await target.boundingBox())!;
    await page.mouse.move(
      from.x + Math.min(70, from.width / 2),
      from.y + from.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      to.x + Math.min(70, to.width / 2),
      edge === "before"
        ? to.y + 2
        : edge === "after"
          ? to.y + to.height - 2
          : to.y + to.height / 2,
      { steps: 12 },
    );
    await expect(preview).toBeVisible();
    if (edge) await expect(target).toHaveAttribute("data-drop-edge", edge);
    else await expect(target).toHaveAttribute("data-move-active", "true");
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
  }
  await drag(
    bookHandle(book),
    bookHandle(firstBookTitle).locator(".."),
    "before",
  );
  await expect(firstBookButton).toHaveAttribute("aria-label", book);
  await drag(
    noteButton(firstNote),
    noteButton(secondNote).locator(".."),
    "before",
  );
  const noteButtons = list.locator("[data-reorder-id] > button[aria-pressed]");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", firstNote);
  await drag(
    noteButton(firstNote),
    noteButton(secondNote).locator(".."),
    "after",
  );
  await expect(noteButtons.first()).toHaveAttribute("aria-label", secondNote);
  await page.reload();
  await notes.click();
  await expect(firstBookButton).toHaveAttribute("aria-label", book);
  await expect(bookButton).toHaveAttribute("aria-pressed", "true");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", secondNote);

  // 拖到其他笔记本是移动；重开后原列表和目标列表应同时保持正确归属。
  const destination = books
    .getByRole("button", { name: firstBookTitle, exact: true })
    .locator("..");
  await drag(noteButton(firstNote), destination);
  await expect(noteButtons).toHaveCount(1);
  await page.reload();
  await notes.click();
  await expect(noteButton(firstNote)).toHaveCount(0);
  await books
    .getByRole("button", { name: firstBookTitle, exact: true })
    .click();
  await expect(
    page
      .getByRole("group", { name: `${firstBookTitle}条目`, exact: true })
      .getByRole("button", { name: firstNote, exact: true }),
  ).toBeVisible();
});

test("显示设置可切换夜间模式", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: "系统设置", exact: true }).click();
  await page.getByText("显示设置", { exact: true }).click();

  const dark = page.getByRole("button", { name: "夜间模式" });
  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");

  await expect(page.getByRole("slider", { name: "对话字号" })).toHaveCount(0);
});

test("聊天栏即时预览并保存对话字号", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  await page
    .locator('nav[aria-label="学科"]')
    .getByRole("button", { name: "高等数学", exact: true })
    .click();
  await page
    .getByRole("region", { name: "学习资料列表" })
    .getByRole("button", { name: /^高等数学示例教材/ })
    .click();
  await expect(page.getByLabel("资料页码")).toBeVisible();
  const chat = page.getByRole("region", { name: "聊天栏" });
  const input = chat.locator("textarea");
  await chat.getByRole("button", { name: "调整对话字号" }).click();
  const slider = page.getByRole("slider", { name: "对话字号" });
  await expect(slider).toHaveAttribute("aria-valuemin", "8");
  await expect(slider).toHaveAttribute("aria-valuemax", "21");
  await slider.press("End");
  await expect(input).toHaveCSS("font-size", "21px");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/local-api/v1/user/records") &&
      response.request().method() === "PUT" &&
      response.request().postData()?.includes('"chatFontSize":8') === true &&
      response.ok(),
  );
  await slider.press("Home");
  await saved;
  await expect(input).toHaveCSS("font-size", "8px");
  await slider.press("Escape");
  await page.reload();
  await expect(input).toHaveCSS("font-size", "8px");
});

test("PDF 和笔记阅读底栏的高度、位置和图标一致", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "功能菜单" });
  await nav.getByRole("button", { name: "学科", exact: true }).click();
  const subjects = page.getByRole("region", { name: "资料选择" });
  await subjects.getByRole("button", { name: "高等数学", exact: true }).click();
  await subjects.getByRole("button", { name: /高等数学示例教材/ }).click();

  const pdfFooter = page
    .getByRole("region", { name: "学习资料阅读栏" })
    .locator("footer");
  const statusFooter = nav.getByLabel("状态栏", { exact: true });
  async function expectStatusAligned(
    footer: typeof pdfFooter,
    settings: string,
  ) {
    const [side, reader, statusIcon, displayIcon] = await Promise.all([
      statusFooter.boundingBox(),
      footer.boundingBox(),
      statusFooter
        .getByRole("button", { name: /^应用更新/ })
        .locator("svg")
        .boundingBox(),
      footer
        .getByRole("button", { name: settings, exact: true })
        .locator("svg")
        .boundingBox(),
    ]);
    expect(side!.y).toBeCloseTo(reader!.y, 0);
    expect(side!.height).toBe(reader!.height);
    expect(statusIcon!.y + statusIcon!.height / 2).toBeCloseTo(
      displayIcon!.y + displayIcon!.height / 2,
      0,
    );
  }
  async function footerGeometry(footer: typeof pdfFooter, settings: string) {
    const eye = footer.getByRole("button", { name: settings, exact: true });
    const links = footer.getByRole("button", { name: "双向引用", exact: true });
    await expect(eye).toBeVisible();
    await expect(links).toBeVisible();
    const [bar, eyeBox, linkBox, eyeIcon, linkIcon] = await Promise.all([
      footer.boundingBox(),
      eye.boundingBox(),
      links.boundingBox(),
      eye.locator("svg").boundingBox(),
      links.locator("svg").boundingBox(),
    ]);
    return {
      height: bar!.height,
      eyeInset: eyeBox!.x - bar!.x,
      linkInset: bar!.x + bar!.width - linkBox!.x - linkBox!.width,
      eyeSize: [eyeIcon!.width, eyeIcon!.height],
      linkSize: [linkIcon!.width, linkIcon!.height],
      controlHeights: [eyeBox!.height, linkBox!.height],
    };
  }
  const pdf = await footerGeometry(pdfFooter, "阅读设置");
  expect(pdf.height).toBe(34);
  await expectStatusAligned(pdfFooter, "阅读设置");
  expect(pdf.controlHeights).toEqual([28, 28]);
  expect(pdf.eyeSize).toEqual(pdf.linkSize);
  const footerBounds = (await pdfFooter.boundingBox())!;
  const pageControl = (await pdfFooter
    .getByRole("group", { name: "资料翻页" })
    .boundingBox())!;
  expect(pageControl.x + pageControl.width / 2).toBeCloseTo(
    footerBounds.x + footerBounds.width / 2,
    0,
  );
  await pdfFooter.getByRole("button", { name: "阅读设置" }).click();
  const settings = page.getByRole("dialog", { name: "阅读设置" });
  await expect(
    settings.getByRole("switch", { name: "页面连续" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await nav.getByRole("button", { name: "笔记", exact: true }).click();
  await page
    .getByRole("region", { name: "笔记列表" })
    .getByRole("button", { name: "新建笔记", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "新建笔记" })
    .getByRole("button", { name: "开始编辑" })
    .click();
  const note = page.getByRole("region", { name: "笔记阅读区" });
  const title = `底栏对齐 ${Date.now()}`;
  await note.getByRole("textbox", { name: "笔记标题" }).fill(title);
  await note
    .locator('[contenteditable="true"][aria-label="笔记正文"]')
    .fill("检查阅读底栏。");
  await note.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    note.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();

  const noteFooter = note.locator("footer");
  expect(await footerGeometry(noteFooter, "笔记显示选项")).toEqual(pdf);
  await expectStatusAligned(noteFooter, "笔记显示选项");
  await noteFooter.getByRole("button", { name: "笔记显示选项" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "笔记显示选项" })
      .getByRole("radiogroup", { name: "背景" }),
  ).toBeVisible();
});
