import { test, expect } from "@playwright/test";

test("机器人页展示预置机器人", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: "机器人", exact: true }).click();
  for (const name of ["全科教师", "高数教师", "C 语言教师"]) {
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  }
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

  await nav.getByRole("button", { name: "学科", exact: true }).click();
  await page.getByRole("button", { name: /高等数学示例教材/ }).click();
  for (const title of ["页签测试笔记甲", "页签测试笔记乙"]) {
    await nav.getByRole("button", { name: "学科", exact: true }).click();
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
  const firstNote = "页签测试笔记甲";
  const secondNote = "页签测试笔记乙";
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
  const links = page.getByRole("dialog", { name: "页签测试笔记乙" });
  await expect(
    links.getByRole("button", { name: /高等数学示例教材 · 第 \d+ 页/ }),
  ).toBeVisible();
  await links.getByRole("button", { name: "对话 1", exact: true }).click();
  await links.getByRole("button", { name: /^新对话/ }).click();
  await expect(links).toHaveCount(0);
  await expect(
    reader.getByRole("heading", { name: "页签测试笔记乙" }),
  ).toBeVisible();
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
  await expect(
    page.getByRole("heading", { name: "页签测试笔记乙" }),
  ).toBeVisible();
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
  await links.getByRole("button", { name: "对话 1", exact: true }).click();
  await links.getByRole("button", { name: /^新对话/ }).click();
  await expect(draft).toHaveValue("保留在笔记的草稿");

  await page.getByRole("button", { name: "打开笔记", exact: true }).click();
  await expect(picker).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await closeNote(secondNote);
  await expect(
    page.getByRole("heading", { name: "页签测试笔记甲" }),
  ).toBeVisible();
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
  await page.route("**/local-api/v1/user/state", async (route) => {
    if (rejectSave && route.request().method() === "PUT") {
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

test("上下拖动笔记本和笔记后，刷新保留顺序", async ({ page }) => {
  await page.goto("/");
  const notes = page.getByRole("button", { name: "笔记", exact: true });
  await notes.click();
  const books = page.getByRole("navigation", { name: "笔记本" });
  const book = `排序验收 ${Date.now()}`;
  await books.getByRole("button", { name: "新建笔记本" }).click();
  const createBook = page.getByRole("dialog", { name: "新建笔记本" });
  await createBook.getByRole("textbox", { name: "名称" }).fill(book);
  await createBook.getByRole("button", { name: "创建", exact: true }).click();
  const bookButton = books.getByRole("button", { name: book, exact: true });
  await expect(bookButton).toHaveAttribute("aria-pressed", "true");
  const list = page.getByRole("group", { name: `${book}条目`, exact: true });
  const reader = page.getByRole("region", { name: "笔记阅读区" });
  for (const title of ["排序甲", "排序乙"]) {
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
  const handle = (title: string) =>
    page.getByRole("button", { name: `调整顺序：${title}`, exact: true });
  async function drag(
    source: string,
    target: string,
    edge: "before" | "after",
  ) {
    const from = await handle(source).boundingBox();
    const to = await handle(target).boundingBox();
    if (!from || !to) throw new Error("未找到拖动把手");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    const targetY = edge === "before" ? to.y + 3 : to.y + to.height - 3;
    await page.mouse.move(to.x + to.width / 2, targetY, { steps: 12 });
    await expect(handle(target).locator("..")).toHaveAttribute(
      "data-drop-edge",
      edge,
    );
    await page.mouse.up();
  }
  const firstBook = await books
    .locator("[data-reorder-id] > button")
    .first()
    .getAttribute("aria-label");
  await drag(book, firstBook!, "before");
  await expect(
    books.locator("[data-reorder-id] > button").first(),
  ).toHaveAttribute("aria-label", book);
  await expect(bookButton).toHaveAttribute("aria-pressed", "true");
  await drag("排序甲", "排序乙", "before");
  const noteButtons = list.locator("[data-reorder-id] > button:first-child");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", "排序甲");
  await drag("排序甲", "排序乙", "after");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", "排序乙");
  await handle("排序甲").press("ArrowUp");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", "排序甲");

  const from = await handle("排序甲").boundingBox();
  const otherColumn = await handle(firstBook!).boundingBox();
  if (!from || !otherColumn) throw new Error("未找到拖动把手");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    otherColumn.x + otherColumn.width / 2,
    otherColumn.y + otherColumn.height / 2,
    { steps: 10 },
  );
  await page.mouse.up();
  await expect(noteButtons).toHaveCount(2);
  await expect(noteButtons.first()).toHaveAttribute("aria-label", "排序甲");
  await page.reload();
  await notes.click();
  await expect(
    books.locator("[data-reorder-id] > button").first(),
  ).toHaveAttribute("aria-label", book);
  await expect(bookButton).toHaveAttribute("aria-pressed", "true");
  await expect(noteButtons.first()).toHaveAttribute("aria-label", "排序甲");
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

test("聊天栏即时预览并保存对话字号，题目字号保持原值", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "学科", exact: true }).click();
  await page
    .locator('nav[aria-label="学科"]')
    .getByRole("button", { name: "高等数学", exact: true })
    .click();
  await page
    .locator('[aria-label="资料类型"]')
    .getByRole("button", { name: "题目", exact: true })
    .click();
  const set = page
    .locator("details")
    .filter({ has: page.locator("summary", { hasText: "高等数学题目" }) });
  await expect(set).toBeVisible();
  await expect(set).toHaveJSProperty("open", false);
  await set.locator("summary").click();
  await set.getByRole("button", { name: /^平方根函数的极限 M001/ }).click();
  await expect(
    page
      .getByRole("region", { name: "题目阅读栏" })
      .locator("footer")
      .getByRole("button", { name: "双向引用", exact: true }),
  ).toBeVisible();
  const question = page.locator(
    '[aria-label="题目阅读栏"] [class*="question"]',
  );
  const readingSize = await question
    .first()
    .evaluate((el) => getComputedStyle(el).fontSize);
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
      response.url().endsWith("/local-api/v1/user/state") &&
      response.request().method() === "PUT" &&
      response.request().postData()?.includes('"chatFontSize":8') === true &&
      response.ok(),
  );
  await slider.press("Home");
  await saved;
  await expect(input).toHaveCSS("font-size", "8px");
  await expect(question.first()).toHaveCSS("font-size", readingSize);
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
